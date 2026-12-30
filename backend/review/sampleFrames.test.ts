/**
 * File Description: Holds the review sampler to its label: every full-resolution frame streamSampleFrames hands over must
 * be the frame on screen at the time it is labelled with (the last frame that starts at or before it), at 30, 24 and
 * 29.97 fps, with a last interval shorter than the sample interval, and with exactly as many frames as there are labels
 * inside the clip. The clips are synthetic and lossless, and every frame carries its own number in its pixels.
 * Inputs and outputs: ffmpeg-made frame-numbered clips -> assertions on the decoded frame number at each label.
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import type { VideoFacts } from "../media/probe";
import { streamSampleFrames } from "./media";

const WIDTH = 64;
const HEIGHT = 16;
const EVERY_SEC = 2;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-sample-frames-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

// Makes a lossless gray clip whose frame N has N mod 256 in its left half and floor(N / 256) * 32 in its right half.
function numberedClip(rate: string, durationSec: number): string {
  const file = path.join(scratch, `clip-${rate.replace("/", "_")}-${durationSec}.mkv`);
  const picture = `color=black:s=${WIDTH}x${HEIGHT}:r=${rate}:d=${durationSec},format=gray,geq=lum='if(lt(X\\,${WIDTH / 2})\\,mod(N\\,256)\\,floor(N/256)*32)'`;
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", picture, "-c:v", "ffv1", file]);
  return file;
}

// Streams a clip through the sampler and reads each handed-over frame's number with its label.
async function sampled(file: string, durationSec: number): Promise<Array<{ t: number; frame: number }>> {
  const video = { path: file, width: WIDTH, height: HEIGHT, fps: 30, durationSec, hasAudio: false } as VideoFacts;
  const out: Array<{ t: number; frame: number }> = [];
  await streamSampleFrames(file, video, EVERY_SEC, async (gray, _index, t) => {
    out.push({ t, frame: gray[0] + 256 * Math.round(gray[WIDTH - 1] / 32) });
  });
  return out;
}

// The frame on screen at each label inside the clip: the last one that starts at or before it.
function expected(fps: number, durationSec: number): Array<{ t: number; frame: number }> {
  const labels: number[] = [];
  for (let t = EVERY_SEC / 2; t <= durationSec; t += EVERY_SEC) labels.push(t);
  return labels.map((t) => ({ t, frame: Math.floor(t * fps + 1e-6) }));
}

for (const [rate, fps, durationSec, name] of [
  ["30", 30, 7.3, "30 fps"],
  ["24", 24, 7.3, "24 fps"],
  ["30000/1001", 30000 / 1001, 7.3, "29.97 fps, where no frame starts on a label"],
  ["30", 30, 6.5, "a last interval shorter than the sample interval"],
  ["30", 30, 0.8, "a clip shorter than the first label"],
] as const) {
  test(`the review sampler hands over the frame on screen at each label: ${name}`, async () => {
    const file = numberedClip(rate, durationSec);
    assert.deepEqual(await sampled(file, durationSec), expected(fps, durationSec));
  });
}
