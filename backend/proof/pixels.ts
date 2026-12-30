/**
 * File Description: Downsample a lossless frame or decoded MP4 to the same RGB grid.
 * Used by: Canvas and Cinema comparisons.
 * Inputs and outputs: PNG or MP4 bytes -> RGB frames and mean absolute error.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSyncBounded } from "../proc";

// Large, grainy PNGs can stall a synchronous ffmpeg call with both stdin and stdout piped.
export function previewPixels(root: string, bytes: Buffer) {
  const file = path.join(root, "preview.png");
  fs.writeFileSync(file, bytes);
  try {
    return pixels(file);
  } finally {
    fs.rmSync(file);
  }
}

export function pixels(source: string, count = 1) {
  return execFileSyncBounded("ffmpeg", [
    "-v", "error", "-i", source, "-frames:v", String(count),
    "-vf", "scale=320:180:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ], { encoding: "buffer", maxBuffer: 320 * 180 * 3 * count + 1024 });
}

export function difference(a: Buffer, b: Buffer) {
  assert.equal(a.length, 320 * 180 * 3);
  assert.equal(a.length, b.length);
  return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
}
