/**
 * File Description: Composable FFmpeg Darkroom post-processing pass applying unified grade, grain, and vignette across Cinema MP4 exports and single RGBA preview frames.
 * Inputs and outputs: Input MP4 path + DarkroomPresetId -> finished H.264 MP4 preserving audio stream + DarkroomPassResult metadata; raw RGBA frame + DarkroomPresetId -> graded RGBA buffer; a lens's raw MP4 and its request -> the path of the finished MP4.
 * Used by: backend/cinema/runner.ts, backend/preview/cinemaPreview.ts, backend/cinema/lenses/live-stage/runner.ts and backend/cinema/lenses/lenses.test.ts.
 */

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
}

/** Result returned after Darkroom FFmpeg finishing completes. */
export interface DarkroomPassResult {
  preset: DarkroomPresetId;
  inputMp4: string;
  outputMp4: string;
  filtergraph: string;
}

// Applies a named Darkroom finishing pass via FFmpeg, preserving any existing audio stream without re-encoding audio.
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

  const res = spawnSyncBounded("ffmpeg", [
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
  ], { timeout: 120_000, encoding: "utf8" });

  if (res.status !== 0) {
    if (sameFile && fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    throw new Error(`Darkroom FFmpeg pass (${opts.preset}) failed: ${String(res.stderr ?? "").trim()}`);
  }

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

// Applies a named Darkroom finishing pass to a single raw RGBA8 frame buffer using the exact same FFmpeg filtergraph as export.
export function applyDarkroomToRgba(
  rgba: Buffer,
  width: number,
  height: number,
  preset: DarkroomPresetId,
  opts: DarkroomFilterOptions = {},
): Buffer {
  const expectedBytes = width * height * 4;
  if (rgba.length !== expectedBytes) {
    throw new Error(`Darkroom RGBA buffer length ${rgba.length} does not match ${width}x${height} (${expectedBytes} bytes).`);
  }
  const filtergraph = `${buildDarkroomFiltergraph(preset, opts)},format=rgba`;
  const res = spawnSyncBounded(
    "ffmpeg",
    [
      "-v", "error",
      "-f", "rawvideo",
      "-pix_fmt", "rgba",
      "-s", `${width}x${height}`,
      "-i", "pipe:0",
      "-vf", filtergraph,
      "-frames:v", "1",
      "-f", "rawvideo",
      "-pix_fmt", "rgba",
      "pipe:1",
    ],
    { input: rgba, timeout: 30_000, maxBuffer: Math.max(64 * 1024 * 1024, expectedBytes * 2) },
  );
  if (res.status !== 0) {
    throw new Error(`Darkroom RGBA pass (${preset}) failed: ${String(res.stderr ?? "").trim()}`);
  }
  const out = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout ?? "");
  if (out.length !== expectedBytes) {
    throw new Error(`Darkroom RGBA pass (${preset}) returned ${out.length} bytes, expected ${expectedBytes}.`);
  }
  return out;
}
