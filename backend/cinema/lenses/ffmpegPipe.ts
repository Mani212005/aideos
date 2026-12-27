/**
 * File Description: Shared streaming RGBA-to-FFmpeg MP4 encoder, ffprobe stream inspector, and held-frame cadence helper for 2D/2.5D lenses.
 * Inputs and outputs: Per-frame RGBA Uint8Array buffers -> H.264 MP4 file, motion/non-blank diagnostics, and ffprobe stream info.
 * Used by: backend/cinema/lenses/painters-desk/runner.ts, backend/cinema/lenses/expressive-2d/runner.ts, and lenses.test.ts.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { spawnSyncBounded } from "../../proc";
import type { HeldFrameCadence } from "./types";

/** Lightweight ffprobe summary of a rendered MP4 stream. */
export interface ProbedVideoStream {
  width: number;
  height: number;
  codecName: string;
  durationSec: number;
  frameCount: number;
  hasAudio: boolean;
}

/** Options for streaming rendered RGBA frames directly into FFmpeg H.264 output. */
export interface StreamRgbaToMp4Options {
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  outputMp4: string;
  audioPath?: string;
  renderFrame: (frameIndex: number, rgba: Uint8Array) => void;
}

/** Aggregate visual diagnostics measured during streaming encode. */
export interface StreamRenderMetrics {
  nonBlankFrames: number;
  meanFrameDelta: number;
  maxFrameDelta: number;
}

// Quantizes a frame index into a held-frame step index for on-2s (~12-15fps) or on-3s (~8-10fps) hand-drawn cadence.
export function heldFrameIndex(frameIndex: number, cadence: HeldFrameCadence): number {
  if (cadence === "on-2s") return Math.floor(frameIndex / 2);
  if (cadence === "on-3s") return Math.floor(frameIndex / 3);
  return frameIndex;
}

// Parses a #rrggbb hex string into an [r, g, b] byte tuple (0-255).
export function parseHexRgb(hex: string, fallback: readonly [number, number, number] = [20, 22, 28]): [number, number, number] {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return [fallback[0], fallback[1], fallback[2]];
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

// Measures whether a frame has non-uniform visual content and computes mean L1 pixel change against the previous frame.
function measureFrameStats(
  curr: Uint8Array,
  prev: Uint8Array | null,
  stride = 19,
): { nonBlank: boolean; delta: number } {
  const len = curr.length;
  let minLum = 255;
  let maxLum = 0;
  let diffSum = 0;
  let samples = 0;
  const step = stride * 4;
  for (let i = 0; i < len; i += step) {
    const r = curr[i];
    const g = curr[i + 1];
    const b = curr[i + 2];
    const lum = (r * 77 + g * 150 + b * 29) >> 8;
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
    if (prev) {
      diffSum += Math.abs(r - prev[i]) + Math.abs(g - prev[i + 1]) + Math.abs(b - prev[i + 2]);
    }
    samples++;
  }
  const nonBlank = maxLum - minLum > 8 || maxLum > 16;
  const delta = prev && samples > 0 ? diffSum / (samples * 3) : 0;
  return { nonBlank, delta };
}

// Streams RGBA frames one by one into FFmpeg stdin to encode an H.264 yuv420p MP4 with minimal memory footprint.
export async function streamRgbaFramesToMp4(opts: StreamRgbaToMp4Options): Promise<StreamRenderMetrics> {
  if (opts.width <= 0 || opts.height <= 0 || opts.width % 2 !== 0 || opts.height % 2 !== 0) {
    throw new Error(`Output dimensions must be positive even integers, got ${opts.width}x${opts.height}`);
  }
  if (opts.frameCount <= 0 || opts.fps <= 0) {
    throw new Error(`fps (${opts.fps}) and frameCount (${opts.frameCount}) must be positive`);
  }

  const { audioPath } = opts;
  if (audioPath && !fs.existsSync(audioPath)) {
    throw new Error(`Audio file does not exist: ${audioPath}`);
  }

  fs.mkdirSync(path.dirname(path.resolve(opts.outputMp4)), { recursive: true });

  const args: string[] = [
    "-y",
    "-loglevel", "error",
    "-f", "rawvideo",
    "-pix_fmt", "rgba",
    "-s", `${opts.width}x${opts.height}`,
    "-r", String(opts.fps),
    "-i", "pipe:0",
  ];

  if (audioPath) {
    args.push("-i", audioPath, "-shortest");
  }

  args.push(
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-preset", "fast",
    "-crf", "18",
    "-movflags", "+faststart",
  );
  if (audioPath) {
    args.push("-c:a", "aac", "-b:a", "192k");
  }
  args.push(opts.outputMp4);

  const proc = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const frameBytes = opts.width * opts.height * 4;
  let curr: Uint8Array = new Uint8Array(frameBytes);
  let prev: Uint8Array | null = null;
  let nonBlankFrames = 0;
  let deltaSum = 0;
  let maxFrameDelta = 0;

  const done = new Promise<void>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.trim()}`));
    });
  });

  for (let i = 0; i < opts.frameCount; i++) {
    opts.renderFrame(i, curr);
    const stats = measureFrameStats(curr, prev);
    if (stats.nonBlank) nonBlankFrames++;
    if (i > 0) {
      deltaSum += stats.delta;
      if (stats.delta > maxFrameDelta) maxFrameDelta = stats.delta;
    }

    const ok = proc.stdin.write(curr);
    if (!ok) {
      await new Promise<void>((resolve) => proc.stdin.once("drain", resolve));
    }

    if (!prev) prev = new Uint8Array(frameBytes);
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  proc.stdin.end();
  await done;

  return {
    nonBlankFrames,
    meanFrameDelta: opts.frameCount > 1 ? Number((deltaSum / (opts.frameCount - 1)).toFixed(3)) : 0,
    maxFrameDelta: Number(maxFrameDelta.toFixed(3)),
  };
}

// Probes an MP4 file with ffprobe and returns verified video stream dimensions, codec, duration, and audio presence.
export function probeMp4Stream(mp4Path: string): ProbedVideoStream {
  const res = spawnSyncBounded("ffprobe", [
    "-v", "error",
    "-print_format", "json",
    "-show_streams",
    "-show_format",
    mp4Path,
  ], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`ffprobe failed for ${mp4Path}: ${String(res.stderr ?? "").trim()}`);
  }
  const parsed = JSON.parse(String(res.stdout ?? "{}")) as {
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      nb_frames?: string;
      duration?: string;
    }>;
    format?: { duration?: string };
  };
  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video");
  if (!video || !video.width || !video.height) {
    throw new Error(`No valid video stream found in ${mp4Path}`);
  }
  const hasAudio = streams.some((s) => s.codec_type === "audio");
  const durationSec = Number(video.duration ?? parsed.format?.duration ?? 0);
  const frameCount = Number(video.nb_frames ?? 0);
  return {
    width: video.width,
    height: video.height,
    codecName: video.codec_name ?? "unknown",
    durationSec,
    frameCount,
    hasAudio,
  };
}
