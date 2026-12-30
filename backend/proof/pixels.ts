/**
 * File Description: Downsample a lossless frame or decoded MP4 to the same RGB grid.
 * Used by: Canvas and Cinema comparisons.
 * Inputs and outputs: PNG or MP4 bytes -> RGB frames and mean absolute error.
 */
import assert from "node:assert/strict";
import { execFileSyncBounded } from "../proc";

export function pixels(source: string | Buffer, count = 1) {
  const file = typeof source === "string";
  return execFileSyncBounded("ffmpeg", [
    "-v", "error", "-i", file ? source : "pipe:0", "-frames:v", String(count),
    "-vf", "scale=320:180:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ], { input: file ? undefined : source, encoding: "buffer", maxBuffer: 320 * 180 * 3 * count + 1024 });
}

export function difference(a: Buffer, b: Buffer) {
  assert.equal(a.length, 320 * 180 * 3);
  assert.equal(a.length, b.length);
  return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
}
