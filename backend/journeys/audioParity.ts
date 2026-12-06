/**
 * File Description: The audio parity measures of the native renderer journeys (slice 4 and slice 1b of the Remotion removal): renders a delivered composition's audio with Remotion and the delivered mp4 with `aideos-render video`, and compares the two tracks on sample peak, integrated loudness and RMS (within 0.5 dB), on the RMS of every audible half second (a steady one within 0.5 dB, one holding a ramp within 1.5 dB, because Remotion holds each frame's volume for a whole decoder packet and rounds it to steps of 1/97) and on the correlation of their 10 ms level envelopes; the sample correlation at the best lag within 1 ms is reported for the record.
 * Inputs and outputs: a film, a format, a staging directory and the two rendered files -> the comparison and the list of measures outside the bar.
 * Used by: backend/journeys/legacy_audio_native.journey.ts, backend/journeys/imported_footage.journey.ts, backend/journeys/footage_stages.journey.ts.
 */

import { execFileSync } from "node:child_process";
import { REPO_ROOT } from "./harness";
import { emitFilmIr, nativeRendererBinary, stageRenderPackage } from "../nativeRenderer";
import { measureLoudness } from "../review/media";
import type { NativeFormat } from "../renderIr/emit";
import type { Film } from "../../src/dl/schema";

/** The parity bar of slice 4: peak, loudness and RMS within 0.5 dB of Remotion. */
const LEVEL_DB_MAX = 0.5;
/** A half second holding a ramp: Remotion's packet-held, 1/97-stepped volume moves a fade by up to a packet. */
const RAMP_WINDOW_DB_MAX = 1.5;
/** A half second whose Remotion level is within this of both neighbours is steady (no fade or duck in it). */
const STEADY_DB = 0.25;
/** Waveform agreement: the Pearson correlation of the two tracks' 10 ms RMS envelopes. */
const ENVELOPE_CORRELATION_MIN = 0.98;
/** Half-second windows quieter than this in the Remotion track are not compared (silence). */
const WINDOW_FLOOR_DB = -60;
/** The sample rate both tracks are compared at. */
export const RATE = 48_000;

// Renders a delivered composition's audio with Remotion, as j14 does; `concurrency` pins the number of browser tabs (Remotion's default when absent).
export function renderRemotion(composition: "Long" | "Reel", out: string, publicDir: string, concurrency?: number): void {
  execFileSync("npx", ["remotion", "render", "src/index.ts", composition, out, "--codec=wav", `--public-dir=${publicDir}`, "--log=error", ...(concurrency ? [`--concurrency=${concurrency}`] : [])], { cwd: REPO_ROOT, stdio: "pipe", maxBuffer: 16 * 1024 * 1024 });
}

// Renders the delivered mp4 with the native renderer from the film's emitted Render IR.
export function renderNative(film: Film, format: NativeFormat, dir: string, out: string): void {
  const irPath = stageRenderPackage(emitFilmIr(film, format), dir);
  execFileSync(nativeRendererBinary(), ["video", irPath, "--package", dir, "--format", format, "--out", out, "--profile", "draft"], { stdio: "pipe", maxBuffer: 16 * 1024 * 1024 });
}

// Decodes a file's first audio track to interleaved stereo 48 kHz float samples.
function samples(file: string): Float32Array {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-map", "0:a:0", "-ac", "2", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 512 * 1024 * 1024 });
  return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
}

// Converts a mean square to decibels.
function db(meanSquare: number): number {
  return 10 * Math.log10(Math.max(meanSquare, 1e-20));
}

// The Pearson correlation of two equally long series.
function pearson(x: ArrayLike<number>, y: ArrayLike<number>, n = Math.min(x.length, y.length), dx = 0, dy = 0): number {
  let sx = 0, sy = 0, sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i + dx];
    const b = y[i + dy];
    sx += a; sy += b; sxy += a * b; sxx += a * a; syy += b * b;
  }
  return (n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy));
}

// The mean square of each consecutive block of `size` samples.
function blockPower(x: Float32Array, n: number, size: number): number[] {
  const out: number[] = [];
  for (let start = 0; start + size <= n; start += size) {
    let sum = 0;
    for (let i = start; i < start + size; i++) sum += x[i] * x[i];
    out.push(sum / size);
  }
  return out;
}

/** One half second of both tracks. */
interface Window {
  atSec: number;
  remotionDb: number;
  nativeDb: number;
  steady: boolean;
}

/** What the journey compares between the two tracks. */
export interface Comparison {
  peakDb: [number, number];
  lufs: [number, number];
  rmsDb: [number, number];
  windows: Window[];
  envelopeCorrelation: number;
  sampleCorrelation: { value: number; lag: number };
}

// Measures both tracks over the common length: sample peak, integrated loudness, RMS, every audible half second, the 10 ms envelope correlation and, for the record, the sample correlation at the best lag within 1 ms.
export function compare(remotionFile: string, nativeFile: string): Comparison {
  const a = samples(remotionFile);
  const b = samples(nativeFile);
  const n = Math.min(a.length, b.length);
  let peakA = 0, peakB = 0, sqA = 0, sqB = 0;
  for (let i = 0; i < n; i++) {
    peakA = Math.max(peakA, Math.abs(a[i]));
    peakB = Math.max(peakB, Math.abs(b[i]));
    sqA += a[i] * a[i];
    sqB += b[i] * b[i];
  }
  const halfA = blockPower(a, n, RATE).map(db); // RATE interleaved stereo samples are half a second
  const halfB = blockPower(b, n, RATE).map(db);
  const windows = halfA.flatMap((remotionDb, i) => remotionDb < WINDOW_FLOOR_DB ? [] : [{
    atSec: i / 2, remotionDb, nativeDb: halfB[i],
    steady: i > 0 && i < halfA.length - 1 && Math.abs(remotionDb - halfA[i - 1]) < STEADY_DB && Math.abs(remotionDb - halfA[i + 1]) < STEADY_DB,
  }]);
  const envelopeCorrelation = pearson(blockPower(a, n, RATE / 50).map(Math.sqrt), blockPower(b, n, RATE / 50).map(Math.sqrt));
  let sampleCorrelation = { value: -1, lag: 0 };
  for (let lag = -96; lag <= 96; lag += 2) {
    const value = pearson(a, b, n - Math.abs(lag), Math.max(0, -lag), Math.max(0, lag));
    if (value > sampleCorrelation.value) sampleCorrelation = { value, lag: lag / 2 };
  }
  const la = measureLoudness(remotionFile);
  const lb = measureLoudness(nativeFile);
  if (!la || !lb) throw new Error(`no loudness measurement for ${la ? nativeFile : remotionFile}`);
  return {
    peakDb: [20 * Math.log10(peakA), 20 * Math.log10(peakB)],
    lufs: [la.integratedLufs, lb.integratedLufs],
    rmsDb: [db(sqA / n), db(sqB / n)],
    windows,
    envelopeCorrelation,
    sampleCorrelation,
  };
}

// Lists every measure of one comparison outside the parity bar.
export function failures(label: string, c: Comparison): string[] {
  const out: string[] = [];
  const level = (what: string, [remotion, native]: [number, number], bar = LEVEL_DB_MAX) => {
    if (!(Math.abs(native - remotion) <= bar)) out.push(`${label}: ${what} ${native.toFixed(2)} natively, ${remotion.toFixed(2)} on Remotion`);
  };
  level("sample peak dBFS", c.peakDb);
  level("integrated LUFS", c.lufs);
  level("RMS dBFS", c.rmsDb);
  for (const w of c.windows) level(`RMS dBFS of the ${w.steady ? "steady" : "ramp"} half second at ${w.atSec.toFixed(1)} s`, [w.remotionDb, w.nativeDb], w.steady ? LEVEL_DB_MAX : RAMP_WINDOW_DB_MAX);
  if (!(c.envelopeCorrelation >= ENVELOPE_CORRELATION_MIN)) out.push(`${label}: 10 ms envelope correlation ${c.envelopeCorrelation.toFixed(4)} is under ${ENVELOPE_CORRELATION_MIN}`);
  return out;
}

// The largest level gap among a comparison's steady or ramp half seconds.
export function worstGap(c: Comparison, steady: boolean): string {
  const gaps = c.windows.filter((w) => w.steady === steady).map((w) => Math.abs(w.nativeDb - w.remotionDb));
  return gaps.length ? Math.max(...gaps).toFixed(2) : "none";
}
