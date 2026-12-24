/**
 * File Description: Persistent warm Metal/software Cinema preview engine for Studio scrubbing, single-shot previews, and 3-Way Look Test generation.
 * Inputs and outputs: Cinema films/manifests, frame indices, and look presets -> PNG/JPEG preview frames, mixed audio stems, shot clips, and look-test cards.
 * Used by: backend/preview/previewRoutes.ts, backend/preview/cinemaRoutes.ts, backend/preview/cinemaPreview.test.ts.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { CINEMA_LOOK_PRESETS, type CinemaLookPreset } from "../../src/dl/cinemaPresets";
import { PORTRAIT_HUD_ZONES } from "../../src/dl/hudZones";
import { filmDirection } from "../../src/dl/productionControls";
import type { Film } from "../../src/dl/schema";
import { buildCinemaAtlas, type BuiltAtlas } from "../cinema/craft/atlas";
import { renderCinemaSoundtrack } from "../cinema/craft/audioSynth";
import { loadCinemaSoundAssets } from "../cinema/craft/libraryAudio";
import { evaluateHudSafety, type HudCheckSummary } from "../cinema/craft/hudOverlay";
import { CinemaStageBuilder, type PackedFrame, type ScreenRect } from "../cinema/craft/math3d";
import { ensureMetalBinary, resolveStageBackend, type CinemaRenderBackend } from "../cinema/craft/metalStage";
import { renderFrameSoftware, type SoftwareAtlas } from "../cinema/craft/softwareStage";
import { resolveCinemaTimeline, resolveFrameContext, type ResolvedCinemaTimeline } from "../cinema/cues";
import {
  buildPackedFrames,
  loadCinemaManifest,
  loadTimedWords,
  prepareNarration,
  renderCinemaShot,
} from "../cinema/runner";
import { loadCinemaScene, type CinemaSceneProgram } from "../cinema/sceneProgram";
import { parseCinemaManifest, type CinemaManifest } from "../cinema/schema";
import type { TimedWord } from "../pcm";
import { cinemaInputs } from "../reelCut/store";
import type { NativeFormat } from "../renderIr/emit";
import type { FrameEncoding, PreviewFrame, PreviewSessionInfo } from "./previewEngine";

const MAX_CINEMA_SESSIONS = 6;
const MAX_WARM_WORKERS = 3;
const MAX_SHOT_CLIPS = 8;

// Precomputed IEEE 802.3 CRC32 table for fast dependency-free PNG encoding.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

// Computes CRC32 over one or more Buffer slices for PNG chunk framing.
function crc32(parts: readonly Buffer[]): number {
  let crc = 0xffffffff;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      crc = CRC_TABLE[(crc ^ part[i]) & 0xff] ^ (crc >>> 8);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Wraps one PNG chunk with big-endian length, 4-byte ASCII type, payload, and CRC32.
function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32([typeBuf, data]), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

// Encodes raw RGBA8 pixels directly to PNG in pure TypeScript without spawning ffmpeg.
export function encodeRgbaToPng(rgba: Buffer, width: number, height: number): Buffer {
  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dstOff = y * (stride + 1);
    raw[dstOff] = 0; // filter type None
    rgba.copy(raw, dstOff + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 1 });
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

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
    binaryPath: string;
    shaderPath: string;
    atlasRawPath: string;
    atlasWidth: number;
    atlasHeight: number;
    width: number;
    height: number;
  }) {
    this.frameBytes = options.width * options.height * 4;
    this.queue = [];
    this.chunks = [];
    this.bufferedBytes = 0;
    this.closed = false;
    this.stderrTail = "";

    this.proc = spawn(
      options.binaryPath,
      [
        "--width",
        String(options.width),
        "--height",
        String(options.height),
        "--shader",
        options.shaderPath,
        "--atlas",
        options.atlasRawPath,
        "--atlas-width",
        String(options.atlasWidth),
        "--atlas-height",
        String(options.atlasHeight),
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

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
  id: string;
  slug: string;
  format: NativeFormat;
  manifest: CinemaManifest;
  timeline: ResolvedCinemaTimeline;
  scene: CinemaSceneProgram;
  atlas: BuiltAtlas;
  atlasKey: string;
  previewWidth: number;
  previewHeight: number;
  audioKey: string | null;
  audioPath: string | null;
  captionRects: Record<string, ScreenRect>;
  focalRects: Record<string, ScreenRect>;
  hudCheck: HudCheckSummary;
  info: Extract<PreviewSessionInfo, { supported: true }>;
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
  independent: boolean;
  manifestPath: string;
  manifest: CinemaManifest | null;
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
      cameraIntent: string;
      subject: string;
      flashOnCut: boolean;
      startSec: number;
      endSec: number;
      durationSec: number;
      startFrame: number;
      endFrame: number;
      startCue: CinemaManifest["shots"][number]["startCue"];
      captionY?: number;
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
  hudZones: typeof PORTRAIT_HUD_ZONES;
  hudCheck: HudCheckSummary | null;
  lookPresets: readonly CinemaLookPreset[];
}

// Hashes a JSON-serializable object into a 32-character lowercase hex identifier.
function hashKey(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

// Resolves a film's Cinema manifest override (stored in Studio undo history) or disk package manifest.
function resolveManifestAndWords(
  slug: string,
  format: NativeFormat,
  film?: Film,
  manifestOverride?: unknown,
): {
  independent: boolean;
  manifestPath: string;
  manifest: CinemaManifest;
  words: TimedWord[];
  narrationMono: Float32Array;
  sampleRate: number;
} | null {
  const inputs = cinemaInputs(slug, format);
  const embedded =
    manifestOverride ??
    (format === "reel" ? film?.cinema?.reelManifest ?? film?.cinema?.manifest : film?.cinema?.manifest);

  if (!embedded && !fs.existsSync(inputs.manifestPath)) {
    return null;
  }

  const manifest = embedded ? parseCinemaManifest(embedded) : loadCinemaManifest(inputs.manifestPath);
  const rawWords: TimedWord[] = fs.existsSync(inputs.wordsPath)
    ? loadTimedWords(inputs.wordsPath)
    : [];

  const wavPath = fs.existsSync(inputs.narrationWavPath) ? inputs.narrationWavPath : undefined;
  const prepared = prepareNarration(manifest, rawWords, wavPath);
  return {
    independent: inputs.independent,
    manifestPath: inputs.manifestPath,
    manifest,
    words: prepared.words,
    narrationMono: prepared.mono,
    sampleRate: prepared.sampleRate,
  };
}

// Applies a 3-Way Look Test preset onto a Cinema manifest without mutating the source manifest.
export function applyLookPresetToManifest(manifest: CinemaManifest, preset: CinemaLookPreset): CinemaManifest {
  return parseCinemaManifest({
    ...manifest,
    palette: { ...preset.palette },
    shots: manifest.shots.map((shot, idx) => ({
      ...shot,
      ground: preset.groundSequence[idx % preset.groundSequence.length] ?? shot.ground,
    })),
  });
}

// Creates a reusable Cinema preview engine managing warm Metal workers, sessions, audio stems, and shot clips.
export function createCinemaPreviewEngine(options?: { backend?: CinemaRenderBackend }) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-preview-"));
  const requestedBackend: CinemaRenderBackend = options?.backend ?? "auto";
  const sessions = new Map<string, CinemaSession>();
  const audioFiles = new Map<string, string>();
  const shotClips = new Map<string, string>();
  const workers = new Map<string, WarmMetalStageWorker>();
  const atlases = new Map<string, BuiltAtlas>();
  const softwareAtlases = new Map<string, SoftwareAtlas>();

  // Returns or compiles a cached texture atlas keyed by atlas spec content hash.
  const ensureAtlas = (specHash: string, buildFn: () => BuiltAtlas): BuiltAtlas => {
    const cached = atlases.get(specHash);
    if (cached && fs.existsSync(cached.rawPath) && fs.existsSync(cached.metaPath)) {
      return cached;
    }
    const built = buildFn();
    atlases.set(specHash, built);
    return built;
  };

  // Renders a single packed frame through a persistent warm Metal worker or software fallback.
  const renderOneRgba = async (
    packed: PackedFrame,
    atlas: BuiltAtlas,
    atlasKey: string,
    width: number,
    height: number,
  ): Promise<{ rgba: Buffer; backend: "metal" | "software"; renderMs: number }> => {
    const t0 = performance.now();
    const backend = resolveStageBackend(requestedBackend);
    if (backend === "software") {
      let swAtlas = softwareAtlases.get(atlasKey);
      if (!swAtlas) {
        const raw = fs.readFileSync(atlas.rawPath);
        swAtlas = {
          width: atlas.meta.width,
          height: atlas.meta.height,
          rgba: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
        };
        softwareAtlases.set(atlasKey, swAtlas);
      }
      const rgba = renderFrameSoftware(packed, swAtlas, width, height);
      return { rgba, backend: "software", renderMs: Number((performance.now() - t0).toFixed(2)) };
    }

    const workerKey = `${atlasKey}:${width}x${height}`;
    let worker = workers.get(workerKey);
    if (!worker || !worker.isAlive()) {
      const bin = ensureMetalBinary();
      worker = new WarmMetalStageWorker({
        binaryPath: bin.binaryPath,
        shaderPath: bin.shaderPath,
        atlasRawPath: atlas.rawPath,
        atlasWidth: atlas.meta.width,
        atlasHeight: atlas.meta.height,
        width,
        height,
      });
      workers.set(workerKey, worker);
      while (workers.size > MAX_WARM_WORKERS) {
        const oldestKey = workers.keys().next().value as string;
        workers.get(oldestKey)?.close();
        workers.delete(oldestKey);
      }
    }

    const rgba = await worker.render(packed);
    return { rgba, backend: "metal", renderMs: Number((performance.now() - t0).toFixed(2)) };
  };

  // Returns true when a film should be previewed through the Cinema optical engine instead of the legacy canvas worker.
  const isCinemaFilm = (film: Film, format: NativeFormat): boolean => {
    if (film.cinema?.manifest || (format === "reel" && film.cinema?.reelManifest)) return true;
    const inputs = cinemaInputs(film.id, format);
    if (fs.existsSync(inputs.manifestPath)) return true;
    return filmDirection(film) === "cinema" && fs.existsSync(inputs.manifestPath);
  };

  // Opens or reuses a Cinema preview session compatible with Studio's FilmPreviewCanvas contract.
  const openSession = async (
    film: Film,
    format: NativeFormat,
    opts?: { refresh?: string },
  ): Promise<PreviewSessionInfo> => {
    const resolved = resolveManifestAndWords(film.id, format, film);
    if (!resolved) {
      return {
        supported: false,
        kind: "unsupported",
        reasons: [`No Cinema manifest found for "${film.id}" (${format}).`],
      };
    }

    const { manifest, manifestPath, words, narrationMono, sampleRate } = resolved;
    const { program: scene, hash: sceneHash } = await loadCinemaScene(manifestPath, manifest.scene);
    const timeline = resolveCinemaTimeline(manifest, words);
    const atlasSpec = scene.buildAtlasSpec(timeline);
    const atlasKey = hashKey({ atlasSpec, sceneHash });
    const atlas = ensureAtlas(atlasKey, () => buildCinemaAtlas(atlasSpec, path.join(rootDir, "atlas", atlasKey)));

    // Render interactive preview at crisp half-res (e.g. 540x960 or 960x540) so Metal seeks land in ~3-15 ms.
    const previewWidth = manifest.width >= 1080 ? Math.round(manifest.width / 2) : manifest.width;
    const previewHeight = manifest.height >= 1080 ? Math.round(manifest.height / 2) : manifest.height;

    const sessionId = hashKey({
      v: "cinema-preview-1",
      slug: film.id,
      format,
      sceneHash,
      manifest,
      words,
      refresh: opts?.refresh ?? null,
    });

    const existing = sessions.get(sessionId);
    if (existing) {
      sessions.delete(sessionId);
      sessions.set(sessionId, existing);
      return existing.info;
    }

    // Pre-compute caption and focal rects across the timeline for HUD checking and overlay boxes.
    const sampleIndices = Array.from({ length: timeline.frameCount }, (_, i) => i);
    const { captionRects, focalRects } = buildPackedFrames(timeline, scene, atlas, sampleIndices);
    const hudCheck = evaluateHudSafety(
      manifest.width,
      manifest.height,
      Object.entries(captionRects).map(([id, rect]) => ({ id, rect })),
      Object.entries(focalRects).map(([id, rect]) => ({ id, rect })),
    );

    // Synthesize audio once per unique audio content key (music choice and effect plan included).
    const soundAssets = loadCinemaSoundAssets(timeline);
    const audioKey = hashKey({
      v: "cinema-audio-2",
      music: soundAssets.music.source === "library" ? { ...soundAssets.music.choice, sha256: soundAssets.music.item.sha256 } : soundAssets.music,
      effects: soundAssets.effects,
      score: manifest.score,
      audioCues: timeline.audioCues,
      edits: timeline.edits,
      words,
      durationSec: timeline.durationSec,
    });
    let audioPath = audioFiles.get(audioKey) ?? null;
    if (!audioPath || !fs.existsSync(audioPath)) {
      const stemsDir = path.join(rootDir, "audio", audioKey);
      const audioMetrics = renderCinemaSoundtrack(timeline, narrationMono, sampleRate, stemsDir, soundAssets);
      audioPath = audioMetrics.stems.masterPath;
      audioFiles.set(audioKey, audioPath);
    }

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
      id: sessionId,
      slug: film.id,
      format,
      manifest,
      timeline,
      scene,
      atlas,
      atlasKey,
      previewWidth,
      previewHeight,
      audioKey,
      audioPath,
      captionRects,
      focalRects,
      hudCheck,
      info,
    };
    sessions.set(sessionId, session);
    while (sessions.size > MAX_CINEMA_SESSIONS) {
      const oldest = sessions.keys().next().value as string;
      sessions.delete(oldest);
    }

    return info;
  };

  // Renders one frame of an open Cinema preview session as PNG (even when playback asks for scaled width).
  const frame = async (sessionId: string, frameIndex: number, encoding: FrameEncoding): Promise<PreviewFrame> => {
    const session = sessions.get(sessionId);
    if (!session) {
      throw new Error(`Cinema preview session "${sessionId}" expired.`);
    }
    const clamped = Math.max(0, Math.min(session.timeline.frameCount - 1, Math.round(frameIndex)));
    const ctx = resolveFrameContext(session.timeline, clamped);
    const stage = new CinemaStageBuilder(
      session.atlas.meta,
      clamped,
      session.manifest.width,
      session.manifest.height,
    );
    stage.setCameraMove(ctx.camera);
    session.scene.renderFrame(ctx, stage, session.atlas.meta);
    const packed = stage.pack();

    const { rgba } = await renderOneRgba(
      packed,
      session.atlas,
      session.atlasKey,
      session.previewWidth,
      session.previewHeight,
    );

    const outW =
      encoding.width && encoding.width < session.previewWidth
        ? Math.max(64, Math.round(encoding.width))
        : session.previewWidth;
    const outH =
      outW === session.previewWidth
        ? session.previewHeight
        : Math.max(64, Math.round((outW * session.previewHeight) / session.previewWidth));
    const scaled = scaleRgba(rgba, session.previewWidth, session.previewHeight, outW, outH);
    const pngBytes = encodeRgbaToPng(scaled, outW, outH);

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
  };

  // Renders a contiguous playback batch of Cinema frames using the warm worker.
  const frames = async (
    sessionId: string,
    indices: number[],
    encoding: FrameEncoding,
  ): Promise<PreviewFrame[]> => {
    const out: PreviewFrame[] = [];
    for (const idx of indices) {
      out.push(await frame(sessionId, idx, encoding));
    }
    return out;
  };

  // Returns the local WAV path for a Cinema preview session audio key.
  const audio = (key: string): string | null => {
    const found = audioFiles.get(key);
    return found && fs.existsSync(found) ? found : null;
  };

  // Returns the full Cinema project snapshot for Studio's Shot Inspector and Style Scout.
  const inspectProject = async (
    slug: string,
    format: NativeFormat,
    film?: Film,
    manifestOverride?: unknown,
  ): Promise<CinemaProjectSnapshot> => {
    const resolved = resolveManifestAndWords(slug, format, film, manifestOverride);
    if (!resolved) {
      return {
        available: false,
        slug,
        format,
        independent: false,
        manifestPath: cinemaInputs(slug, format).manifestPath,
        manifest: null,
        lookPreset: film?.cinema?.lookPreset ?? null,
        timeline: null,
        hudZones: PORTRAIT_HUD_ZONES,
        hudCheck: null,
        lookPresets: CINEMA_LOOK_PRESETS,
      };
    }

    const { independent, manifestPath, manifest, words } = resolved;
    const timeline = resolveCinemaTimeline(manifest, words);
    const { program: scene, hash: sceneHash } = await loadCinemaScene(manifestPath, manifest.scene);
    const atlasSpec = scene.buildAtlasSpec(timeline);
    const atlasKey = hashKey({ atlasSpec, sceneHash });
    const atlas = ensureAtlas(atlasKey, () => buildCinemaAtlas(atlasSpec, path.join(rootDir, "atlas", atlasKey)));
    const { captionRects, focalRects } = buildPackedFrames(
      timeline,
      scene,
      atlas,
      Array.from({ length: timeline.frameCount }, (_, i) => i),
    );
    const hudCheck = evaluateHudSafety(
      manifest.width,
      manifest.height,
      Object.entries(captionRects).map(([id, rect]) => ({ id, rect })),
      Object.entries(focalRects).map(([id, rect]) => ({ id, rect })),
    );

    return {
      available: true,
      slug,
      format,
      independent,
      manifestPath,
      manifest,
      lookPreset: film?.cinema?.lookPreset ?? null,
      timeline: {
        fps: timeline.fps,
        width: manifest.width,
        height: manifest.height,
        frameCount: timeline.frameCount,
        durationSec: timeline.durationSec,
        shots: timeline.shots.map((s) => ({
          id: s.id,
          index: s.index,
          ground: s.manifest.ground,
          cameraIntent: s.manifest.cameraIntent,
          subject: s.manifest.subject,
          flashOnCut: s.manifest.flashOnCut,
          startSec: Number(s.startSec.toFixed(3)),
          endSec: Number(s.endSec.toFixed(3)),
          durationSec: Number(s.durationSec.toFixed(3)),
          startFrame: s.startFrame,
          endFrame: s.endFrame,
          startCue: s.manifest.startCue,
          captionY: typeof s.manifest.params?.captionY === "number" ? s.manifest.params.captionY : undefined,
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
      },
      hudZones: PORTRAIT_HUD_ZONES,
      hudCheck,
      lookPresets: CINEMA_LOOK_PRESETS,
    };
  };

  // Persists a validated Cinema manifest to its package location (cinema/manifest.json or reel/cinema/manifest.json).
  const saveManifest = (slug: string, format: NativeFormat, rawManifest: unknown): { manifestPath: string; manifest: CinemaManifest } => {
    const manifest = parseCinemaManifest(rawManifest);
    const inputs = cinemaInputs(slug, format);
    fs.mkdirSync(path.dirname(inputs.manifestPath), { recursive: true });
    fs.writeFileSync(inputs.manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    return { manifestPath: inputs.manifestPath, manifest };
  };

  // Re-renders one named shot cleanly to a fast preview MP4 clip and returns its served key and timing metrics.
  const renderShotPreview = async (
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
  }> => {
    const resolved = resolveManifestAndWords(slug, format, undefined, manifestOverride);
    if (!resolved) {
      throw new Error(`No Cinema manifest available for "${slug}" (${format}).`);
    }
    const { program: sceneProgram, hash: sceneHash } = await loadCinemaScene(
      resolved.manifestPath,
      resolved.manifest.scene,
    );
    const key = hashKey({ slug, format, shotId, sceneHash, manifest: resolved.manifest });
    const outDir = path.join(rootDir, "shots", key);
    fs.mkdirSync(outDir, { recursive: true });
    const tmpManifestPath = path.join(outDir, "manifest.json");
    const tmpWordsPath = path.join(outDir, "words.json");
    fs.writeFileSync(tmpManifestPath, JSON.stringify(resolved.manifest, null, 2), "utf8");
    fs.writeFileSync(tmpWordsPath, JSON.stringify({ words: resolved.words }, null, 2), "utf8");

    const inputs = cinemaInputs(slug, format);
    const width = resolved.manifest.width >= 1080 ? Math.round(resolved.manifest.width / 2) : resolved.manifest.width;
    const height = resolved.manifest.height >= 1080 ? Math.round(resolved.manifest.height / 2) : resolved.manifest.height;
    const res = await renderCinemaShot({
      sceneProgram,
      manifestPath: tmpManifestPath,
      shotId,
      wordsPath: tmpWordsPath,
      narrationWavPath: fs.existsSync(inputs.narrationWavPath) ? inputs.narrationWavPath : undefined,
      outDir,
      backend: requestedBackend,
      width,
      height,
    });
    shotClips.set(key, res.mp4Path);
    while (shotClips.size > MAX_SHOT_CLIPS) {
      const oldest = shotClips.keys().next().value as string;
      shotClips.delete(oldest);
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
  };

  // Generates 3 side-by-side 5-second Style Scout look tests with real Metal frames for comparison and selection.
  const generateLookTests = async (
    slug: string,
    format: NativeFormat,
    manifestOverride?: unknown,
  ): Promise<{ cards: CinemaLookTestCard[]; totalMs: number; backend: "metal" | "software" }> => {
    const t0 = performance.now();
    const resolved = resolveManifestAndWords(slug, format, undefined, manifestOverride);
    if (!resolved) {
      throw new Error(`No Cinema manifest available for "${slug}" (${format}).`);
    }
    const { manifest, manifestPath, words } = resolved;
    const { program: scene, hash: sceneHash } = await loadCinemaScene(manifestPath, manifest.scene);
    const baseTimeline = resolveCinemaTimeline(manifest, words);
    const atlasSpec = scene.buildAtlasSpec(baseTimeline);
    const atlasKey = hashKey({ atlasSpec, sceneHash });
    const atlas = ensureAtlas(atlasKey, () => buildCinemaAtlas(atlasSpec, path.join(rootDir, "atlas", atlasKey)));

    const isWide = manifest.width > manifest.height;
    const thumbW = isWide ? 480 : 270;
    const thumbH = isWide ? 270 : 480;

    // Pick 3 representative beats spanning the opening 5 seconds (opening, mid-action, 5s payoff).
    const maxSec = Math.min(baseTimeline.durationSec - 0.1, 5.0);
    const slotDefs = [
      { slot: 0, label: "0.9s Opening", sec: Math.min(maxSec, 0.9) },
      { slot: 1, label: "2.8s Mechanism", sec: Math.min(maxSec, 2.8) },
      { slot: 2, label: "4.6s Payoff", sec: Math.min(maxSec, Math.max(0.2, baseTimeline.shots.length >= 4 ? baseTimeline.shots[3].startSec + 0.72 : 4.6)) },
    ];

    let usedBackend: "metal" | "software" = "software";
    const cards: CinemaLookTestCard[] = [];

    for (const preset of CINEMA_LOOK_PRESETS) {
      const variant = applyLookPresetToManifest(manifest, preset);
      const variantTl = resolveCinemaTimeline(variant, words);
      const sampleFrames: CinemaLookTestCard["frames"] = [];
      const captionRects: Array<{ id: string; rect: ScreenRect }> = [];
      const focalRects: Array<{ id: string; rect: ScreenRect }> = [];

      for (const slotDef of slotDefs) {
        const frameIdx = Math.max(0, Math.min(variantTl.frameCount - 1, Math.round(slotDef.sec * variantTl.fps)));
        const ctx = resolveFrameContext(variantTl, frameIdx);
        const stage = new CinemaStageBuilder(atlas.meta, frameIdx, variant.width, variant.height);
        stage.setCameraMove(ctx.camera);
        scene.renderFrame(ctx, stage, atlas.meta);
        const packed = stage.pack();
        if (ctx.activeCaption && packed.captionRect) {
          captionRects.push({ id: ctx.activeCaption.id, rect: packed.captionRect });
        }
        if (packed.focalRect) {
          focalRects.push({ id: ctx.shot.id, rect: packed.focalRect });
        }

        const rendered = await renderOneRgba(packed, atlas, atlasKey, thumbW, thumbH);
        usedBackend = rendered.backend;
        const png = encodeRgbaToPng(rendered.rgba, thumbW, thumbH);
        sampleFrames.push({
          slot: slotDef.slot,
          label: slotDef.label,
          timeSec: Number((frameIdx / variantTl.fps).toFixed(2)),
          frame: frameIdx,
          dataUrl: `data:image/png;base64,${png.toString("base64")}`,
        });
      }

      const hud = evaluateHudSafety(variant.width, variant.height, captionRects, focalRects);
      cards.push({
        preset,
        hudPassed: hud.passed,
        captionCollisions: hud.captionCollisions,
        frames: sampleFrames,
      });
    }

    return {
      cards,
      totalMs: Number((performance.now() - t0).toFixed(1)),
      backend: usedBackend,
    };
  };

  // Returns the local MP4 file path for a rendered single-shot preview clip key.
  const shotClip = (key: string): string | null => {
    const found = shotClips.get(key);
    return found && fs.existsSync(found) ? found : null;
  };

  // Stops all warm Metal worker processes and cleans up temporary preview artifacts.
  const close = (): void => {
    for (const worker of workers.values()) {
      worker.close();
    }
    workers.clear();
    sessions.clear();
    fs.rmSync(rootDir, { recursive: true, force: true });
  };

  return {
    isCinemaFilm,
    hasSession: (id: string) => sessions.has(id),
    hasAudio: (key: string) => audioFiles.has(key),
    openSession,
    frame,
    frames,
    audio,
    inspectProject,
    saveManifest,
    renderShotPreview,
    generateLookTests,
    shotClip,
    close,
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
