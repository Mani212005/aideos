/**
 * File Description: Composable FFmpeg Darkroom post-processing pass applying unified grade, grain, and vignette across standalone MP4 exports and batched RGBA preview/contact-sheet frames asynchronously.
 * Inputs and outputs: Input MP4 path + DarkroomPresetId -> finished H.264 MP4 preserving audio stream + DarkroomPassResult metadata; raw RGBA frame(s) + DarkroomPresetId -> graded RGBA buffer(s).
 * Used by: backend/cinema/runner.ts, backend/preview/cinemaPreview.ts, and backend/cinema/lenses/lenses.test.ts.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { spawnSyncBounded } from "../../proc";
import { buildDarkroomFiltergraph, type DarkroomFilterOptions, type DarkroomPresetId } from "./presets";

/** Options for applying a Darkroom finishing pass to a rendered MP4 clip. */
export interface DarkroomPassOptions extends DarkroomFilterOptions {
  inputMp4: string;
  outputMp4: string;
  preset: DarkroomPresetId;
  crf?: number;
  /** Optional explicit timeout override in ms; otherwise scaled from the input clip's frame count and pixel dimensions. */
  timeoutMs?: number;
}

/** Result returned after Darkroom FFmpeg finishing completes. */
export interface DarkroomPassResult {
  preset: DarkroomPresetId;
  inputMp4: string;
  outputMp4: string;
  filtergraph: string;
}

const REFERENCE_FRAME_PIXELS = 1920 * 1080;
const MIN_PASS_TIMEOUT_MS = 120_000;
const PASS_BASE_OVERHEAD_MS = 60_000;
// Allows down to ~12.5 fps software encode at 1080p (~3.1 fps at 4K) before declaring a hang.
const MS_PER_1080P_FRAME = 80;

// Scales the FFmpeg Darkroom pass timeout proportionally to total frames and frame pixel area so long 1080p60/4K films never time out.
export function darkroomPassTimeoutMs(frameCount: number, width: number, height: number): number {
  const safeFrames = Math.max(1, Number.isFinite(frameCount) ? frameCount : 1);
  const safePixels = Math.max(1, (Number.isFinite(width) ? width : 1920) * (Number.isFinite(height) ? height : 1080));
  const scaledMs = PASS_BASE_OVERHEAD_MS + Math.ceil(((safeFrames * safePixels) / REFERENCE_FRAME_PIXELS) * MS_PER_1080P_FRAME);
  return Math.max(MIN_PASS_TIMEOUT_MS, scaledMs);
}

// Probes an MP4's dimensions and frame count (falling back to duration * fps) so applyDarkroomPass can scale its deadline.
function probeMp4DimensionsAndFrames(inputMp4: string): { frameCount: number; width: number; height: number } {
  const probe = spawnSyncBounded(
    "ffprobe",
    [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height,nb_frames,r_frame_rate",
      "-show_entries", "format=duration",
      "-of", "json",
      inputMp4,
    ],
    { encoding: "utf8" },
  );
  if (probe.status !== 0) {
    return { frameCount: 1, width: 1920, height: 1080 };
  }
  try {
    const parsed = JSON.parse(probe.stdout) as {
      streams?: Array<{ width?: number; height?: number; nb_frames?: string; r_frame_rate?: string }>;
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    const width = stream?.width && stream.width > 0 ? stream.width : 1920;
    const height = stream?.height && stream.height > 0 ? stream.height : 1080;
    const nbFrames = Number(stream?.nb_frames);
    if (Number.isFinite(nbFrames) && nbFrames > 0) {
      return { frameCount: Math.ceil(nbFrames), width, height };
    }
    const durationSec = Number(parsed.format?.duration);
    const [num, den] = (stream?.r_frame_rate ?? "30/1").split("/").map(Number);
    const fps = den && Number.isFinite(num / den) && num / den > 0 ? num / den : 30;
    const frameCount = Number.isFinite(durationSec) && durationSec > 0 ? Math.ceil(durationSec * fps) : 1;
    return { frameCount, width, height };
  } catch {
    return { frameCount: 1, width: 1920, height: 1080 };
  }
}

// Applies a named Darkroom finishing pass via FFmpeg asynchronously, preserving any existing audio stream without re-encoding audio.
export async function applyDarkroomPass(opts: DarkroomPassOptions): Promise<DarkroomPassResult> {
  if (!fs.existsSync(opts.inputMp4)) {
    throw new Error(`Darkroom input MP4 not found: ${opts.inputMp4}`);
  }
  const filtergraph = buildDarkroomFiltergraph(opts.preset, opts);
  const resolvedOut = path.resolve(opts.outputMp4);
  const resolvedIn = path.resolve(opts.inputMp4);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  // Support in-place finishing cleanly via a temporary sibling file.
  const sameFile = resolvedIn === resolvedOut;
  const targetPath = sameFile ? `${resolvedOut}.darkroom.tmp.mp4` : resolvedOut;
  const crf = opts.crf ?? 18;
  const probed = probeMp4DimensionsAndFrames(resolvedIn);
  const timeoutMs = opts.timeoutMs ?? darkroomPassTimeoutMs(probed.frameCount, probed.width, probed.height);

  await new Promise<void>((resolve, reject) => {
    const ff = spawn(
      "ffmpeg",
      [
        "-y",
        "-loglevel", "error",
        "-i", resolvedIn,
        "-vf", filtergraph,
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", String(crf),
        "-pix_fmt", "yuv420p",
        "-c:a", "copy",
        "-movflags", "+faststart",
        targetPath,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );

    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ff.kill("SIGKILL");
    }, timeoutMs);

    ff.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2048);
    });
    ff.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    ff.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) {
        resolve();
        return;
      }
      if (sameFile && fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      if (timedOut) {
        reject(new Error(`Darkroom FFmpeg pass (${opts.preset}) timed out after ${timeoutMs}ms (${probed.frameCount} frames at ${probed.width}x${probed.height}).`));
      } else {
        reject(new Error(`Darkroom FFmpeg pass (${opts.preset}) failed: ${stderr.trim()}`));
      }
    });
  });

  if (sameFile) {
    fs.renameSync(targetPath, resolvedOut);
  }

  return {
    preset: opts.preset,
    inputMp4: resolvedIn,
    outputMp4: resolvedOut,
    filtergraph,
  };
}

// Applies a named Darkroom finishing pass to one or more raw RGBA8 frames through a single asynchronous FFmpeg process.
export async function applyDarkroomToRgbaBatch(
  frames: readonly Buffer[],
  width: number,
  height: number,
  preset: DarkroomPresetId,
  opts: DarkroomFilterOptions = {},
): Promise<Buffer[]> {
  if (frames.length === 0) return [];
  const frameBytes = width * height * 4;
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].length !== frameBytes) {
      throw new Error(`Darkroom RGBA buffer[${i}] length ${frames[i].length} does not match ${width}x${height} (${frameBytes} bytes).`);
    }
  }
  const filtergraph = `${buildDarkroomFiltergraph(preset, opts)},format=rgba`;
  const timeoutMs = Math.max(30_000, Math.ceil(((frames.length * width * height) / REFERENCE_FRAME_PIXELS) * 200) + 20_000);

  return new Promise<Buffer[]>((resolve, reject) => {
    const ff = spawn(
      "ffmpeg",
      [
        "-v", "error",
        "-f", "rawvideo",
        "-pix_fmt", "rgba",
        "-s", `${width}x${height}`,
        "-r", "30",
        "-i", "pipe:0",
        "-vf", filtergraph,
        "-f", "rawvideo",
        "-pix_fmt", "rgba",
        "pipe:1",
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    const outChunks: Buffer[] = [];
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ff.kill("SIGKILL");
      reject(err);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      fail(new Error(`Darkroom RGBA pass (${preset}) timed out after ${timeoutMs}ms (${frames.length} frames at ${width}x${height}).`));
    }, timeoutMs);

    ff.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    ff.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2048);
    });
    ff.on("error", fail);
    ff.stdin.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "EPIPE") fail(err);
    });
    ff.on("close", (code) => {
      if (settled) return;
      clearTimeout(timer);
      if (code !== 0 || timedOut) {
        settled = true;
        reject(new Error(`Darkroom RGBA pass (${preset}) failed: ${stderr.trim()}`));
        return;
      }
      const combined = Buffer.concat(outChunks);
      const expectedTotal = frames.length * frameBytes;
      if (combined.length !== expectedTotal) {
        settled = true;
        reject(new Error(`Darkroom RGBA pass (${preset}) returned ${combined.length} bytes, expected ${expectedTotal}.`));
        return;
      }
      const graded: Buffer[] = [];
      for (let i = 0; i < frames.length; i++) {
        graded.push(Buffer.from(combined.subarray(i * frameBytes, (i + 1) * frameBytes)));
      }
      settled = true;
      resolve(graded);
    });

    const writeAll = async (): Promise<void> => {
      for (const frame of frames) {
        if (settled) return;
        if (!ff.stdin.write(frame)) {
          await new Promise<void>((res) => ff.stdin.once("drain", res));
        }
      }
      ff.stdin.end();
    };
    writeAll().catch((err: unknown) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

// Applies a named Darkroom finishing pass to a single raw RGBA8 frame buffer asynchronously using the exact same FFmpeg filtergraph as export.
export async function applyDarkroomToRgba(
  rgba: Buffer,
  width: number,
  height: number,
  preset: DarkroomPresetId,
  opts: DarkroomFilterOptions = {},
): Promise<Buffer> {
  const [graded] = await applyDarkroomToRgbaBatch([rgba], width, height, preset, opts);
  return graded;
}
