/**
 * File Description: The audio parity measures of the native renderer journeys (slice 4 and slice 1b of the Remotion removal): the delivered mp4 of a format, rendered with `aideos-render video`, is compared with the committed reference measures of its track, frozen from the last Remotion render of the same composition (`goldens/<case>/<file>.audio.json`): sample peak, integrated loudness and RMS (within 0.5 dB), the RMS of every audible half second (a steady one within 0.5 dB, one holding a ramp within 1.5 dB, because Remotion held each frame's volume for a whole decoder packet and rounded it to steps of 1/97) and the correlation of the two 10 ms level envelopes. With AIDEOS_NATIVE_GOLDEN_UPDATE=1 the reference is remade from the native track, after an intended change has been reviewed.
 * Inputs and outputs: a reference name, a film, a format, a staging directory and the rendered mp4 -> the comparison and the list of measures outside the bar; reference JSON files under backend/journeys/goldens/.
 * Used by: backend/journeys/legacy_audio_native.journey.ts, backend/journeys/imported_footage.journey.ts, backend/journeys/footage_stages.journey.ts.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { goldenFile, nativeGoldenUpdate } from "./nativeGoldens";
import { emitFilmIr, nativeRendererBinary, stageRenderPackage } from "../nativeRenderer";
import { measureLoudness } from "../review/media";
import type { NativeFormat } from "../renderIr/emit";
import type { Film } from "../../src/dl/schema";
import type { JourneyContext } from "./harness";

/** The parity bar of slice 4: peak, loudness and RMS within 0.5 dB of the reference. */
const LEVEL_DB_MAX = 0.5;
/** A half second holding a ramp: Remotion's packet-held, 1/97-stepped volume moved a fade by up to a packet. */
const RAMP_WINDOW_DB_MAX = 1.5;
/** A half second whose reference level is within this of both neighbours is steady (no fade or duck in it). */
const STEADY_DB = 0.25;
/** Waveform agreement: the Pearson correlation of the two tracks' 10 ms RMS envelopes. */
const ENVELOPE_CORRELATION_MIN = 0.98;
/** Half-second windows quieter than this in the reference track are not compared (silence). */
const WINDOW_FLOOR_DB = -60;
/** The sample rate both tracks are compared at. */
const RATE = 48_000;

/** Writes a mono 16-bit PCM sine tone WAV at 48 kHz (lavfi default amplitude 1/8). */
export function sineTone(file: string, frequency: number, seconds = 20): void {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=${RATE}:duration=${seconds}`, "-c:a", "pcm_s16le", file]);
}
/** Interleaved stereo samples in one 10 ms envelope block. */
const ENVELOPE_BLOCK = RATE / 50;

/** The committed measures of a reference track: everything the comparison reads from it. */
interface AudioReference {
  /** Which renderer's track the measures were taken from: the last Remotion render, or a reviewed native re-baseline. */
  source: "remotion" | "native";
  /** Interleaved stereo 48 kHz samples in the track. */
  samples: number;
  peakDb: number;
  lufs: number;
  rmsDb: number;
  /** The RMS level in dBFS of every consecutive half second. */
  halfSecondDb: number[];
  /** The RMS amplitude of every consecutive 10 ms block. */
  envelope: number[];
}

// Renders the delivered mp4 with the native renderer from the film's emitted Render IR.
function renderNative(film: Film, format: NativeFormat, dir: string, out: string): void {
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
function pearson(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const n = Math.min(x.length, y.length);
  let sx = 0, sy = 0, sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i];
    const b = y[i];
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

/** Measures a track over its first `limit` samples (all of it by default): what a reference records and what is compared with one. */
export function measureTrack(file: string, source: AudioReference["source"], limit = Number.POSITIVE_INFINITY): AudioReference {
  const x = samples(file);
  const n = Math.min(x.length, limit);
  let peak = 0, sq = 0;
  for (let i = 0; i < n; i++) {
    peak = Math.max(peak, Math.abs(x[i]));
    sq += x[i] * x[i];
  }
  const loudness = measureLoudness(file);
  if (!loudness) throw new Error(`no loudness measurement for ${file}`);
  return {
    source,
    samples: n,
    peakDb: 20 * Math.log10(peak),
    lufs: loudness.integratedLufs,
    rmsDb: db(sq / n),
    halfSecondDb: blockPower(x, n, RATE).map(db), // RATE interleaved stereo samples are half a second
    envelope: blockPower(x, n, ENVELOPE_BLOCK).map(Math.sqrt),
  };
}

/**
 * The committed reference of `name` (`<case>/<file>`). In update mode the native track is measured and written as the new
 * reference instead; a missing reference is an error naming how to make it.
 */
function audioReference(name: string, nativeFile: string): AudioReference {
  const file = goldenFile(name, ".audio.json");
  if (nativeGoldenUpdate()) {
    const reference = measureTrack(nativeFile, "native");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(reference)}\n`);
    return reference;
  }
  if (!fs.existsSync(file)) throw new Error(`no committed audio reference ${path.relative(process.cwd(), file)} (make it with AIDEOS_NATIVE_GOLDEN_UPDATE=1 after the change is reviewed)`);
  return JSON.parse(fs.readFileSync(file, "utf8")) as AudioReference;
}

/** One half second of both tracks. */
interface Window {
  atSec: number;
  referenceDb: number;
  nativeDb: number;
  steady: boolean;
}

/** What the journey compares between the reference and the native track: `[reference, native]` pairs, the windows and the envelope correlation. */
interface Comparison {
  peakDb: [number, number];
  lufs: [number, number];
  rmsDb: [number, number];
  windows: Window[];
  envelopeCorrelation: number;
}

// Compares the native track with a reference over their common length: sample peak, integrated loudness, RMS, every audible half second and the 10 ms envelope correlation.
function compare(reference: AudioReference, nativeFile: string): Comparison {
  const native = measureTrack(nativeFile, "native", reference.samples);
  const halves = Math.min(reference.halfSecondDb.length, native.halfSecondDb.length);
  const halfA = reference.halfSecondDb.slice(0, halves);
  const windows = halfA.flatMap((referenceDb, i) => referenceDb < WINDOW_FLOOR_DB ? [] : [{
    atSec: i / 2, referenceDb, nativeDb: native.halfSecondDb[i],
    steady: i > 0 && i < halfA.length - 1 && Math.abs(referenceDb - halfA[i - 1]) < STEADY_DB && Math.abs(referenceDb - halfA[i + 1]) < STEADY_DB,
  }]);
  return {
    peakDb: [reference.peakDb, native.peakDb],
    lufs: [reference.lufs, native.lufs],
    rmsDb: [reference.rmsDb, native.rmsDb],
    windows,
    envelopeCorrelation: pearson(reference.envelope, native.envelope),
  };
}

// Lists every measure of one comparison outside the parity bar.
function failures(label: string, c: Comparison): string[] {
  const out: string[] = [];
  const level = (what: string, [reference, native]: [number, number], bar = LEVEL_DB_MAX) => {
    if (!(Math.abs(native - reference) <= bar)) out.push(`${label}: ${what} ${native.toFixed(2)} natively, ${reference.toFixed(2)} in the reference`);
  };
  level("sample peak dBFS", c.peakDb);
  level("integrated LUFS", c.lufs);
  level("RMS dBFS", c.rmsDb);
  for (const w of c.windows) level(`RMS dBFS of the ${w.steady ? "steady" : "ramp"} half second at ${w.atSec.toFixed(1)} s`, [w.referenceDb, w.nativeDb], w.steady ? LEVEL_DB_MAX : RAMP_WINDOW_DB_MAX);
  if (!(c.envelopeCorrelation >= ENVELOPE_CORRELATION_MIN)) out.push(`${label}: 10 ms envelope correlation ${c.envelopeCorrelation.toFixed(4)} is under ${ENVELOPE_CORRELATION_MIN}`);
  return out;
}

// The largest level gap among a comparison's steady or ramp half seconds.
function worstGap(c: Comparison, steady: boolean): string {
  const gaps = c.windows.filter((w) => w.steady === steady).map((w) => Math.abs(w.nativeDb - w.referenceDb));
  return gaps.length ? Math.max(...gaps).toFixed(2) : "none";
}

/** Renders one format natively, compares its audio track with its committed reference, logs the summary and returns any parity failures. */
export function nativeAudioProblems(ctx: JourneyContext, film: Film, format: NativeFormat, label: string, reference: string, dirPrefix: string): string[] {
  const nativeMp4 = path.join(ctx.workDir, `${dirPrefix}native.mp4`);
  renderNative(film, format, path.join(ctx.workDir, `${dirPrefix}package`), nativeMp4);
  ctx.keep(nativeMp4);
  const c = compare(audioReference(reference, nativeMp4), nativeMp4);
  console.log(`# ${label}: peak ${c.peakDb.map((v) => v.toFixed(2)).join(" / ")} dBFS, LUFS ${c.lufs.map((v) => v.toFixed(2)).join(" / ")}, RMS ${c.rmsDb.map((v) => v.toFixed(2)).join(" / ")} dBFS (reference / native); worst steady half second ${worstGap(c, true)} dB, worst ramp half second ${worstGap(c, false)} dB; envelope correlation ${c.envelopeCorrelation.toFixed(5)}`);
  return failures(label, c);
}
