/**
 * File Description: The Studio preview engine. A preview session is one film (as the editor shows it, drafts included) in one format: its Render IR is emitted by the same emitter the export uses, staged as a render package in this process's own temp directory, and loaded once into the native preview worker, so every frame the editor shows is the frame the mp4 export draws. A film the native renderer cannot draw yet comes back as an unsupported session with the emitter's or the loader's reasons, never a fallback. The engine also mixes a session's audio once on a dedicated native audio worker (so frame draws never wait behind a long soundtrack mix), transcoded to MP3 for the browser, and measures caption words in the font that draws them.
 * Inputs and outputs: a film, a format and options -> session facts or the reasons it cannot be previewed; (session, frame) -> PNG or JPEG bytes plus the caption cards drawn; (audio key) -> the mixed MP3 path; (session, texts) -> widths.
 * Used by: backend/preview/previewRoutes.ts (the /api/preview routes of the Studio server).
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Film } from "../../src/dl/schema";
import { environment } from "../env";
import { REPO_ROOT } from "../paths";
import { ensureRetimedAudio } from "../audioRetime";
import { getRetimedAudioRelPath } from "../../src/dl/audio/retime";
import { emitFilmIr, nativeBinaryProblem, nativeRendererBinary, olderEngineReason, readExternalEmitInputs, stageRenderPackage, type ExternalEmitInputs } from "../nativeRenderer";
import { NativeUnsupportedError, type EmitResult, type NativeFormat } from "../renderIr/emit";
import { getAudioLibraryCacheDir, getVideosDir, resolveRepoAssetPath } from "../videoPackageLoader";
import { createPreviewWorker, PreviewWorkerRefusal, type PreviewWorker } from "./previewWorker";
import { sha256Hex } from "../sha256";

const execFileAsync = promisify(execFile);

/** Changes whenever what a session key covers changes, so an old staged package is never reused for a new meaning. */
const SESSION_VERSION = 1;
/** Staged sessions kept on disk; the worker keeps fewer loaded and reloads an evicted one on demand. */
const MAX_SESSIONS = 8;
/** Emitted Render IRs kept in memory, so a refresh re-stages without emitting the film again. */
const MAX_EMITTED = 4;
/** The folder the emitter reads retimed audio from (a sped up or slowed voiceover, audio clip or imported clip's sound): `.tmp_audio` in the repository, as `getRetimedAudioRelPath` names it. */
const RETIMED_AUDIO_DIR = path.join(REPO_ROOT, path.dirname(getRetimedAudioRelPath("clip.wav", 2)));
/** Mixed audio tracks kept on disk. */
const MAX_AUDIO = 4;
/** Time limits (ms) of the worker requests. */
const TIMEOUT_MS = { load: 120_000, frame: 30_000, audio: 300_000, widths: 15_000 } as const;
/**
 * The preview soundtrack's MP3 bitrate: transparent for narration and music, small enough for a remote Studio. MP3 (not AAC)
 * because every current browser decodes it, Linux Chromium builds without proprietary codecs included, and its LAME header
 * lets the browser trim the encoder delay, so the track stays on the frame clock.
 */
const AUDIO_BITRATE = "192k";

/** What the editor needs to draw a session, or why it cannot. */
export type PreviewSessionInfo =
  | {
      supported: true;
      session: string;
      film: string;
      format: NativeFormat;
      width: number;
      height: number;
      fps: number;
      durationFrames: number;
      /** The key of the session's mixed soundtrack (the same for every session with the same audio), or null when the film is silent. */
      audio: string | null;
      /** Set when the film as it is now cannot be drawn: why. The session is then the last one that could, so its picture stays up. */
      held?: string;
    }
  | {
      supported: false;
      /** `unsupported`: this film uses something the native renderer does not draw yet; `unavailable`: no native renderer here. */
      kind: "unsupported" | "unavailable";
      reasons: string[];
    };

/** One drawn caption card in frame pixels, with the phrase it shows. */
export interface PreviewCaptionCard {
  left: number;
  top: number;
  right: number;
  bottom: number;
  phraseStartFrame: number;
  phraseEndFrame: number;
  text: string;
  /** The card's opacity at this frame (its fade times the captions' own opacity). */
  opacity: number;
  /** Each word as painted before its spring scale, in frame pixels, in order. */
  words: Array<{ left: number; top: number; right: number; bottom: number; text: string }>;
}

/** One encoded frame and what the worker reported about it. */
export interface PreviewFrame {
  bytes: Buffer;
  contentType: "image/png" | "image/jpeg";
  frame: number;
  width: number;
  height: number;
  captions: PreviewCaptionCard[];
}

/** How a frame is encoded: the lossless full-size PNG (scrubbing, pause) or a smaller JPEG (playback over a remote hop). */
export interface FrameEncoding {
  encoding: "png" | "jpeg";
  width?: number;
  quality?: number;
}

/** A staged session. */
interface Session {
  id: string;
  /** The key of the film, format and refresh alone; the id adds the stamp of the files. */
  baseId: string;
  /** Every file the session was built from and the stamp of their size and age when it was staged. */
  sources: string[];
  stamp: string;
  dir: string;
  irPath: string;
  format: NativeFormat;
  emitted: EmitResult;
  /** The content key of the session's audio, or null when the film is silent. */
  audioKey: string | null;
  /** The facts the editor was given when the session opened. */
  info?: Extract<PreviewSessionInfo, { supported: true }>;
}

export interface PreviewEngineOptions {
  /** The renderer binary; default the release build (or AIDEOS_RENDER_BIN). */
  binary?: string;
  /** The worker client for frame rendering and text widths; default one that runs `<binary> preview`. */
  worker?: PreviewWorker;
  /** Dedicated worker client for audio mixing so frame requests never wait behind a soundtrack mix; defaults to a separate `<binary> preview` worker (or `worker` when a single mock `worker` is injected). */
  audioWorker?: PreviewWorker;
  /** Emits a film's Render IR; default the export's own emitter. */
  emit?: (film: Film, format: NativeFormat) => EmitResult;
  /** ffmpeg, which transcodes the mixed soundtrack. */
  ffmpeg?: string;
}

/** The fields of a frame request that pick its encoding: the encoding, and the width and quality only when set. */
function encodingFields(encoding: FrameEncoding): { encoding: FrameEncoding["encoding"]; width?: number; quality?: number } {
  return { encoding: encoding.encoding, ...(encoding.width ? { width: encoding.width } : {}), ...(encoding.quality ? { quality: encoding.quality } : {}) };
}

/** A drawn frame from the worker's reply header for it and its image bytes. */
function toFrame(h: Record<string, unknown>, bytes: Buffer, encoding: FrameEncoding): PreviewFrame {
  return {
    bytes,
    contentType: encoding.encoding === "png" ? "image/png" : "image/jpeg",
    frame: Number(h.frame),
    width: Number(h.width),
    height: Number(h.height),
    captions: (h.captions as PreviewCaptionCard[] | undefined) ?? [],
  };
}

/** A content key: sha256 of a JSON value. */
export function keyOf(value: unknown): string {
  return sha256Hex(JSON.stringify(value)).slice(0, 32);
}

/** True when `child` is `root` or inside it. */
function inside(root: string, child: string): boolean {
  const relative = path.relative(root, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The folders a preview may read a film's media from: the project, the videos folder, the shared audio library cache in it and the retimed audio cache. */
function sourceRoots(): string[] {
  return [REPO_ROOT, getVideosDir(), getAudioLibraryCacheDir(), RETIMED_AUDIO_DIR];
}

/**
 * Refuses a staged source file outside the project, the videos folder and the audio library cache, or under a hidden or
 * dependency folder of the deepest of those that holds it: a session's film comes from a browser, so its media paths must
 * not reach configuration, git data or arbitrary disk.
 */
function checkSourceFile(from: string): string | null {
  let real: string;
  try {
    real = fs.realpathSync(from);
  } catch {
    return `A file of the film does not exist: ${path.basename(from)}`;
  }
  const realRoots = sourceRoots().flatMap((root) => {
    try {
      return [fs.realpathSync(root)];
    } catch {
      return [];
    }
  });
  const root = realRoots.filter((r) => inside(r, real)).sort((a, b) => b.length - a.length)[0];
  if (!root) return `a file the film uses is outside the project and its videos: ${from}`;
  const segments = path.relative(root, real).split(path.sep);
  if (segments.some((s) => s.startsWith(".") || s === "node_modules")) return `a file the film uses is in a hidden or dependency folder: ${from}`;
  return null;
}

/** Drops missing audio files from a preview emit so an absent sound never takes the picture away, while keeping their paths in `sources` so the sound starts as soon as the file appears. */
function withoutMissingAudio(emitted: EmitResult): { emitted: EmitResult; sources: string[]; hasMissingAudio: boolean } {
  const sources: string[] = [];
  const missingAudioPaths = new Set<string>();
  const keptFiles: EmitResult["files"] = [];
  for (const file of emitted.files) {
    if ("from" in file) sources.push(file.from);
    if (file.path.startsWith("audio/") && "from" in file && !fs.existsSync(file.from)) {
      missingAudioPaths.add(file.path);
      continue;
    }
    keptFiles.push(file);
  }
  if (missingAudioPaths.size === 0) return { emitted, sources, hasMissingAudio: false };
  const droppedIds = new Set(
    emitted.ir.assets
      .filter((asset) => asset.kind === "audio" && missingAudioPaths.has(asset.path))
      .map((asset) => asset.id),
  );
  const assets = emitted.ir.assets.filter((asset) => !(asset.kind === "audio" && missingAudioPaths.has(asset.path)));
  const audio = emitted.ir.audio.filter((clip) => !droppedIds.has(clip.asset));
  return {
    emitted: { ir: { ...emitted.ir, assets, audio }, files: keptFiles },
    sources,
    hasMissingAudio: true,
  };
}

/** The content key of an emitted film's audio: its clips, their assets and the size and age of each source file, so a re-recorded narration mixes again. */
function audioKeyOf(emitted: EmitResult): string | null {
  const ir = emitted.ir;
  if (!ir.audio.length) return null;
  const sources = emitted.files
    .filter((file) => file.path.startsWith("audio/"))
    .map((file) => {
      const stat = "from" in file ? fs.statSync(file.from) : null;
      return { path: file.path, size: stat?.size ?? null, mtime: stat?.mtimeMs ?? null, text: "text" in file ? keyOf(file.text) : null };
    });
  return keyOf({ v: SESSION_VERSION, audio: ir.audio, assets: ir.assets.filter((a) => a.kind === "audio"), fps: ir.film.fps, frames: ir.film.durationFrames, sources });
}

/** The files a film's scene reads for its artwork, resolved the way the scene loader resolves them. */
function sceneSourceFiles(film: Film): string[] {
  const scene = film.scene;
  if (!scene) return [];
  const assets = [scene.background, ...(Array.isArray(scene.props) ? scene.props : [])];
  return assets.flatMap((asset) => {
    const rel = asset?.raster?.src ?? asset?.svgSource;
    return rel ? [resolveRepoAssetPath(rel)] : [];
  });
}

/** A key of the size and age of each file, so a file changed in place gives another key; a missing file counts as nothing. */
function stampOf(files: string[]): string {
  return keyOf(
    files.map((file) => {
      try {
        const stat = fs.statSync(file);
        return [file, stat.size, stat.mtimeMs];
      } catch {
        return [file, null, null];
      }
    }),
  );
}

/** Spawns a dedicated `aideos-render preview` worker for audio mixing with a single render thread (it only handles `load`, `audio` and `unload`). */
function spawnAudioPreviewWorker(binary: string) {
  return spawn(binary, ["preview"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...environment, AIDEOS_PREVIEW_THREADS: "1" },
  });
}

/** Creates a preview engine with its own temp directory; `close` stops the workers and removes the directory. */
export function createPreviewEngine(options: PreviewEngineOptions = {}) {
  const binary = options.binary ?? nativeRendererBinary();
  const worker = options.worker ?? createPreviewWorker(binary);
  const audioWorker = options.audioWorker ?? options.worker ?? createPreviewWorker(binary, spawnAudioPreviewWorker);
  const emit = options.emit
    ? (film: Film, format: NativeFormat, _external: ExternalEmitInputs) => options.emit!(film, format)
    : (film: Film, format: NativeFormat, external: ExternalEmitInputs) => emitFilmIr(film, format, binary, { external });
  const ffmpeg = options.ffmpeg ?? "ffmpeg";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-"));
  const sessions = new Map<string, Session>();
  const opening = new Map<string, Promise<PreviewSessionInfo>>();
  const audioFiles = new Map<string, string>();
  const mixing = new Map<string, Promise<string>>();
  const audioLoaded = new Set<string>();
  const activeAudioSessions = new Map<string, number>();
  const emittedFilms = new Map<string, { emitted: EmitResult; sources: string[]; stamp: string }>();
  const latest = new Map<string, string>();
  /** The newest session that opened for each film and format, shown while the film as it is now cannot be drawn. */
  const lastGood = new Map<string, string>();
  let closed = false;

  // Marks a session most recently used and drops the oldest idle sessions beyond the cap, from the workers and the disk.
  const remember = (session: Session) => {
    sessions.delete(session.id);
    sessions.set(session.id, session);
    while (sessions.size > MAX_SESSIONS) {
      const oldest = [...sessions.values()].find((candidate) => !activeAudioSessions.has(candidate.id));
      if (!oldest) break;
      sessions.delete(oldest.id);
      if (latest.get(oldest.baseId) === oldest.id) latest.delete(oldest.baseId);
      void worker.request({ op: "unload", key: oldest.id }, TIMEOUT_MS.widths).catch((error) => {
        console.warn(`[Preview] Could not unload session ${oldest.id}`, error);
      });
      if (audioWorker !== worker && audioLoaded.has(oldest.id)) {
        audioLoaded.delete(oldest.id);
        void audioWorker.request({ op: "unload", key: oldest.id }, TIMEOUT_MS.widths).catch((error) => {
          console.warn(`[Preview] Could not unload audio session ${oldest.id}`, error);
        });
      }
      fs.rmSync(oldest.dir, { recursive: true, force: true });
    }
  };

  // Finds a staged session or explains that the editor must open it again.
  const need = (id: string): Session => {
    const session = sessions.get(id);
    if (!session) throw new PreviewSessionGone(id);
    remember(session);
    return session;
  };

  // Loads a session into the given worker.
  const loadOn = (target: PreviewWorker, session: Session) =>
    target.request({ op: "load", key: session.id, ir: session.irPath, package: session.dir }, TIMEOUT_MS.load);

  // Runs a request on a loaded session on the given worker, loading it again once when the worker dropped it (evicted or restarted).
  const onLoaded = async (target: PreviewWorker, session: Session, message: Record<string, unknown>, timeoutMs: number) => {
    try {
      return await target.request({ ...message, key: session.id }, timeoutMs);
    } catch (error) {
      if (!(error instanceof PreviewWorkerRefusal) || !/no film is loaded/.test(error.message)) throw error;
      await loadOn(target, session);
      if (target === audioWorker && audioWorker !== worker) audioLoaded.add(session.id);
      return target.request({ ...message, key: session.id }, timeoutMs);
    }
  };

  // Emits, stages and loads a film in one format.
  const open = async (baseId: string, film: Film, format: NativeFormat, refresh: string | null, external: ExternalEmitInputs): Promise<PreviewSessionInfo> => {
    const problem = nativeBinaryProblem(binary);
    if (problem) return { supported: false, kind: "unavailable", reasons: [problem] };
    const sceneFiles = sceneSourceFiles(film);
    for (const file of sceneFiles) {
      const refused = checkSourceFile(file);
      if (refused) throw new PreviewRequestError(refused);
    }
    let emitted: EmitResult;
    let sources: string[];
    let stamp: string;
    let hasMissingAudio = false;
    try {
      // The emitted IR of the film as shown is reused across refreshes while its files and external inputs are unchanged.
      const filmKey = keyOf({ v: SESSION_VERSION, film, format, refresh, external });
      let whole = emittedFilms.get(filmKey);
      if (!whole || stampOf(whole.sources) !== whole.stamp) {
        // Ensure any retimed audio copies exist in RETIMED_AUDIO_DIR before emit reads and hashes them.
        // A missing sound file must not take the picture away: ignore ENOENT here and drop missing audio below.
        try {
          ensureRetimedAudio(film, { cacheDir: RETIMED_AUDIO_DIR });
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
        }
        const raw = emit(film, format, external);
        const trimmed = withoutMissingAudio(raw);
        hasMissingAudio = trimmed.hasMissingAudio;
        const checkedFiles = [...sceneFiles, ...trimmed.emitted.files.flatMap((file) => ("from" in file ? [file.from] : []))];
        // A film with a missing non-audio file is not kept: once the file is back, it may be read from another folder.
        for (const file of checkedFiles) {
          const refused = checkSourceFile(file);
          if (refused) throw new PreviewRequestError(refused);
        }
        const allSources = [...sceneFiles, ...trimmed.sources];
        whole = { emitted: trimmed.emitted, sources: allSources, stamp: stampOf(allSources) };
        if (!hasMissingAudio) {
          emittedFilms.delete(filmKey);
          emittedFilms.set(filmKey, whole);
          while (emittedFilms.size > MAX_EMITTED) emittedFilms.delete(emittedFilms.keys().next().value as string);
        }
      }
      emitted = whole.emitted;
      sources = whole.sources;
      stamp = whole.stamp;
    } catch (error) {
      if (error instanceof NativeUnsupportedError) return { supported: false, kind: "unsupported", reasons: error.reasons };
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        const missing = typeof (error as NodeJS.ErrnoException).path === "string"
          ? path.basename((error as NodeJS.ErrnoException).path as string)
          : "unknown";
        throw new PreviewRequestError(`A file of the film does not exist: ${missing}`);
      }
      throw error;
    }
    const id = keyOf({ base: baseId, stamp });
    const existing = sessions.get(id);
    if (existing?.info) {
      if (!hasMissingAudio) latest.set(baseId, id);
      remember(existing);
      return existing.info;
    }
    const dir = path.join(root, id);
    fs.rmSync(dir, { recursive: true, force: true });
    const irPath = stageRenderPackage(emitted, dir);
    const session: Session = { id, baseId, sources, stamp, dir, irPath, format, emitted, audioKey: audioKeyOf(emitted) };
    let header: Record<string, unknown>;
    try {
      header = (await loadOn(worker, session)).header;
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      if (error instanceof PreviewWorkerRefusal) {
        const older = olderEngineReason(error.message);
        if (older) return { supported: false, kind: "unavailable", reasons: [older] };
        return { supported: false, kind: "unsupported", reasons: [error.message] };
      }
      throw error;
    }
    if (closed) throw new Error("the preview engine was closed");
    const size = (header.formats as Record<string, [number, number] | null> | undefined)?.[format];
    if (!size) throw new Error(`the emitted Render IR declares no ${format} format`);
    session.info = {
      supported: true,
      session: id,
      film: film.id,
      format,
      width: size[0],
      height: size[1],
      fps: Number(header.fps),
      durationFrames: Number(header.durationFrames),
      audio: session.audioKey,
    };
    remember(session);
    if (!hasMissingAudio) latest.set(baseId, id);
    return session.info;
  };

  // The film as it is now, or, when it cannot be drawn, the last session of it that could, saying why.
  const openOrHold = async (key: string, opening: () => Promise<PreviewSessionInfo>): Promise<PreviewSessionInfo> => {
    const held = (why: string): PreviewSessionInfo | null => {
      const good = sessions.get(lastGood.get(key) ?? "");
      return good?.info?.supported ? { ...good.info, held: why } : null;
    };
    try {
      const info = await opening();
      if (info.supported) {
        lastGood.set(key, info.session);
        return info;
      }
      return (info.kind === "unsupported" && held(info.reasons.join("\n"))) || info;
    } catch (error) {
      const good = held(error instanceof Error ? error.message : String(error));
      if (!good) throw error;
      console.warn(`[Preview] Showing the last picture that could be drawn of ${key}`, error);
      return good;
    }
  };

  return {
    /** Opens (or reuses) the session of a film in one format; `refresh` stages it again even when nothing changed, and a changed file or external input (such as a channel handle) opens a new session. */
    openSession(film: Film, format: NativeFormat, opts: { refresh?: string } = {}): Promise<PreviewSessionInfo> {
      if (closed) return Promise.reject(new Error("the preview engine was closed"));
      const external = readExternalEmitInputs(film);
      const baseId = keyOf({ v: SESSION_VERSION, film, format, refresh: opts.refresh ?? null, external });
      const knownId = latest.get(baseId);
      const staged = knownId ? sessions.get(knownId) : undefined;
      const goodKey = `${film.id}:${format}`;
      if (staged?.info && stampOf(staged.sources) === staged.stamp) {
        remember(staged);
        lastGood.set(goodKey, staged.id);
        return Promise.resolve(staged.info);
      }
      let running = opening.get(baseId);
      if (!running) {
        running = openOrHold(goodKey, () => open(baseId, film, format, opts.refresh ?? null, external)).finally(() => opening.delete(baseId));
        opening.set(baseId, running);
      }
      return running;
    },

    /** Draws one frame of a session. */
    async frame(sessionId: string, frame: number, encoding: FrameEncoding): Promise<PreviewFrame> {
      const session = need(sessionId);
      const reply = await onLoaded(worker, session, { op: "frame", format: session.format, frame, ...encodingFields(encoding) }, TIMEOUT_MS.frame);
      return toFrame(reply.header, reply.body, encoding);
    },

    /** Draws several frames of a session in parallel on the worker's render threads (playback), in the order asked. */
    async frames(sessionId: string, frames: number[], encoding: FrameEncoding): Promise<PreviewFrame[]> {
      const session = need(sessionId);
      const reply = await onLoaded(worker, session, { op: "frames", format: session.format, frames, ...encodingFields(encoding) }, TIMEOUT_MS.frame);
      const headers = (reply.header.frames as Array<Record<string, unknown>> | undefined) ?? [];
      let offset = 0;
      return headers.map((h) => {
        const length = Number(h.bytes);
        const bytes = reply.body.subarray(offset, offset + length);
        offset += length;
        return toFrame(h, bytes, encoding);
      });
    },

    /** The mixed soundtrack with this audio key as an MP3 file, mixed once on the dedicated audio worker through a session that has it; throws PreviewSessionGone when no open session has that audio. */
    async audio(audioKey: string): Promise<string> {
      const ready = audioFiles.get(audioKey);
      if (ready && fs.existsSync(ready)) return ready;
      let running = mixing.get(audioKey);
      if (!running) {
        const session = [...sessions.values()].reverse().find((s) => s.audioKey === audioKey);
        if (!session) throw new PreviewSessionGone(audioKey);
        remember(session);
        activeAudioSessions.set(session.id, (activeAudioSessions.get(session.id) ?? 0) + 1);
        running = (async () => {
          const dir = path.join(root, "audio");
          fs.mkdirSync(dir, { recursive: true });
          const wav = path.join(dir, `${audioKey}.wav`);
          const partial = path.join(dir, `${audioKey}.partial.mp3`);
          const out = path.join(dir, `${audioKey}.mp3`);
          try {
            if (audioWorker !== worker && !audioLoaded.has(session.id)) {
              await loadOn(audioWorker, session);
              audioLoaded.add(session.id);
            }
            await onLoaded(audioWorker, session, { op: "audio", out: wav }, TIMEOUT_MS.audio);
            if (closed) throw new Error("the preview engine was closed");
            await execFileAsync(ffmpeg, ["-nostdin", "-v", "error", "-y", "-i", wav, "-c:a", "libmp3lame", "-b:a", AUDIO_BITRATE, "-f", "mp3", partial], { timeout: TIMEOUT_MS.audio, killSignal: "SIGKILL" });
            if (closed) throw new Error("the preview engine was closed");
            fs.renameSync(partial, out);
          } finally {
            fs.rmSync(wav, { force: true });
            fs.rmSync(partial, { force: true });
          }
          audioFiles.set(audioKey, out);
          while (audioFiles.size > MAX_AUDIO) {
            const [oldestKey, oldestPath] = audioFiles.entries().next().value as [string, string];
            audioFiles.delete(oldestKey);
            fs.rmSync(oldestPath, { force: true });
          }
          return out;
        })().finally(() => {
          mixing.delete(audioKey);
          const count = (activeAudioSessions.get(session.id) ?? 1) - 1;
          if (count <= 0) activeAudioSessions.delete(session.id);
          else activeAudioSessions.set(session.id, count);
        });
        mixing.set(audioKey, running);
      }
      return running;
    },

    /** The widths of caption words in the font and size the session's captions are drawn in; null when it shows no captions. */
    async captionWidths(sessionId: string, texts: string[]): Promise<number[] | null> {
      const session = need(sessionId);
      const reply = await onLoaded(worker, session, { op: "captionWidths", format: session.format, texts }, TIMEOUT_MS.widths);
      return (reply.header.widths as number[] | null) ?? null;
    },

    /** Stops the workers and removes every staged package and mixed track. */
    close(): void {
      if (closed) return;
      closed = true;
      worker.close();
      if (audioWorker !== worker) audioWorker.close();
      audioLoaded.clear();
      activeAudioSessions.clear();
      sessions.clear();
      emittedFilms.clear();
      latest.clear();
      lastGood.clear();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export type PreviewEngine = ReturnType<typeof createPreviewEngine>;

/** A session the engine no longer holds (evicted or from before a restart): the editor opens it again. */
export class PreviewSessionGone extends Error {
  constructor(id: string) {
    super(`preview session ${id} is not open; open the film again`);
    this.name = "PreviewSessionGone";
  }
}

/** A request the engine refuses on its own terms (a bad path, a bad frame), answered as a client error. */
export class PreviewRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewRequestError";
  }
}
