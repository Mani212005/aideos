/**
 * File Description: macOS Metal instanced renderer wrapper with binary caching, timing telemetry, random-access frame rendering, streaming MP4 encoding, optional supersampling, and Linux software fallback.
 * Inputs and outputs: PackedFrame[] stream, texture atlas paths, and render options -> RGBA frame Buffers or H.264/AAC MP4 plus cold/warm performance metrics.
 * Used by: backend/cinema/runner.ts, backend/cinema/cli.ts, backend/cinema/cinema.test.ts.
 */

import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../../paths";
import { spawnSyncBounded } from "../../proc";
import type { AtlasMeta, PackedFrame } from "./math3d";
import { downsampleRgba, renderFrameSoftware, type SoftwareAtlas } from "./softwareStage";

/** Renderer backend mode. */
export type CinemaRenderBackend = "auto" | "metal" | "software";

/** Timing and throughput metrics collected during rendering. */
export interface RenderStageMetrics {
  backend: "metal" | "software";
  rendererVersion: string;
  binaryCompiled: boolean;
  coldCompileMs: number;
  shaderCompileMs: number;
  atlasUploadMs: number;
  frameCount: number;
  totalRenderMs: number;
  exportFps: number;
  frameMs: number[];
  warmSeekP50Ms: number;
  warmSeekP95Ms: number;
}

/** Options for rendering packed frames via Metal or software backend. */
export interface RenderStageOptions {
  width: number;
  height: number;
  atlasMeta: AtlasMeta;
  atlasRawPath: string;
  backend?: CinemaRenderBackend;
  cacheDir?: string;
  /** Renders at this many times the width and height and box-filters back down for clean edges (integer 1 to 4, default 1). */
  supersample?: number;
}

/** Internal pixels the software stage renders in one band; a larger frame renders band by band with the same result. */
const SOFTWARE_BAND_PIXELS = 2_100_000;

// Validates the supersample factor and returns it with the internal render size.
function supersampleSize(options: RenderStageOptions): { ss: number; width: number; height: number } {
  const ss = options.supersample ?? 1;
  if (!Number.isInteger(ss) || ss < 1 || ss > 4) throw new Error(`Cinema supersample must be an integer from 1 to 4, got ${ss}.`);
  return { ss, width: options.width * ss, height: options.height * ss };
}

/** Result of compiling or reusing the cached macOS Metal renderer binary. */
export interface MetalBinaryInfo {
  binaryPath: string;
  shaderPath: string;
  version: string;
  compiled: boolean;
  compileMs: number;
}

// Computes the p-th percentile (0..1) of a numeric array.
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Number(sorted[idx].toFixed(3));
}

// Computes a short content hash over stage.mm and lens.metal for deterministic binary cache keys.
function computeRendererVersion(stageSource: string, shaderSource: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(stageSource)
    .update("\n---\n")
    .update(shaderSource)
    .digest("hex")
    .slice(0, 12);
  return `aideos-cinema-metal-${hash}`;
}

// Compiles stage.mm with clang++ on macOS and caches the executable keyed by source hash.
export function ensureMetalBinary(cacheDir?: string): MetalBinaryInfo {
  const stageSrcPath = path.join(REPO_ROOT, "backend/cinema/craft/native/stage.mm");
  const shaderPath = path.join(REPO_ROOT, "backend/cinema/craft/shaders/lens.metal");
  const stageSrc = fs.readFileSync(stageSrcPath, "utf8");
  const shaderSrc = fs.readFileSync(shaderPath, "utf8");
  const version = computeRendererVersion(stageSrc, shaderSrc);

  const dir = cacheDir ?? path.join(REPO_ROOT, ".aideos/cinema-cache");
  fs.mkdirSync(dir, { recursive: true });
  const binaryPath = path.join(dir, version);

  if (fs.existsSync(binaryPath)) {
    return { binaryPath, shaderPath, version, compiled: false, compileMs: 0 };
  }

  const t0 = performance.now();
  const tmpBin = `${binaryPath}.${process.pid}.tmp`;
  const res = spawnSyncBounded(
    "clang++",
    [
      "-O3",
      "-std=c++17",
      "-fobjc-arc",
      "-framework",
      "Metal",
      "-framework",
      "Foundation",
      stageSrcPath,
      "-o",
      tmpBin,
    ],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const compileMs = performance.now() - t0;
  if (res.status !== 0) {
    if (fs.existsSync(tmpBin)) fs.unlinkSync(tmpBin);
    throw new Error(`Failed to compile Metal stage binary: ${res.stderr || res.stdout}`);
  }
  fs.renameSync(tmpBin, binaryPath);
  return { binaryPath, shaderPath, version, compiled: true, compileMs };
}

// Checks whether the macOS Metal renderer can be used on this host.
export function isMetalAvailable(): boolean {
  if (process.platform !== "darwin") return false;
  const res = spawnSyncBounded("clang++", ["--version"], { cwd: REPO_ROOT, encoding: "utf8" });
  return res.status === 0;
}

// Picks the concrete backend ("metal" or "software") from user preference and host capability.
export function resolveStageBackend(requested: CinemaRenderBackend = "auto"): "metal" | "software" {
  if (requested === "software") return "software";
  if (requested === "metal") {
    if (!isMetalAvailable()) {
      throw new Error("Metal backend requested, but macOS clang++ / Metal is unavailable on this host.");
    }
    return "metal";
  }
  return isMetalAvailable() ? "metal" : "software";
}

// Parses METRIC and FRAME lines emitted on stderr by stage.mm.
function parseStageStderr(stderrText: string): { shaderCompileMs: number; atlasUploadMs: number; frameMs: number[] } {
  let shaderCompileMs = 0;
  let atlasUploadMs = 0;
  const frameMs: number[] = [];
  for (const line of stderrText.split(/\r?\n/)) {
    const m = line.match(/METRIC shader_compile_ms=([0-9.]+) atlas_upload_ms=([0-9.]+)/);
    if (m) {
      shaderCompileMs = Number(m[1]);
      atlasUploadMs = Number(m[2]);
    }
    const fm = line.match(/^FRAME\s+\d+\s+([0-9.]+)/);
    if (fm) {
      frameMs.push(Number(fm[1]));
    }
  }
  return { shaderCompileMs, atlasUploadMs, frameMs };
}

// Generate only the next requested software frame so long encodes respect FFmpeg backpressure.
function softwareFrames(frames: readonly PackedFrame[], options: RenderStageOptions) {
  const t0 = performance.now();
  const raw = fs.readFileSync(options.atlasRawPath);
  const atlas: SoftwareAtlas = {
    width: options.atlasMeta.width,
    height: options.atlasMeta.height,
    rgba: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
  };
  const atlasUploadMs = performance.now() - t0;
  const frameMs: number[] = [];
  const size = supersampleSize(options);
  // Large internal frames render a band of rows at a time, so peak memory stays near one band's buffers.
  const bandRows = Math.max(size.ss, Math.floor(SOFTWARE_BAND_PIXELS / size.width / size.ss) * size.ss);
  // Renders one frame band by band and stitches the downsampled bands into the output frame.
  function renderBanded(frame: PackedFrame): Buffer {
    if (bandRows >= size.height) {
      return downsampleRgba(renderFrameSoftware(frame, atlas, size.width, size.height), size.width, size.height, size.ss);
    }
    const out = Buffer.allocUnsafe(options.width * options.height * 4);
    for (let y0 = 0; y0 < size.height; y0 += bandRows) {
      const y1 = Math.min(size.height, y0 + bandRows);
      const band = renderFrameSoftware(frame, atlas, size.width, size.height, y0, y1);
      downsampleRgba(band, size.width, y1 - y0, size.ss).copy(out, (y0 / size.ss) * options.width * 4);
    }
    return out;
  }
  // Yield each buffer directly to the encoder or the still-image collector.
  function* render() {
    for (const frame of frames) {
      const start = performance.now();
      const rgba = renderBanded(frame);
      frameMs.push(performance.now() - start);
      yield rgba;
    }
  }
  // Measure raster work independently of pipe stalls.
  function metrics(): RenderStageMetrics {
    const totalRenderMs = frameMs.reduce((sum, ms) => sum + ms, 0);
    return {
      backend: "software",
      rendererVersion: "aideos-cinema-software-1",
      binaryCompiled: false,
      coldCompileMs: 0,
      shaderCompileMs: 0,
      atlasUploadMs: Number(atlasUploadMs.toFixed(3)),
      frameCount: frames.length,
      totalRenderMs: Number(totalRenderMs.toFixed(3)),
      exportFps: totalRenderMs > 0 ? Number(((frames.length * 1000) / totalRenderMs).toFixed(2)) : 0,
      frameMs,
      warmSeekP50Ms: percentile(frameMs, 0.5),
      warmSeekP95Ms: percentile(frameMs, 0.95),
    };
  }
  return { buffers: render(), metrics };
}

// Renders an arbitrary list of PackedFrames (sequential or random-access) into RGBA8 Buffers with full telemetry.
export async function renderFrames(
  frames: readonly PackedFrame[],
  options: RenderStageOptions,
): Promise<{ rgbaFrames: Buffer[]; metrics: RenderStageMetrics }> {
  const backend = resolveStageBackend(options.backend ?? "auto");
  const size = supersampleSize(options);
  const frameBytes = size.width * size.height * 4;

  if (backend === "software") {
    const stream = softwareFrames(frames, options);
    return { rgbaFrames: Array.from(stream.buffers), metrics: stream.metrics() };
  }

  const bin = ensureMetalBinary(options.cacheDir);
  const tStart = performance.now();

  return new Promise((resolve, reject) => {
    const proc = spawn(
      bin.binaryPath,
      [
        "--width",
        String(size.width),
        "--height",
        String(size.height),
        "--shader",
        bin.shaderPath,
        "--atlas",
        options.atlasRawPath,
        "--atlas-width",
        String(options.atlasMeta.width),
        "--atlas-height",
        String(options.atlasMeta.height),
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    const outChunks: Buffer[] = [];
    let stderrText = "";

    proc.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      stderrText += chunk.toString("utf8");
    });
    proc.on("error", (err) => reject(err));
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Metal stage exited with code ${code}: ${stderrText}`));
        return;
      }
      const combined = Buffer.concat(outChunks);
      const expectedBytes = frames.length * frameBytes;
      if (combined.length !== expectedBytes) {
        reject(new Error(`Metal stage returned ${combined.length} bytes, expected ${expectedBytes}.`));
        return;
      }
      const rgbaFrames: Buffer[] = [];
      for (let i = 0; i < frames.length; i++) {
        const full = Buffer.from(combined.subarray(i * frameBytes, (i + 1) * frameBytes));
        rgbaFrames.push(downsampleRgba(full, size.width, size.height, size.ss));
      }
      const totalRenderMs = performance.now() - tStart;
      const parsed = parseStageStderr(stderrText);
      resolve({
        rgbaFrames,
        metrics: {
          backend: "metal",
          rendererVersion: bin.version,
          binaryCompiled: bin.compiled,
          coldCompileMs: Number(bin.compileMs.toFixed(3)),
          shaderCompileMs: parsed.shaderCompileMs,
          atlasUploadMs: parsed.atlasUploadMs,
          frameCount: frames.length,
          totalRenderMs: Number(totalRenderMs.toFixed(3)),
          exportFps: totalRenderMs > 0 ? Number(((frames.length * 1000) / totalRenderMs).toFixed(2)) : 0,
          frameMs: parsed.frameMs,
          warmSeekP50Ms: percentile(parsed.frameMs, 0.5),
          warmSeekP95Ms: percentile(parsed.frameMs, 0.95),
        },
      });
    });

    for (const f of frames) {
      proc.stdin.write(f.buffer);
    }
    proc.stdin.end();
  });
}

// Streams rendered frames directly into ffmpeg alongside a master WAV to produce an H.264/AAC MP4.
export async function renderFramesToMp4(
  frames: readonly PackedFrame[],
  audioWavPath: string,
  outMp4Path: string,
  options: RenderStageOptions & { fps: number; crf?: number },
): Promise<RenderStageMetrics> {
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
  const backend = resolveStageBackend(options.backend ?? "auto");
  const crf = options.crf ?? 18;
  const size = supersampleSize(options);

  if (backend === "software") {
    const stream = softwareFrames(frames, options);
    await encodeRgbaStreamToMp4(stream.buffers, audioWavPath, outMp4Path, options.width, options.height, options.fps, crf);
    return stream.metrics();
  }

  const bin = ensureMetalBinary(options.cacheDir);
  const tStart = performance.now();

  return new Promise((resolve, reject) => {
    const stageProc = spawn(
      bin.binaryPath,
      [
        "--width",
        String(size.width),
        "--height",
        String(size.height),
        "--shader",
        bin.shaderPath,
        "--atlas",
        options.atlasRawPath,
        "--atlas-width",
        String(options.atlasMeta.width),
        "--atlas-height",
        String(options.atlasMeta.height),
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    const ffProc = spawn(
      "ffmpeg",
      [
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        `${size.width}x${size.height}`,
        "-r",
        String(options.fps),
        "-i",
        "pipe:0",
        "-i",
        audioWavPath,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-vf",
        `scale=${options.width}:${options.height}:flags=area`,
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        String(crf),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-shortest",
        "-movflags",
        "+faststart",
        outMp4Path,
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );

    let stageStderr = "";
    let ffStderr = "";
    let stageCode: number | null = null;
    let ffCode: number | null = null;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      stageProc.kill("SIGKILL");
      ffProc.kill("SIGKILL");
      reject(err);
    };

    const checkDone = () => {
      if (settled || stageCode === null || ffCode === null) return;
      if (stageCode !== 0) {
        fail(new Error(`Metal stage failed (${stageCode}): ${stageStderr}`));
        return;
      }
      if (ffCode !== 0) {
        fail(new Error(`ffmpeg encode failed (${ffCode}): ${ffStderr}`));
        return;
      }
      settled = true;
      const totalRenderMs = performance.now() - tStart;
      const parsed = parseStageStderr(stageStderr);
      resolve({
        backend: "metal",
        rendererVersion: bin.version,
        binaryCompiled: bin.compiled,
        coldCompileMs: Number(bin.compileMs.toFixed(3)),
        shaderCompileMs: parsed.shaderCompileMs,
        atlasUploadMs: parsed.atlasUploadMs,
        frameCount: frames.length,
        totalRenderMs: Number(totalRenderMs.toFixed(3)),
        exportFps: totalRenderMs > 0 ? Number(((frames.length * 1000) / totalRenderMs).toFixed(2)) : 0,
        frameMs: parsed.frameMs,
        warmSeekP50Ms: percentile(parsed.frameMs, 0.5),
        warmSeekP95Ms: percentile(parsed.frameMs, 0.95),
      });
    };

    stageProc.stdout.pipe(ffProc.stdin);
    stageProc.stderr.on("data", (chunk: Buffer) => {
      stageStderr += chunk.toString("utf8");
    });
    ffProc.stderr.on("data", (chunk: Buffer) => {
      ffStderr += chunk.toString("utf8");
    });

    stageProc.on("error", (err) => fail(err));
    ffProc.on("error", (err) => fail(err));
    stageProc.on("close", (code) => {
      stageCode = code ?? 1;
      checkDone();
    });
    ffProc.on("close", (code) => {
      ffCode = code ?? 1;
      checkDone();
    });

    // Write frames sequentially respecting backpressure.
    const writeAll = async (): Promise<void> => {
      for (const f of frames) {
        if (!stageProc.stdin.write(f.buffer)) {
          await new Promise<void>((res) => stageProc.stdin.once("drain", res));
        }
      }
      stageProc.stdin.end();
    };
    writeAll().catch((err: unknown) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

// Encodes a lazy sequence of RGBA frames plus a WAV audio file into an H.264/AAC MP4.
function encodeRgbaStreamToMp4(
  rgbaFrames: Iterable<Buffer>,
  audioWavPath: string,
  outMp4Path: string,
  width: number,
  height: number,
  fps: number,
  crf: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const ff = spawn(
      "ffmpeg",
      [
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        `${width}x${height}`,
        "-r",
        String(fps),
        "-i",
        "pipe:0",
        "-i",
        audioWavPath,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        String(crf),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-shortest",
        "-movflags",
        "+faststart",
        outMp4Path,
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );

    let stderr = "";
    ff.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    ff.on("error", reject);
    ff.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg encode failed (${code}): ${stderr}`));
    });

    pipeline(rgbaFrames, ff.stdin).catch(reject);
  });
}
