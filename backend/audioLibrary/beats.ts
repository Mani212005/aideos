/**
 * File Description: Finds the beat of a library music track on this machine (no model, no download): a spectral onset curve gives the tempo that explains the whole track, and the steepest rises of the sound itself give the exact moment of the beat. The result is kept beside the cached track, so it is worked out once per track and never per film.
 * Inputs and outputs: a cached music file (or mono samples) -> its steady beat (tempo and first beat), or null when the track has none.
 * Used by: backend/beatTiming/apply.ts.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { getAudioItemCachePath, verifyAudioItem } from "./library";
import type { AudioItem } from "./schema";

const execute = promisify(execFile);

/** Sample rate the track is analysed at. */
export const BEAT_SAMPLE_RATE = 22050;
/** Analysis window and step of the onset curve in samples (46 ms and 5 ms). */
const WINDOW = 1024;
const HOP = 110;
const HOP_SEC = HOP / BEAT_SAMPLE_RATE;
/** Top of the bass range: the bass drum, which marks the beat where hats and synths often play between beats. */
const BASS_HZ = 180;
/** Tempos looked for, in beats per minute. */
const TEMPO = { min: 70, max: 170 } as const;
/** How far a stretch may sit from the regular time of the track and still agree with it. */
const BEAT_TOLERANCE_SEC = 0.025;
/** How close to a whole number a measured tempo must be to be taken as that number. */
const WHOLE_TEMPO_BPM = 0.03;
/** Seconds of music judged at a time when asking whether the beat stays where the grid says. */
const STRETCH_SEC = 12;
/** Share of the stretches with a beat that must agree with the grid; below it the track has no steady beat. */
const MIN_AGREEMENT = 0.7;
/** How far regular hits must stand out, in standard deviations: over the whole track to call it a beat, and in one part of it to be worth judging. */
const MIN_TRACK_STRENGTH = 2;
const MIN_STRENGTH = 1;
/** Beats judged at a time when asking where in the track the beat can be heard. */
const HEARD_BEATS = 8;

/** The steady beat of a track: beat n falls at firstBeatSec + n * 60 / bpm (source time). */
export interface TrackBeat {
  bpm: number;
  firstBeatSec: number;
  /** How far the regular hits stand out from the rest of the track, in standard deviations. */
  strength: number;
  /** Share of the track (in 12 s stretches with clear hits) that keeps to the same time. */
  agreement: number;
  /** Where the beat can be heard, in source seconds. Quiet openings, breaks and endings keep the time without playing it. */
  heard: Array<[from: number, to: number]>;
}

const beatFileSchema = z.strictObject({
  schema: z.literal("aideos.track-beat/1"),
  item: z.string(),
  sha256: z.string(),
  beat: z.strictObject({ bpm: z.number().positive(), firstBeatSec: z.number().nonnegative(), strength: z.number(), agreement: z.number(), heard: z.array(z.tuple([z.number(), z.number()])) }).nullable(),
});

// Replaces a complex signal (length a power of two) with its Fourier transform, in place.
function transform(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    for (let k = 0; k < half; k++) {
      const angle = (-2 * Math.PI * k) / size;
      const c = Math.cos(angle), s = Math.sin(angle);
      for (let a = k; a < n; a += size) {
        const b = a + half;
        const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
    }
  }
}

// Expresses a curve relative to the second around each point, in standard deviations.
function standOut(raw: Float64Array): Float64Array {
  const count = raw.length;
  const around = Math.round(0.5 / HOP_SEC);
  const curve = new Float64Array(count);
  let sum = 0, from = 0, to = 0;
  for (let i = 0; i < count; i++) {
    while (to < Math.min(count, i + around)) sum += raw[to++];
    while (from < i - around) sum -= raw[from++];
    curve[i] = raw[i] - sum / (to - from);
  }
  const deviation = Math.sqrt(curve.reduce((total, value) => total + value * value, 0) / Math.max(1, count));
  return deviation > 0 ? curve.map((value) => value / deviation) : curve;
}

// Measures how much new sound starts every 5 ms, in the whole sound and in the bass alone.
function onsetCurves(samples: Float32Array): { whole: Float64Array; bass: Float64Array } {
  const count = Math.max(0, Math.floor((samples.length - WINDOW) / HOP) + 1);
  const whole = new Float64Array(count), bass = new Float64Array(count);
  const bassBins = Math.round((BASS_HZ * WINDOW) / BEAT_SAMPLE_RATE);
  const taper = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW));
  let previous = new Float64Array(WINDOW / 2);
  for (let i = 0; i < count; i++) {
    const re = new Float64Array(WINDOW), im = new Float64Array(WINDOW);
    for (let k = 0; k < WINDOW; k++) re[k] = samples[i * HOP + k] * taper[k];
    transform(re, im);
    const levels = new Float64Array(WINDOW / 2);
    for (let k = 0; k < WINDOW / 2; k++) {
      levels[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      if (i === 0 || levels[k] <= previous[k]) continue;
      whole[i] += levels[k] - previous[k];
      if (k > 0 && k <= bassBins) bass[i] += levels[k] - previous[k];
    }
    previous = levels;
  }
  return { whole: standOut(whole), bass: standOut(bass) };
}

// Scores a grid by the mean onset on its beats, allowing one step (5 ms) of slack.
function gridScore(curve: Float64Array, period: number, phase: number, from = 0, to = curve.length): number {
  let sum = 0, beats = 0;
  for (let at = phase + Math.ceil((from - phase) / period) * period; at < to - 1; at += period) {
    const i = Math.round(at);
    if (i < 1) continue;
    sum += Math.max(curve[i - 1], curve[i], curve[i + 1]);
    beats++;
  }
  return beats > 0 ? sum / beats : 0;
}

// Finds the best phase of a period over part of the curve.
function bestPhase(curve: Float64Array, period: number, from = 0, to = curve.length): { score: number; phase: number } {
  let best = { score: -Infinity, phase: 0 };
  for (let phase = 0; phase < period; phase++) {
    const score = gridScore(curve, period, phase, from, to);
    if (score > best.score) best = { score, phase };
  }
  return best;
}

// Finds the tempo and phase whose regular grid collects the most onsets over the whole track.
function bestGrid(curve: Float64Array): { period: number; phase: number; score: number } {
  const lagOf = (bpm: number) => 60 / bpm / HOP_SEC;
  // A coarse look at repetition names a few tempos; each is then tuned until it no longer drifts over the track.
  const lags: Array<{ lag: number; value: number }> = [];
  for (let lag = Math.floor(lagOf(TEMPO.max)); lag <= Math.ceil(lagOf(TEMPO.min)); lag++) {
    let value = 0;
    for (let i = 0; i + 4 * lag < curve.length; i++) value += curve[i] * (curve[i + lag] + curve[i + 2 * lag] / 2 + curve[i + 4 * lag] / 2);
    lags.push({ lag, value });
  }
  const peaks = lags.filter(({ value }, i) => value >= (lags[i - 1]?.value ?? -Infinity) && value >= (lags[i + 1]?.value ?? -Infinity))
    .sort((a, b) => b.value - a.value).slice(0, 6);
  let best = { period: 0, phase: 0, score: -Infinity };
  for (const { lag } of peaks) {
    let near = lag;
    // Each pass covers twice the length of the one before with a finer step, so the tempo is never tuned beyond what the span can tell.
    for (let span = Math.min(curve.length, 4000), reach = 0.75; ; span = Math.min(curve.length, span * 2), reach = 0) {
      const step = (lag / span) * 0.5;
      let tuned = { score: -Infinity, period: near };
      const middle = Math.floor((curve.length - span) / 2);
      // The first pass must reach the whole gap between two neighbouring lags; later ones only refine.
      const around = Math.max(12, Math.ceil(reach / step));
      for (let k = -around; k <= around; k++) {
        const period = near + k * step;
        const { score } = bestPhase(curve, period, middle, middle + span);
        if (score > tuned.score) tuned = { score, period };
      }
      near = tuned.period;
      if (span === curve.length) break;
    }
    const { score, phase } = bestPhase(curve, near);
    if (score > best.score) best = { period: near, phase, score };
  }
  return best;
}

// Finds the steepest rise of the sound within 60 ms of a moment, in the whole sound and its treble together.
function attackNear(samples: Float32Array, atSec: number): number | null {
  const reach = 0.06, box = Math.round(0.003 * BEAT_SAMPLE_RATE), step = Math.round(0.001 * BEAT_SAMPLE_RATE);
  const from = Math.round((atSec - reach) * BEAT_SAMPLE_RATE);
  const steps = Math.floor((2 * reach * BEAT_SAMPLE_RATE) / step);
  if (from < 1 || from + steps * step + box >= samples.length) return null;
  const whole: number[] = [], treble: number[] = [];
  for (let i = 0; i <= steps; i++) {
    let a = 0, b = 0;
    for (let k = 0; k < box; k++) {
      const at = from + i * step + k;
      a += Math.abs(samples[at]);
      b += Math.abs(samples[at] - samples[at - 1]);
    }
    whole.push(Math.log(a / box + 1e-4));
    treble.push(Math.log(b / box + 1e-4));
  }
  const reachSteps = 6;
  let best = 0, at = 0;
  for (let i = 0; i + reachSteps < whole.length; i++) {
    const rise = whole[i + reachSteps] - whole[i] + treble[i + reachSteps] - treble[i];
    if (rise > best) { best = rise; at = i; }
  }
  // Only a clear attack says where the beat is; a pad that swells does not.
  return best > 1 ? (from + (at + reachSteps / 2) * step + box / 2) / BEAT_SAMPLE_RATE : null;
}

// Lists the parts of a track whose beats stand out, in seconds, joining parts that touch.
function heardSpans(curves: { whole: Float64Array; bass: Float64Array }, periodSec: number, firstSec: number): Array<[number, number]> {
  const period = periodSec / HOP_SEC, count = curves.whole.length, length = Math.round(HEARD_BEATS * period);
  // The curve sees a sound half a window before it is heard.
  const phase = (((firstSec - WINDOW / BEAT_SAMPLE_RATE / 2) / HOP_SEC) % period + period) % period;
  const spans: Array<[number, number]> = [];
  for (let from = 0; from < count; from += Math.round(length / 2)) {
    const to = Math.min(count, from + length), start = Math.max(0, to - length);
    if (Math.max(gridScore(curves.whole, period, phase, start, to), gridScore(curves.bass, period, phase, start, to)) >= MIN_STRENGTH) {
      const span: [number, number] = [Number((start * HOP_SEC).toFixed(2)), Number((to * HOP_SEC + WINDOW / BEAT_SAMPLE_RATE).toFixed(2))];
      const last = spans[spans.length - 1];
      if (last && span[0] <= last[1]) last[1] = span[1];
      else spans.push(span);
    }
    if (to === count) break;
  }
  return spans;
}

// Returns the middle value of a list.
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Finds the steady beat of mono samples at BEAT_SAMPLE_RATE, or null when the sound has none. */
export function findBeat(samples: Float32Array): TrackBeat | null {
  const { whole, bass } = onsetCurves(samples);
  if (whole.length * HOP_SEC < STRETCH_SEC) return null;
  const { period } = bestGrid(whole.map((value, i) => value + bass[i]));
  if (!(period > 0)) return null;
  // Hats and synths often play louder between the beats than on them, so the bass says where the beat is whenever it says anything clear.
  const drum = bestPhase(bass, period), any = bestPhase(whole, period);
  const grid = drum.score >= MIN_STRENGTH ? drum : any;
  if (!(any.score >= MIN_TRACK_STRENGTH)) return null;

  // Every stretch must keep to the same time: its loudest hits fall on a beat or an even quarter of one. Otherwise the tempo wanders and no single grid is right.
  const stretch = Math.round(STRETCH_SEC / HOP_SEC), quarter = period / 4;
  let agreeing = 0, judged = 0;
  for (let from = 0; from + stretch <= whole.length; from += stretch) {
    const own = bestPhase(whole, period, from, from + stretch);
    if (own.score < MIN_STRENGTH) continue;
    judged++;
    const apart = Math.abs(own.phase - any.phase) % quarter;
    if (Math.min(apart, quarter - apart) * HOP_SEC <= BEAT_TOLERANCE_SEC) agreeing++;
  }
  const agreement = judged ? agreeing / judged : 0;
  if (agreement < MIN_AGREEMENT) return null;

  // Music made on a computer keeps a whole tempo, so a measurement this close to one is that tempo; the rest is measuring error that would add up over the track.
  const measured = 60 / (period * HOP_SEC), even = Math.round(measured);
  const bpm = Math.abs(measured - even) <= WHOLE_TEMPO_BPM ? even : measured;
  const periodSec = 60 / bpm;
  // The grid was fitted over the whole track, so it is truest in the middle. It also sees a sound as it enters its window; the attacks themselves say when it is heard.
  const middle = Math.round(whole.length / 2 / period);
  const guess = (grid.phase + middle * period) * HOP_SEC + WINDOW / BEAT_SAMPLE_RATE / 2;
  const offsets: number[] = [];
  for (let at = guess - Math.floor(guess / periodSec) * periodSec; at < samples.length / BEAT_SAMPLE_RATE; at += periodSec) {
    const attack = attackNear(samples, at);
    if (attack !== null) offsets.push(attack - at);
  }
  if (offsets.length < 8) return null;
  const first = (((guess + median(offsets)) % periodSec) + periodSec) % periodSec;
  const heard = heardSpans({ whole, bass }, periodSec, first);
  if (heard.length === 0) return null;
  return {
    bpm: Number(bpm.toFixed(3)),
    firstBeatSec: Number(first.toFixed(4)),
    strength: Number(any.score.toFixed(2)),
    agreement: Number(agreement.toFixed(2)),
    heard,
  };
}

// Decodes a music file to mono samples at the analysis rate.
async function decode(file: string): Promise<Float32Array> {
  const { stdout } = await execute("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(BEAT_SAMPLE_RATE), "-f", "f32le", "-"],
    { encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
  const samples = new Float32Array(Math.floor(stdout.length / 4));
  for (let i = 0; i < samples.length; i++) samples[i] = stdout.readFloatLE(i * 4);
  return samples;
}

/** Returns where the beat of a cached track is kept: beside the track itself. */
export function beatFilePath(item: Pick<AudioItem, "id" | "url" | "archivePath">, cacheDir?: string): string {
  return path.join(path.dirname(getAudioItemCachePath(item, cacheDir)), `${item.id}.beat.json`);
}

/** Returns the steady beat of a cached track (null when it has none), finding it once and keeping it beside the track. */
export async function trackBeat(item: AudioItem, options: { cacheDir?: string; force?: boolean } = {}): Promise<TrackBeat | null> {
  if (item.kind !== "music") throw new Error(`${item.id} is a sound effect, not music`);
  const file = beatFilePath(item, options.cacheDir);
  if (!options.force && fs.existsSync(file)) {
    // A record of other bytes, or one a newer version wrote, is simply worked out again.
    try {
      const kept = beatFileSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
      if (kept.success && kept.data.sha256 === item.sha256) return kept.data.beat;
    } catch { /* unreadable: work it out again */ }
  }
  const cached = verifyAudioItem(item, options.cacheDir);
  if (cached.status !== "valid") throw new Error(`${item.id} is not in the audio cache; run "aideos audio fetch --item ${item.id}"`);
  const beat = findBeat(await decode(getAudioItemCachePath(item, options.cacheDir)));
  const staged = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(staged, `${JSON.stringify({ schema: "aideos.track-beat/1", item: item.id, sha256: item.sha256, beat }, null, 2)}\n`);
  fs.renameSync(staged, file);
  return beat;
}
