/**
 * File Description: Deterministic scene cut detection for a stored video asset. ffmpeg decodes the master into tiny 64 x 64 grey frames (every frame at its own time); a pure function scores how much each frame differs from the one before (mean pixel change plus grey histogram change) and calls a cut where that score jumps well above both a fixed floor and the frames just before it, so a camera move or a moving pattern is not a cut. Cuts closer than a minimum shot length keep only the stronger one. The cuts give the asset's segments, each with a one-frame poster. No network, no model: the same master always gives the same cuts.
 * Inputs and outputs: tiny grey frames and their times -> cut times in seconds; a master path and its frame times -> cuts and segments; segment times -> posters on disk.
 * Used by: backend/assets/tagging.ts, the tagging tests.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { probeFrameTimes } from "../media/probe";
import { passthroughFrames, runFfmpeg } from "./ffmpeg";
import { AssetRefusal } from "./limits";

/** The name and version of this method, recorded with the cuts so a later run with the same method skips the work. */
export const CUT_METHOD = "grey-diff/2";

/** The side of the square grey frames the detector compares. */
export const SCAN_SIDE = 64;
const SCAN_BYTES = SCAN_SIDE * SCAN_SIDE;
const HISTOGRAM_BINS = 32;

/** The settings of the detector. Every field has a default tuned on generated cuts, camera pans and moving test patterns. */
export interface CutOptions {
  /** The score a frame change must reach to be a cut (0 to 1). */
  threshold: number;
  /** How many times the mean score of the frames just before it a cut must be (so steady fast motion is not a cut). */
  ratio: number;
  /** How many frames before a candidate set its local level. */
  window: number;
  /** The shortest shot in seconds; of two cuts closer than this, only the stronger stays. */
  minShotSec: number;
}

export const CUT_DEFAULTS: CutOptions = { threshold: 0.3, ratio: 3, window: 6, minShotSec: 0.4 };

const BIN_WIDTH = 256 / HISTOGRAM_BINS;

/**
 * Builds the normalised grey histogram of one frame. Each pixel is shared between the two nearest bin centres in proportion to its
 * distance (soft bins), so encoder noise of a level or two in a flat frame that sits on a bin edge moves only a little weight, not
 * the whole frame into the next bin.
 */
function histogram(frame: Uint8Array): Float64Array {
  const bins = new Float64Array(HISTOGRAM_BINS);
  for (let i = 0; i < frame.length; i += 1) {
    const position = Math.min(HISTOGRAM_BINS - 1, Math.max(0, frame[i] / BIN_WIDTH - 0.5));
    const lower = Math.floor(position);
    const upper = Math.min(HISTOGRAM_BINS - 1, lower + 1);
    const share = position - lower;
    bins[lower] += 1 - share;
    bins[upper] += share;
  }
  for (let b = 0; b < HISTOGRAM_BINS; b += 1) bins[b] /= frame.length;
  return bins;
}

/** How much one grey frame differs from the one before it, from 0 (the same) to 1: half mean pixel change, half histogram change. */
export function frameChange(previous: Uint8Array, current: Uint8Array): number {
  if (previous.length !== current.length || current.length === 0) throw new Error("frameChange needs two frames of the same size");
  let pixel = 0;
  for (let i = 0; i < current.length; i += 1) pixel += Math.abs(current[i] - previous[i]);
  pixel /= current.length * 255;
  const a = histogram(previous);
  const b = histogram(current);
  let hist = 0;
  for (let bin = 0; bin < HISTOGRAM_BINS; bin += 1) hist += Math.abs(a[bin] - b[bin]);
  return (pixel + hist / 2) / 2;
}

/**
 * Finds the cuts in a list of frame change scores. `scores[i]` is the change from frame i-1 to frame i (scores[0] is ignored) and
 * `times[i]` is frame i's time in seconds; a cut is reported at the time of the first frame of the new shot. Pure and deterministic.
 */
export function detectCuts(scores: readonly number[], times: readonly number[], options: Partial<CutOptions> = {}): number[] {
  const settings = { ...CUT_DEFAULTS, ...options };
  if (scores.length !== times.length) throw new Error("detectCuts needs one time per score");
  const picked: Array<{ index: number; score: number }> = [];
  for (let i = 1; i < scores.length; i += 1) {
    const score = scores[i];
    if (!(score >= settings.threshold)) continue;
    const from = Math.max(1, i - settings.window);
    let level = 0;
    for (let j = from; j < i; j += 1) level += scores[j];
    level = i > from ? level / (i - from) : 0;
    if (score < settings.ratio * level) continue;
    const last = picked[picked.length - 1];
    if (last && times[i] - times[last.index] < settings.minShotSec) {
      if (score > last.score) picked[picked.length - 1] = { index: i, score };
      continue;
    }
    picked.push({ index: i, score });
  }
  return picked.map(({ index }) => Math.round(times[index] * 1000) / 1000);
}

/** The in and out times of the segments the cuts make, over a clip of `durationSec`. */
export function segmentsFromCuts(cuts: readonly number[], durationSec: number): Array<{ in: number; out: number }> {
  const bounds = [0, ...cuts.filter((cut) => cut > 0 && cut < durationSec), durationSec];
  const segments: Array<{ in: number; out: number }> = [];
  for (let i = 0; i + 1 < bounds.length; i += 1) segments.push({ in: bounds[i], out: bounds[i + 1] });
  return segments;
}

/** Every frame time of a video in seconds, in presentation order, counted from the first frame. */
export function frameSeconds(master: string): number[] {
  const times = probeFrameTimes(master);
  const [num, den] = times.timeBase;
  const first = times.pts[0];
  return times.pts.map((pts) => ((pts - first) * num) / den);
}

/** Decodes a video into tiny grey frames and returns the change score of each frame (streamed, so a 10 minute clip never sits in memory). */
export function scanFrameChanges(master: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const args = ["-v", "error", "-nostdin", "-i", master, "-an", "-vf", `scale=${SCAN_SIDE}:${SCAN_SIDE}:flags=area,format=gray`, ...passthroughFrames(), "-f", "rawvideo", "pipe:1"];
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    const scores: number[] = [];
    let previous: Uint8Array | null = null;
    let pending: Buffer = Buffer.alloc(0);
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      let offset = 0;
      while (pending.length - offset >= SCAN_BYTES) {
        const frame = new Uint8Array(pending.subarray(offset, offset + SCAN_BYTES));
        scores.push(previous ? frameChange(previous, frame) : 0);
        previous = frame;
        offset += SCAN_BYTES;
      }
      pending = pending.subarray(offset);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-4000);
    });
    child.on("error", (error) => reject(new AssetRefusal("undecodable", `could not run ffmpeg to find scene cuts (${error.message})`)));
    child.on("close", (code) => {
      if (code !== 0) reject(new AssetRefusal("undecodable", `ffmpeg could not read the master to find scene cuts: ${stderr.trim().split("\n").slice(-2).join(" | ")}`));
      else resolve(scores);
    });
  });
}

/** Finds the scene cuts of a master video: its frame times, its change scores and the detector. */
export async function findCuts(master: string, options: Partial<CutOptions> = {}): Promise<{ cuts: number[]; frameTimes: number[] }> {
  const frameTimes = frameSeconds(master);
  const scores = await scanFrameChanges(master);
  // A decoder may hand back one frame more or fewer than the packets list; compare only frames both agree on.
  const count = Math.min(frameTimes.length, scores.length);
  return { cuts: detectCuts(scores.slice(0, count), frameTimes.slice(0, count), options), frameTimes };
}

/** The index of the first frame at or after `seconds` (the last frame when none is). */
export function frameAt(frameTimes: readonly number[], seconds: number): number {
  for (let i = 0; i < frameTimes.length; i += 1) if (frameTimes[i] >= seconds - 1e-6) return i;
  return Math.max(0, frameTimes.length - 1);
}

/** The width of a segment poster in pixels (the long edge for a portrait clip). */
export const SEGMENT_POSTER_EDGE = 320;

/**
 * Writes one small JPEG poster per segment (the frame in its middle) into `dir` as 001.jpg, 002.jpg and so on, in one ffmpeg call,
 * and returns their file names in segment order.
 */
export async function buildSegmentPosters(master: string, dir: string, segments: ReadonlyArray<{ in: number; out: number }>, frameTimes: readonly number[]): Promise<string[]> {
  fs.mkdirSync(dir, { recursive: true });
  const frames = segments.map((segment) => frameAt(frameTimes, (segment.in + segment.out) / 2));
  const unique = [...new Set(frames)].sort((a, b) => a - b);
  const select = unique.map((n) => `eq(n,${n})`).join("+");
  const scale = `scale='if(gt(iw,ih),${SEGMENT_POSTER_EDGE},-2)':'if(gt(iw,ih),-2,${SEGMENT_POSTER_EDGE})':flags=lanczos`;
  const scratch = fs.mkdtempSync(path.join(dir, ".posters-"));
  try {
    await runFfmpeg(["-i", master, "-an", "-vf", `select='${select}',${scale},format=yuvj420p`, ...passthroughFrames(), "-q:v", "4", path.join(scratch, "%05d.jpg")], "undecodable", "ffmpeg could not make the segment posters");
    const written = fs.readdirSync(scratch).filter((name) => name.endsWith(".jpg")).sort();
    if (written.length !== unique.length) throw new AssetRefusal("undecodable", `ffmpeg made ${written.length} segment posters for ${unique.length} frames`);
    const byFrame = new Map(unique.map((frame, i) => [frame, path.join(scratch, written[i])]));
    return frames.map((frame, i) => {
      const name = `${String(i + 1).padStart(3, "0")}.jpg`;
      fs.copyFileSync(byFrame.get(frame) as string, path.join(dir, name));
      return name;
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
