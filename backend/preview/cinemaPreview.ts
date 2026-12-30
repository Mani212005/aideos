/**
 * File Description: Persistent warm Metal/software Cinema preview engine for Studio scrubbing, single-shot previews, and 3-Way Look Test generation. A film's cadence holds its pictures in the preview as in the film.
 * Inputs and outputs: Cinema films/manifests, frame indices, and look presets -> PNG/JPEG preview frames, mixed audio stems, shot clips, and look-test cards.
 * Used by: backend/preview/previewRoutes.ts, backend/preview/cinemaRoutes.ts, backend/server/routes/projects.ts, backend/preview/cinemaPreview.test.ts.
 */

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CINEMA_LOOK_PRESETS, applyLookPreset, type CinemaLookPreset } from "../../src/dl/cinemaPresets";
import { CADENCE_SPECS } from "../../src/dl/productionControls";
import type { Film } from "../../src/dl/schema";
import { buildCinemaAtlas, type BuiltAtlas } from "../cinema/craft/atlas";
import { renderCinemaSoundtrack } from "../cinema/craft/audioSynth";
import { loadCinemaSoundAssets } from "../cinema/craft/libraryAudio";
import { evaluateHudSafety, type HudCheckSummary } from "../cinema/craft/hudOverlay";
import { type AtlasMeta, type PackedFrame, type ScreenRect } from "../cinema/craft/math3d";
import { ensureMetalBinary, resolveStageBackend, spawnMetalStage, type MetalBinaryInfo } from "../cinema/craft/metalStage";
import { renderFrameSoftware, type SoftwareAtlas } from "../cinema/craft/softwareStage";
import { applyDarkroomToRgba, applyDarkroomToRgbaBatch } from "../cinema/darkroom";
import { resolveDarkroomFinish, type DarkroomPresetId, type ResolvedDarkroomFinish } from "../cinema/darkroom/presets";
import { newUnresolvedShotEndCues, resolveCinemaTimeline, resolveFrameContext, type ResolvedCinemaTimeline } from "../cinema/cues";
import {
  buildPackedFrames,
  checkHud,
  heldFrameContext,
  loadCinemaManifest,
  loadTimedWords,
  prepareNarration,
  renderCinemaShot,
} from "../cinema/runner";
import { loadCinemaScene, type CinemaSceneProgram } from "../cinema/sceneProgram";
import { parseCinemaManifest, type CinemaManifest } from "../cinema/schema";
import type { TimedWord } from "../pcm";
import { cinemaInputs } from "../reelCut/store";
import { readFilm } from "../pipeline/filmStore";
import { readFilmApproval } from "../filmApproval/record";
import { savedProductionControls } from "../pipeline/runState";
import { encodeRawPng, encodeRawPngAsync } from "../pictures/png";
import type { NativeFormat } from "../renderIr/emit";
import { keyOf, type FrameEncoding, type PreviewFrame, type PreviewSessionInfo } from "./previewEngine";

const MAX_CINEMA_SESSIONS = 6;
const MAX_WARM_WORKERS = 3;
const MAX_SHOT_CLIPS = 8;
const MAX_SHOT_STILLS = 64;

// Downscales an RGBA buffer cleanly using fast nearest-box sampling for scaled preview thumbnails.
function scaleRgba(src: Buffer, srcW: number, srcH: number, dstW: number, dstH: number): Buffer {
  if (srcW === dstW && srcH === dstH) return src;
  const dst = Buffer.allocUnsafe(dstW * dstH * 4);
  const rx = srcW / dstW;
  const ry = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y + 0.5) * ry));
    const srcRow = sy * srcW * 4;
    const dstRow = y * dstW * 4;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x + 0.5) * rx));
      const si = srcRow + sx * 4;
      const di = dstRow + x * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3];
    }
  }
  return dst;
}

/** Pending frame request queued on a warm Metal stage worker. */
interface PendingFrame {
  resolve: (rgba: Buffer) => void;
  reject: (err: Error) => void;
}

/** Persistent warm macOS Metal stage worker keeping shaders and texture atlas resident across scrubs. */
class WarmMetalStageWorker {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly frameBytes: number;
  private readonly queue: PendingFrame[];
  private chunks: Buffer[];
  private bufferedBytes: number;
  private closed: boolean;
  private stderrTail: string;

  // Spawns stage.mm once and keeps it open for sequential/random-access stdin frame packets.
  constructor(options: {
    bin: MetalBinaryInfo;
    atlas: { rawPath: string; meta: AtlasMeta };
    width: number;
    height: number;
  }) {
    this.frameBytes = options.width * options.height * 4;
    this.queue = [];
    this.chunks = [];
    this.bufferedBytes = 0;
    this.closed = false;
    this.stderrTail = "";

    this.proc = spawnMetalStage(options.bin, options.atlas, options.width, options.height);

    this.proc.stdout.on("data", (chunk: Buffer) => {
      this.chunks.push(chunk);
      this.bufferedBytes += chunk.length;
      this.drainOutput();
    });

    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-1024);
    });

    this.proc.on("error", (err) => this.failAll(err));
    this.proc.on("close", (code) => {
      this.closed = true;
      if (this.queue.length > 0) {
        this.failAll(new Error(`Warm Metal worker exited (${code ?? "signal"}): ${this.stderrTail}`));
      }
    });
  }

  // Drains complete RGBA frame buffers from stdout into awaiting promises.
  private drainOutput(): void {
    while (this.queue.length > 0 && this.bufferedBytes >= this.frameBytes) {
      const combined = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.bufferedBytes);
      const frameBuf = Buffer.from(combined.subarray(0, this.frameBytes));
      const rest = combined.subarray(this.frameBytes);
      this.chunks = rest.length > 0 ? [rest] : [];
      this.bufferedBytes = rest.length;
      const next = this.queue.shift()!;
      next.resolve(frameBuf);
    }
  }

  // Rejects all queued frame requests when the worker fails or closes unexpectedly.
  private failAll(err: Error): void {
    this.closed = true;
    while (this.queue.length > 0) {
      this.queue.shift()!.reject(err);
    }
  }

  // Returns true when the Metal worker is still alive and ready for frames.
  isAlive(): boolean {
    return !this.closed && this.proc.exitCode === null;
  }

  // Renders one PackedFrame through the warm Metal pipeline and returns its raw RGBA8 buffer.
  render(frame: PackedFrame): Promise<Buffer> {
    if (!this.isAlive()) {
      return Promise.reject(new Error("Warm Metal worker is closed."));
    }
    return new Promise<Buffer>((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.proc.stdin.write(frame.buffer);
    });
  }

  // Shuts down the persistent Metal process cleanly.
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.proc.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    this.proc.kill("SIGTERM");
    this.failAll(new Error("Warm Metal worker closed."));
  }
}

/** Open Cinema preview session stored in memory for scrubbing and playback. */
interface CinemaSession {
  manifest: CinemaManifest;
  timeline: ResolvedCinemaTimeline;
  scene: CinemaSceneProgram;
  atlas: BuiltAtlas;
  atlasKey: string;
  previewWidth: number;
  previewHeight: number;
  /** Frames each drawn picture is held (the film's cadence), so the preview moves like the film. */
  holdFrames: number;
  /** Effective Darkroom finish applied to preview frames (manifest.darkroom or approved channel default). */
  darkroom?: DarkroomPresetId;
  info: Extract<PreviewSessionInfo, { supported: true }>;
}

// Frames each drawn picture of a film is held: its cadence's hold (saved with its run or film) when its frame rate matches the manifest, else 1.
function filmHoldFrames(slug: string, manifestFps: number, film?: Pick<Film, "production">): number {
  const cadence = savedProductionControls(slug)?.cadence ?? film?.production?.cadence ?? readFilm(slug)?.production?.cadence;
  if (!cadence) return 1;
  const spec = CADENCE_SPECS[cadence];
  return spec.fps === manifestFps ? spec.holdFrames : 1;
}

// Resolves a film's channel Darkroom default captured when the film was proposed; older films lack approval.darkroom and stay unchanged.
function channelDarkroomDefault(slug: string): DarkroomPresetId | undefined {
  try {
    return readFilmApproval(slug)?.darkroom;
  } catch {
    return undefined;
  }
}

/** Result returned for one preset in the 3-Way Look Test Style Scout. */
export interface CinemaLookTestCard {
  preset: CinemaLookPreset;
  hudPassed: boolean;
  captionCollisions: number;
  frames: Array<{
    slot: number;
    label: string;
    timeSec: number;
    frame: number;
    dataUrl: string;
  }>;
}

/** Inspection snapshot returned to Studio's Cinema Shot Inspector and Style Scout. */
export interface CinemaProjectSnapshot {
  available: boolean;
  slug: string;
  format: NativeFormat;
  manifest: CinemaManifest | null;
  darkroom: ResolvedDarkroomFinish | null;
  lookPreset: string | null;
  timeline: {
    fps: number;
    width: number;
    height: number;
    frameCount: number;
    durationSec: number;
    shots: Array<{
      id: string;
      index: number;
      ground: string;
      flashOnCut: boolean;
      startSec: number;
      endSec: number;
      durationSec: number;
      startFrame: number;
      endFrame: number;
      startCue: CinemaManifest["shots"][number]["startCue"];
    }>;
    captions: Array<{
      id: string;
      text: string;
      startSec: number;
      endSec: number;
      startFrame: number;
      endFrame: number;
    }>;
    audioCues: Array<{
      id: string;
      kind: string;
      timeSec: number;
      frame: number;
      gain: number;
      pan: number;
    }>;
  } | null;
  hudCheck: HudCheckSummary | null;
}

// Resolves a film's Cinema manifest override (stored in Studio undo history) or disk package manifest.
function resolveManifestAndWords(
  slug: string,
  format: NativeFormat,
  film?: Film,
  manifestOverride?: unknown,
): {
  manifestPath: string;
  manifest: CinemaManifest;
  words: TimedWord[];
  /** The words as spoken, before the film's pauses or the manifest's beat grid re-time them. */
  sourceWords: TimedWord[];
  narrationMono: Float32Array;
  sampleRate: number;
} | null {
  const inputs = cinemaInputs(slug, format);
  const hasDiskManifest = fs.existsSync(inputs.manifestPath);
  const embedded =
    manifestOverride ??
    (format === "reel"
      ? film?.cinema?.reelManifest ?? (hasDiskManifest ? undefined : film?.cinema?.manifest)
      : film?.cinema?.manifest);

  if (!embedded && !hasDiskManifest) {
    return null;
  }

  const manifest = embedded ? parseCinemaManifest(embedded) : loadCinemaManifest(inputs.manifestPath);
  const rawWords: TimedWord[] = fs.existsSync(inputs.wordsPath)
    ? loadTimedWords(inputs.wordsPath)
    : [];

  const wavPath = fs.existsSync(inputs.narrationWavPath) ? inputs.narrationWavPath : undefined;
  // The film's pauses are saved with its run (a Cinema film has no film.json production of its own).
  const prepared = prepareNarration(manifest, rawWords, wavPath, savedProductionControls(slug)?.pauses);
  return {
    manifestPath: inputs.manifestPath,
    manifest,
    words: prepared.words,
    sourceWords: rawWords,
    narrationMono: prepared.mono,
    sampleRate: prepared.sampleRate,
  };
}

// Applies a 3-Way Look Test preset onto a Cinema manifest without mutating the source manifest.
export function applyLookPresetToManifest(manifest: CinemaManifest, preset: CinemaLookPreset): CinemaManifest {
  return parseCinemaManifest(applyLookPreset(manifest, preset));
}

/** Metadata returned after rendering or hitting the cached PNG still for one Cinema shot. */
export interface CinemaShotStillResult {
  key: string;
  url: string;
  shotId: string;
  frameIndex: number;
  width: number;
  height: number;
  cached: boolean;
  backend: "metal" | "software" | "cache";
}

/** Internal caches and warm workers owned by one Cinema preview engine instance. */
interface CinemaPreviewState {
  rootDir: string;
  sessions: Map<string, CinemaSession>;
  audioFiles: Map<string, string>;
  shotClips: Map<string, string>;
  shotStills: Map<string, Buffer>;
  pendingStills: Map<string, Promise<{ bytes: Buffer; backend: "metal" | "software" }>>;
  workers: Map<string, WarmMetalStageWorker>;
  atlases: Map<string, BuiltAtlas>;
  softwareAtlases: Map<string, SoftwareAtlas>;
}

/** One beat slot sampled for each preset in the 3-Way Look Test Style Scout. */
interface LookTestSlot {
  slot: number;
  label: string;
  sec: number;
}

// Computes interactive preview dimensions at crisp half-res (e.g. 540x960 or 960x540) so Metal seeks land in ~3-15 ms.
function previewDimensions(manifest: CinemaManifest): { width: number; height: number } {
  return {
    width: manifest.width >= 1080 ? Math.round(manifest.width / 2) : manifest.width,
    height: manifest.height >= 1080 ? Math.round(manifest.height / 2) : manifest.height,
  };
}

// Returns the local path stored under key when it is cached and still present on disk.
function existingFilePath(files: Map<string, string>, key: string): string | null {
  const found = files.get(key);
  return found && fs.existsSync(found) ? found : null;
}

// Loads the scene program, resolves the timeline and returns the texture atlas cached by the content hash of its spec.
async function loadCinemaSceneAtlas(
  state: CinemaPreviewState,
  manifestPath: string,
  manifest: CinemaManifest,
  words: TimedWord[],
) {
  const { program: scene, hash: sceneHash } = await loadCinemaScene(manifestPath, manifest.scene);
  const timeline = resolveCinemaTimeline(manifest, words);
  const atlasSpec = scene.buildAtlasSpec(timeline);
  const atlasKey = keyOf({ atlasSpec, sceneHash });
  let atlas = state.atlases.get(atlasKey);
  if (!atlas || !fs.existsSync(atlas.rawPath) || !fs.existsSync(atlas.metaPath)) {
    atlas = buildCinemaAtlas(atlasSpec, path.join(state.rootDir, "atlas", atlasKey));
    state.atlases.set(atlasKey, atlas);
  }
  return { scene, sceneHash, timeline, atlas, atlasKey };
}

// Renders a single packed frame through a persistent warm Metal worker or software fallback.
async function renderOneRgba(
  state: CinemaPreviewState,
  packed: PackedFrame,
  atlas: BuiltAtlas,
  atlasKey: string,
  width: number,
  height: number,
): Promise<{ rgba: Buffer; backend: "metal" | "software" }> {
  const backend = resolveStageBackend();
  if (backend === "software") {
    let swAtlas = state.softwareAtlases.get(atlasKey);
    if (!swAtlas) {
      const raw = fs.readFileSync(atlas.rawPath);
      swAtlas = {
        width: atlas.meta.width,
        height: atlas.meta.height,
        rgba: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      };
      state.softwareAtlases.set(atlasKey, swAtlas);
    }
    const rgba = renderFrameSoftware(packed, swAtlas, width, height);
    return { rgba, backend: "software" };
  }

  const workerKey = `${atlasKey}:${width}x${height}`;
  let worker = state.workers.get(workerKey);
  if (!worker || !worker.isAlive()) {
    const bin = ensureMetalBinary();
    worker = new WarmMetalStageWorker({ bin, atlas, width, height });
    state.workers.set(workerKey, worker);
    while (state.workers.size > MAX_WARM_WORKERS) {
      const oldestKey = state.workers.keys().next().value as string;
      state.workers.get(oldestKey)?.close();
      state.workers.delete(oldestKey);
    }
  }

  const rgba = await worker.render(packed);
  return { rgba, backend: "metal" };
}

// Returns true when a film should be previewed through the Cinema optical engine instead of the legacy canvas worker.
function isCinemaFilm(film: Film, format: NativeFormat): boolean {
  if (film.cinema?.manifest || (format === "reel" && film.cinema?.reelManifest)) return true;
  return fs.existsSync(cinemaInputs(film.id, format).manifestPath);
}

// Synthesizes and caches audio once per unique audio content key (music choice and effect plan included).
function ensureSessionAudio(
  state: CinemaPreviewState,
  manifest: CinemaManifest,
  timeline: ResolvedCinemaTimeline,
  words: TimedWord[],
  narrationMono: Float32Array,
  sampleRate: number,
): string {
  const soundAssets = loadCinemaSoundAssets(timeline);
  const audioKey = keyOf({
    v: "cinema-audio-2",
    music: soundAssets.music.source === "library" ? { ...soundAssets.music.choice, sha256: soundAssets.music.item.sha256 } : soundAssets.music,
    effects: soundAssets.effects,
    score: manifest.score,
    audioCues: timeline.audioCues,
    edits: timeline.edits,
    words,
    durationSec: timeline.durationSec,
  });
  let audioPath = state.audioFiles.get(audioKey) ?? null;
  if (!audioPath || !fs.existsSync(audioPath)) {
    const stemsDir = path.join(state.rootDir, "audio", audioKey);
    const audioMetrics = renderCinemaSoundtrack(timeline, narrationMono, sampleRate, stemsDir, soundAssets);
    audioPath = audioMetrics.stems.masterPath;
    state.audioFiles.set(audioKey, audioPath);
  }
  return audioKey;
}

// Opens or reuses a Cinema preview session compatible with Studio's FilmPreviewCanvas contract.
async function openCinemaSession(
  state: CinemaPreviewState,
  film: Film,
  format: NativeFormat,
  opts?: { refresh?: string },
): Promise<PreviewSessionInfo> {
  const resolved = resolveManifestAndWords(film.id, format, film);
  if (!resolved) {
    return {
      supported: false,
      kind: "unsupported",
      reasons: [`No Cinema manifest found for "${film.id}" (${format}).`],
    };
  }

  const { manifest, manifestPath, words, narrationMono, sampleRate } = resolved;
  const { scene, sceneHash, timeline, atlas, atlasKey } = await loadCinemaSceneAtlas(state, manifestPath, manifest, words);
  const { width: previewWidth, height: previewHeight } = previewDimensions(manifest);

  const holdFrames = filmHoldFrames(film.id, manifest.fps, film);
  const darkroom = resolveDarkroomFinish(manifest.darkroom, channelDarkroomDefault(film.id)).preset ?? undefined;
  const sessionId = keyOf({
    v: "cinema-preview-1",
    slug: film.id,
    format,
    sceneHash,
    manifest,
    words,
    refresh: opts?.refresh ?? null,
    ...(holdFrames > 1 ? { holdFrames } : {}),
    ...(darkroom ? { darkroom } : {}),
  });

  const existing = state.sessions.get(sessionId);
  if (existing) {
    state.sessions.delete(sessionId);
    state.sessions.set(sessionId, existing);
    return existing.info;
  }

  const audioKey = ensureSessionAudio(state, manifest, timeline, words, narrationMono, sampleRate);
  const info: Extract<PreviewSessionInfo, { supported: true }> = {
    supported: true,
    session: sessionId,
    film: film.id,
    format,
    width: manifest.width,
    height: manifest.height,
    fps: timeline.fps,
    durationFrames: timeline.frameCount,
    audio: audioKey,
  };

  const session: CinemaSession = {
    manifest,
    timeline,
    scene,
    atlas,
    atlasKey,
    previewWidth,
    previewHeight,
    holdFrames,
    darkroom,
    info,
  };
  state.sessions.set(sessionId, session);
  while (state.sessions.size > MAX_CINEMA_SESSIONS) {
    const oldest = state.sessions.keys().next().value as string;
    state.sessions.delete(oldest);
  }

  return info;
}

// Resolves target output dimensions for one preview frame request.
function targetPreviewSize(session: CinemaSession, encoding: FrameEncoding): { outW: number; outH: number } {
  const outW =
    encoding.width && encoding.width < session.previewWidth
      ? Math.max(64, Math.round(encoding.width))
      : session.previewWidth;
  const outH =
    outW === session.previewWidth
      ? session.previewHeight
      : Math.max(64, Math.round((outW * session.previewHeight) / session.previewWidth));
  return { outW, outH };
}

// Packs a single rendered & graded RGBA frame into Studio's PreviewFrame response payload asynchronously.
async function encodeSessionPreviewFrame(
  clamped: number,
  ctx: ReturnType<typeof heldFrameContext>,
  packed: PackedFrame,
  rgba: Buffer,
  outW: number,
  outH: number,
): Promise<PreviewFrame> {
  const pngBytes = await encodeRawPngAsync(outW, outH, rgba, 4, 1);

  const captions =
    ctx.activeCaption && packed.captionRect
      ? [
          {
            left: packed.captionRect.x,
            top: packed.captionRect.y,
            right: packed.captionRect.x + packed.captionRect.width,
            bottom: packed.captionRect.y + packed.captionRect.height,
            phraseStartFrame: ctx.activeCaption.startFrame,
            phraseEndFrame: ctx.activeCaption.endFrame,
            text: ctx.activeCaption.text,
            opacity: 1,
            words: [],
          },
        ]
      : [];

  return {
    bytes: pngBytes,
    contentType: "image/png",
    frame: clamped,
    width: outW,
    height: outH,
    captions,
  };
}

// Renders one frame of an open Cinema preview session as PNG asynchronously so Darkroom grading never blocks the server.
async function renderSessionFrame(
  state: CinemaPreviewState,
  sessionId: string,
  frameIndex: number,
  encoding: FrameEncoding,
): Promise<PreviewFrame> {
  const session = state.sessions.get(sessionId);
  if (!session) {
    throw new Error(`Cinema preview session "${sessionId}" expired.`);
  }
  const clamped = Math.max(0, Math.min(session.timeline.frameCount - 1, Math.round(frameIndex)));
  const ctx = heldFrameContext(session.timeline, clamped, session.holdFrames);
  const packed = buildPackedFrames(session.timeline, session.scene, session.atlas, [clamped], session.holdFrames).frames[0];
  const { outW, outH } = targetPreviewSize(session, encoding);

  const { rgba: rawRgba } = await renderOneRgba(
    state,
    packed,
    session.atlas,
    session.atlasKey,
    session.previewWidth,
    session.previewHeight,
  );
  const scaledRaw = scaleRgba(rawRgba, session.previewWidth, session.previewHeight, outW, outH);
  const rgba = session.darkroom
    ? await applyDarkroomToRgba(scaledRaw, outW, outH, session.darkroom)
    : scaledRaw;

  return encodeSessionPreviewFrame(clamped, ctx, packed, rgba, outW, outH);
}

// Renders a contiguous playback batch of Cinema frames using the warm Metal worker, one batched async Darkroom FFmpeg pass, and off-thread PNG encoding.
async function renderSessionFrames(
  state: CinemaPreviewState,
  sessionId: string,
  indices: number[],
  encoding: FrameEncoding,
): Promise<PreviewFrame[]> {
  const session = state.sessions.get(sessionId);
  if (!session) {
    throw new Error(`Cinema preview session "${sessionId}" expired.`);
  }
  if (indices.length === 0) return [];
  const clamped = indices.map((idx) => Math.max(0, Math.min(session.timeline.frameCount - 1, Math.round(idx))));
  const contexts = clamped.map((idx) => heldFrameContext(session.timeline, idx, session.holdFrames));
  const packedFrames = buildPackedFrames(session.timeline, session.scene, session.atlas, clamped, session.holdFrames).frames;
  const { outW, outH } = targetPreviewSize(session, encoding);

  // Render sequentially through the warm Metal worker so stdout drains one frame at a time without multi-frame buffer churn.
  const scaledFrames: Buffer[] = [];
  for (const packed of packedFrames) {
    const { rgba } = await renderOneRgba(state, packed, session.atlas, session.atlasKey, session.previewWidth, session.previewHeight);
    scaledFrames.push(scaleRgba(rgba, session.previewWidth, session.previewHeight, outW, outH));
  }

  const gradedFrames = session.darkroom
    ? await applyDarkroomToRgbaBatch(scaledFrames, outW, outH, session.darkroom)
    : scaledFrames;

  return Promise.all(
    clamped.map((frameIdx, i) =>
      encodeSessionPreviewFrame(frameIdx, contexts[i], packedFrames[i], gradedFrames[i], outW, outH),
    ),
  );
}

// Formats a resolved Cinema timeline into the inspection snapshot consumed by Studio's Shot Inspector.
function buildTimelineSnapshot(
  manifest: CinemaManifest,
  timeline: ResolvedCinemaTimeline,
): NonNullable<CinemaProjectSnapshot["timeline"]> {
  return {
    fps: timeline.fps,
    width: manifest.width,
    height: manifest.height,
    frameCount: timeline.frameCount,
    durationSec: timeline.durationSec,
    shots: timeline.shots.map((s) => ({
      id: s.id,
      index: s.index,
      ground: s.manifest.ground,
      flashOnCut: s.manifest.flashOnCut,
      startSec: Number(s.startSec.toFixed(3)),
      endSec: Number(s.endSec.toFixed(3)),
      durationSec: Number(s.durationSec.toFixed(3)),
      startFrame: s.startFrame,
      endFrame: s.endFrame,
      startCue: s.manifest.startCue,
    })),
    captions: timeline.captions.map((c) => ({
      id: c.id,
      text: c.text,
      startSec: Number(c.startSec.toFixed(3)),
      endSec: Number(c.endSec.toFixed(3)),
      startFrame: c.startFrame,
      endFrame: c.endFrame,
    })),
    audioCues: timeline.audioCues.map((a) => ({
      id: a.id,
      kind: a.kind,
      timeSec: Number(a.timeSec.toFixed(3)),
      frame: a.frame,
      gain: a.gain,
      pan: a.pan,
    })),
  };
}

// Returns the full Cinema project snapshot for Studio's Shot Inspector and Style Scout.
async function inspectCinemaProject(
  state: CinemaPreviewState,
  slug: string,
  format: NativeFormat,
  film?: Film,
  manifestOverride?: unknown,
): Promise<CinemaProjectSnapshot> {
  const resolved = resolveManifestAndWords(slug, format, film, manifestOverride);
  if (!resolved) {
    return {
      available: false,
      slug,
      format,
      manifest: null,
      darkroom: null,
      lookPreset: film?.cinema?.lookPreset ?? null,
      timeline: null,
      hudCheck: null,
    };
  }

  const { manifestPath, manifest, words } = resolved;
  const { scene, timeline, atlas } = await loadCinemaSceneAtlas(state, manifestPath, manifest, words);
  const { captionRects, focalRects } = buildPackedFrames(
    timeline,
    scene,
    atlas,
    Array.from({ length: timeline.frameCount }, (_, i) => i),
  );
  const hudCheck = checkHud(manifest, captionRects, focalRects);
  const darkroom = resolveDarkroomFinish(manifest.darkroom, channelDarkroomDefault(slug));

  return {
    available: true,
    slug,
    format,
    manifest,
    darkroom,
    lookPreset: film?.cinema?.lookPreset ?? null,
    timeline: buildTimelineSnapshot(manifest, timeline),
    hudCheck,
  };
}

// Persists a validated Cinema manifest to its package location (cinema/manifest.json or reel/cinema/manifest.json).
function saveCinemaManifest(
  slug: string,
  format: NativeFormat,
  rawManifest: unknown,
): { manifestPath: string; manifest: CinemaManifest } {
  const manifest = parseCinemaManifest(rawManifest);
  const inputs = cinemaInputs(slug, format);
  let previous: CinemaManifest | null = null;
  if (fs.existsSync(inputs.manifestPath)) {
    try {
      previous = parseCinemaManifest(JSON.parse(fs.readFileSync(inputs.manifestPath, "utf8")), { onNotice: () => {} });
    } catch {
      previous = null;
    }
  }
  const problems = newUnresolvedShotEndCues(manifest, previous);
  if (problems.length > 0) throw new Error(problems.join("; "));
  fs.mkdirSync(path.dirname(inputs.manifestPath), { recursive: true });
  fs.writeFileSync(inputs.manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return { manifestPath: inputs.manifestPath, manifest };
}

// Re-renders one named shot cleanly to a fast preview MP4 clip and returns its served key and timing metrics.
async function renderCinemaShotPreview(
  state: CinemaPreviewState,
  slug: string,
  format: NativeFormat,
  shotId: string,
  manifestOverride?: unknown,
): Promise<{
  key: string;
  url: string;
  shotId: string;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  renderMs: number;
  backend: "metal" | "software";
}> {
  const resolved = resolveManifestAndWords(slug, format, undefined, manifestOverride);
  if (!resolved) {
    throw new Error(`No Cinema manifest available for "${slug}" (${format}).`);
  }
  const { program: sceneProgram, hash: sceneHash } = await loadCinemaScene(
    resolved.manifestPath,
    resolved.manifest.scene,
  );
  const holdFrames = filmHoldFrames(slug, resolved.manifest.fps);
  const pauses = savedProductionControls(slug)?.pauses;
  const darkroom = resolveDarkroomFinish(resolved.manifest.darkroom, channelDarkroomDefault(slug)).preset ?? undefined;
  const key = keyOf({
    slug, format, shotId, sceneHash, manifest: resolved.manifest,
    ...(holdFrames > 1 ? { holdFrames } : {}),
    ...(pauses ? { pauses } : {}),
    ...(darkroom ? { darkroom } : {}),
  });
  const outDir = path.join(state.rootDir, "shots", key);
  fs.mkdirSync(outDir, { recursive: true });
  const tmpManifestPath = path.join(outDir, "manifest.json");
  const tmpWordsPath = path.join(outDir, "words.json");
  fs.writeFileSync(tmpManifestPath, JSON.stringify(resolved.manifest, null, 2), "utf8");
  // The clip re-times the source words and the recording together, as the film does; re-timed words with the raw recording drift apart.
  fs.writeFileSync(tmpWordsPath, JSON.stringify({ words: resolved.sourceWords }, null, 2), "utf8");

  const inputs = cinemaInputs(slug, format);
  const { width, height } = previewDimensions(resolved.manifest);
  const res = await renderCinemaShot({
    sceneProgram,
    manifestPath: tmpManifestPath,
    shotId,
    wordsPath: tmpWordsPath,
    narrationWavPath: fs.existsSync(inputs.narrationWavPath) ? inputs.narrationWavPath : undefined,
    outDir,
    width,
    height,
    holdFrames,
    ...(pauses ? { pauses } : {}),
    ...(darkroom ? { darkroom } : {}),
  });
  state.shotClips.set(key, res.mp4Path);
  while (state.shotClips.size > MAX_SHOT_CLIPS) {
    const oldest = state.shotClips.keys().next().value as string;
    state.shotClips.delete(oldest);
  }
  return {
    key,
    url: `/api/cinema/shot-clip?key=${key}`,
    shotId: res.shotId,
    startFrame: res.startFrame,
    endFrame: res.endFrame,
    frameCount: res.frameCount,
    renderMs: res.renderMetrics.totalRenderMs,
    backend: res.renderMetrics.backend,
  };
}

// Renders one preset's three Style Scout thumbnail frames and checks HUD safety for that variant.
async function renderLookTestCard(
  state: CinemaPreviewState,
  manifest: CinemaManifest,
  words: TimedWord[],
  scene: CinemaSceneProgram,
  atlas: BuiltAtlas,
  atlasKey: string,
  preset: CinemaLookPreset,
  slotDefs: LookTestSlot[],
  thumbW: number,
  thumbH: number,
): Promise<{ card: CinemaLookTestCard; backend: "metal" | "software" }> {
  const variant = applyLookPresetToManifest(manifest, preset);
  const variantTl = resolveCinemaTimeline(variant, words);
  const sampleFrames: CinemaLookTestCard["frames"] = [];
  const captionRects: Array<{ id: string; rect: ScreenRect }> = [];
  const focalRects: Array<{ id: string; rect: ScreenRect }> = [];
  let backend: "metal" | "software" = "software";

  for (const slotDef of slotDefs) {
    const frameIdx = Math.max(0, Math.min(variantTl.frameCount - 1, Math.round(slotDef.sec * variantTl.fps)));
    const ctx = resolveFrameContext(variantTl, frameIdx);
    const packed = buildPackedFrames(variantTl, scene, atlas, [frameIdx]).frames[0];
    if (ctx.activeCaption && packed.captionRect) {
      captionRects.push({ id: ctx.activeCaption.id, rect: packed.captionRect });
    }
    if (packed.focalRect) {
      focalRects.push({ id: ctx.shot.id, rect: packed.focalRect });
    }

    const rendered = await renderOneRgba(state, packed, atlas, atlasKey, thumbW, thumbH);
    backend = rendered.backend;
    const png = encodeRawPng(thumbW, thumbH, rendered.rgba, 4, 1);
    sampleFrames.push({
      slot: slotDef.slot,
      label: slotDef.label,
      timeSec: Number((frameIdx / variantTl.fps).toFixed(2)),
      frame: frameIdx,
      dataUrl: `data:image/png;base64,${png.toString("base64")}`,
    });
  }

  const hud = evaluateHudSafety(variant.width, variant.height, captionRects, focalRects);
  return {
    card: {
      preset,
      hudPassed: hud.passed,
      captionCollisions: hud.captionCollisions,
      frames: sampleFrames,
    },
    backend,
  };
}

// Generates 3 side-by-side 5-second Style Scout look tests with real Metal frames for comparison and selection.
async function generateCinemaLookTests(
  state: CinemaPreviewState,
  slug: string,
  format: NativeFormat,
  manifestOverride?: unknown,
): Promise<{ cards: CinemaLookTestCard[]; totalMs: number; backend: "metal" | "software" }> {
  const t0 = performance.now();
  const resolved = resolveManifestAndWords(slug, format, undefined, manifestOverride);
  if (!resolved) {
    throw new Error(`No Cinema manifest available for "${slug}" (${format}).`);
  }
  const { manifest, manifestPath, words } = resolved;
  const { scene, timeline: baseTimeline, atlas, atlasKey } = await loadCinemaSceneAtlas(state, manifestPath, manifest, words);

  const isWide = manifest.width > manifest.height;
  const thumbW = isWide ? 480 : 270;
  const thumbH = isWide ? 270 : 480;

  // Pick 3 representative beats spanning the opening 5 seconds (opening, mid-action, 5s payoff).
  const maxSec = Math.min(baseTimeline.durationSec - 0.1, 5.0);
  const slotDefs: LookTestSlot[] = [
    { slot: 0, label: "0.9s Opening", sec: Math.min(maxSec, 0.9) },
    { slot: 1, label: "2.8s Mechanism", sec: Math.min(maxSec, 2.8) },
    { slot: 2, label: "4.6s Payoff", sec: Math.min(maxSec, Math.max(0.2, baseTimeline.shots.length >= 4 ? baseTimeline.shots[3].startSec + 0.72 : 4.6)) },
  ];

  let usedBackend: "metal" | "software" = "software";
  const cards: CinemaLookTestCard[] = [];
  for (const preset of CINEMA_LOOK_PRESETS) {
    const rendered = await renderLookTestCard(state, manifest, words, scene, atlas, atlasKey, preset, slotDefs, thumbW, thumbH);
    usedBackend = rendered.backend;
    cards.push(rendered.card);
  }

  return {
    cards,
    totalMs: Number((performance.now() - t0).toFixed(1)),
    backend: usedBackend,
  };
}

// Reads a cached shot still PNG and refreshes its LRU recency.
function getCachedShotStill(state: CinemaPreviewState, key: string): Buffer | null {
  const bytes = state.shotStills.get(key);
  if (!bytes) return null;
  state.shotStills.delete(key);
  state.shotStills.set(key, bytes);
  return bytes;
}

// Stores a rendered shot still PNG under a bounded LRU cap.
function putCachedShotStill(state: CinemaPreviewState, key: string, bytes: Buffer, maxEntries: number): void {
  state.shotStills.delete(key);
  state.shotStills.set(key, bytes);
  while (state.shotStills.size > maxEntries) {
    const oldest = state.shotStills.keys().next().value;
    if (!oldest) break;
    state.shotStills.delete(oldest);
  }
}

// Renders or returns a cached real PNG still for one shot of a Cinema film.
async function renderCinemaShotStill(
  state: CinemaPreviewState,
  slug: string,
  format: NativeFormat,
  shotId: string,
  manifestOverride?: unknown,
  options?: { width?: number; hideCaptions?: boolean; maxCacheEntries?: number },
): Promise<CinemaShotStillResult> {
  const resolved = resolveManifestAndWords(slug, format, undefined, manifestOverride);
  if (!resolved) {
    throw new Error(`No Cinema manifest available for "${slug}" (${format}).`);
  }
  const { manifest, manifestPath, words } = resolved;
  const { scene, sceneHash, timeline, atlas, atlasKey } = await loadCinemaSceneAtlas(state, manifestPath, manifest, words);
  const targetShot = timeline.shots.find((s) => s.id === shotId);
  if (!targetShot) {
    throw new Error(`Shot "${shotId}" not found in Cinema manifest "${manifest.id}".`);
  }

  const hideCaptions = options?.hideCaptions !== false;
  const isWide = manifest.width >= manifest.height;
  const requestedW = typeof options?.width === "number" && Number.isFinite(options.width)
    ? Math.max(160, Math.min(960, Math.round(options.width)))
    : (isWide ? 480 : 270);
  const stillW = requestedW - (requestedW % 2);
  const rawH = Math.round((stillW * manifest.height) / manifest.width);
  const stillH = Math.max(90, rawH - (rawH % 2));
  const frameIndex = Math.min(
    targetShot.endFrame - 1,
    Math.max(targetShot.startFrame, targetShot.startFrame + Math.floor(targetShot.frameCount * 0.45)),
  );

  const darkroom = resolveDarkroomFinish(manifest.darkroom, channelDarkroomDefault(slug)).preset ?? undefined;

  const stillKey = keyOf({
    kind: "cinema-shot-still",
    slug,
    format,
    shotId: targetShot.id,
    sceneHash,
    atlasKey,
    width: stillW,
    height: stillH,
    frameIndex,
    hideCaptions,
    palette: manifest.palette,
    shot: targetShot.manifest,
    shotRange: [targetShot.startFrame, targetShot.endFrame],
    ...(darkroom ? { darkroom } : {}),
    ...(hideCaptions
      ? {}
      : {
          captions: timeline.captions.filter(
            (c) => c.endFrame > targetShot.startFrame && c.startFrame < targetShot.endFrame,
          ),
        }),
  });

  if (getCachedShotStill(state, stillKey)) {
    return {
      key: stillKey,
      url: `/api/cinema/shot-still?key=${stillKey}`,
      shotId: targetShot.id,
      frameIndex,
      width: stillW,
      height: stillH,
      cached: true,
      backend: "cache",
    };
  }

  let inflight = state.pendingStills.get(stillKey);
  if (!inflight) {
    const stillTimeline = hideCaptions ? { ...timeline, captions: [] } : timeline;
    inflight = (async () => {
      const packed = buildPackedFrames(stillTimeline, scene, atlas, [frameIndex]).frames[0];
      const rendered = await renderOneRgba(state, packed, atlas, atlasKey, stillW, stillH);
      const rgba = darkroom
        ? await applyDarkroomToRgba(rendered.rgba, stillW, stillH, darkroom)
        : rendered.rgba;
      const png = await encodeRawPngAsync(stillW, stillH, rgba, 4, 1);
      return { bytes: png, backend: rendered.backend };
    })();
    state.pendingStills.set(stillKey, inflight);
  }

  try {
    const { bytes, backend } = await inflight;
    putCachedShotStill(state, stillKey, bytes, options?.maxCacheEntries ?? MAX_SHOT_STILLS);
    return {
      key: stillKey,
      url: `/api/cinema/shot-still?key=${stillKey}`,
      shotId: targetShot.id,
      frameIndex,
      width: stillW,
      height: stillH,
      cached: false,
      backend,
    };
  } finally {
    state.pendingStills.delete(stillKey);
  }
}

// Stops all warm Metal worker processes and cleans up temporary preview artifacts.
function closeCinemaPreviewState(state: CinemaPreviewState): void {
  for (const worker of state.workers.values()) {
    worker.close();
  }
  state.workers.clear();
  state.sessions.clear();
  state.shotStills.clear();
  state.pendingStills.clear();
  fs.rmSync(state.rootDir, { recursive: true, force: true });
}

// Creates a reusable Cinema preview engine managing warm Metal workers, sessions, audio stems, shot stills, and shot clips.
export function createCinemaPreviewEngine() {
  const state: CinemaPreviewState = {
    rootDir: fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-preview-")),
    sessions: new Map<string, CinemaSession>(),
    audioFiles: new Map<string, string>(),
    shotClips: new Map<string, string>(),
    shotStills: new Map<string, Buffer>(),
    pendingStills: new Map<string, Promise<{ bytes: Buffer; backend: "metal" | "software" }>>(),
    workers: new Map<string, WarmMetalStageWorker>(),
    atlases: new Map<string, BuiltAtlas>(),
    softwareAtlases: new Map<string, SoftwareAtlas>(),
  };

  return {
    isCinemaFilm,
    hasSession: (id: string) => state.sessions.has(id),
    openSession: (film: Film, format: NativeFormat, opts?: { refresh?: string }) => openCinemaSession(state, film, format, opts),
    frame: (sessionId: string, frameIndex: number, encoding: FrameEncoding) => renderSessionFrame(state, sessionId, frameIndex, encoding),
    frames: (sessionId: string, indices: number[], encoding: FrameEncoding) => renderSessionFrames(state, sessionId, indices, encoding),
    audio: (key: string) => existingFilePath(state.audioFiles, key),
    inspectProject: (slug: string, format: NativeFormat, film?: Film, manifestOverride?: unknown) =>
      inspectCinemaProject(state, slug, format, film, manifestOverride),
    saveManifest: saveCinemaManifest,
    renderShotPreview: (slug: string, format: NativeFormat, shotId: string, manifestOverride?: unknown) =>
      renderCinemaShotPreview(state, slug, format, shotId, manifestOverride),
    renderShotStill: (
      slug: string,
      format: NativeFormat,
      shotId: string,
      manifestOverride?: unknown,
      options?: { width?: number; hideCaptions?: boolean; maxCacheEntries?: number },
    ) => renderCinemaShotStill(state, slug, format, shotId, manifestOverride, options),
    shotStill: (key: string) => getCachedShotStill(state, key),
    generateLookTests: (slug: string, format: NativeFormat, manifestOverride?: unknown) =>
      generateCinemaLookTests(state, slug, format, manifestOverride),
    shotClip: (key: string) => existingFilePath(state.shotClips, key),
    close: () => closeCinemaPreviewState(state),
  };
}

export type CinemaPreviewEngine = ReturnType<typeof createCinemaPreviewEngine>;

let sharedCinema: CinemaPreviewEngine | null = null;

// Returns the process-wide shared Cinema preview engine and cleans up on exit.
export function sharedCinemaPreviewEngine(): CinemaPreviewEngine {
  if (!sharedCinema) {
    const engine = createCinemaPreviewEngine();
    sharedCinema = engine;
    process.once("exit", () => engine.close());
  }
  return sharedCinema;
}
