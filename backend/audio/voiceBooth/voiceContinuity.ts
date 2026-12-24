/**
 * File Description: Pure sample-domain voice continuity tools: find breaths and lower them (never boost), fill digital silence with room tone taken from the same take, and measure noise floor, breath level and cut discontinuity.
 * Inputs and outputs: Interleaved float PCM, sample rate, channel count and optional word timings -> breath spans, a processed copy of the samples, and plain measurement records. No I/O.
 * Used by: backend/audio/voiceBooth/autoTrim.ts, backend/preview/voiceBoothRoutes.ts and backend/audio/voiceBooth/voiceContinuity.test.ts.
 */

import type { Span } from "./trimPlan";

/** Analysis frame length in seconds: 10 ms resolves breaths, onsets and digital gaps. */
const FRAME_SEC = 0.01;
/** Below this absolute sample value every channel counts as digital silence (about -90 dBFS, under one 16-bit step and dither). */
export const DIGITAL_SILENCE = 3.2e-5;
/** Shortest run of digital silence that is treated as a gap to fill or count (5 ms). */
const MIN_DIGITAL_SEC = 0.005;
/** Level reported for a frame with no signal at all. */
const SILENT_DB = -120;

/** One 10 ms analysis frame of the mono mix. */
interface Frame {
  db: number;
  /** Share of the frame's energy below 2.5 kHz: voiced speech is nearly all low, sibilants nearly all high, breaths in between. */
  lowShare: number;
  digital: boolean;
}

/** Breath finder thresholds, kept together so the detector and its tests agree. */
export const BREATH_RULES = {
  /** A breath is at least this far below the speech level (dB). */
  belowSpeechDb: 14,
  /** And at least this far above the room floor (dB). */
  aboveFloorDb: 6,
  /** Shortest breath that ends in a pause; word-final and word-initial "s" sounds are shorter or touch speech. */
  minSec: 0.15,
  /** Shortest breath that runs straight into speech, with more low-band energy required so a leading "s" never counts. */
  minSecIntoSpeech: 0.2,
  maxSec: 1.0,
  /** Breaths are broadband air noise: part of their energy is below 2.5 kHz (unlike "s" and "sh"), but not nearly all of it (unlike voiced sounds). */
  minLowShare: 0.2,
  maxLowShare: 0.85,
  minLowShareIntoSpeech: 0.3,
  /** A breath starts from a pause: a quiet frame within this distance before it (seconds). Sounds that follow speech are word endings. */
  pauseReachSec: 0.08,
} as const;

/** How far a breath is lowered (dB) at most; it never goes below the room floor and is never raised. */
export const BREATH_REDUCTION_DB = 12;
/** Raised-cosine gain ramp at each breath edge (seconds). */
const BREATH_RAMP_SEC = 0.015;
/** Fade used where room tone meets the signal around a filled gap, and at room-tone loop seams (seconds). */
const TONE_FADE_SEC = 0.008;

/** Word timing used to keep breath taming out of spoken words. */
export interface TimedWord {
  start: number;
  end: number;
}

/** Levels that describe a take: speech level, room floor and where the frames are. */
export interface VoiceLevels {
  speechDb: number;
  floorDb: number;
}

/** A detected breath with its measured level. */
export interface BreathSpan extends Span {
  levelDb: number;
}

/** What the continuity pass did to a take. */
export interface ContinuityReport {
  breathsFound: number;
  breathsLowered: number;
  /** Largest reduction applied to any breath, in dB (0 when none was lowered). */
  maxBreathReductionDb: number;
  digitalGapsFilled: number;
  roomToneFilledSec: number;
  /** Seconds of room tone found in the take to fill gaps with (0: none, so gaps stay as they were), or null when there was no gap to fill. */
  roomToneAvailableSec: number | null;
}

/** Measured cleanliness of one file, used for before/after tables and tests. */
export interface CleanlinessMetrics {
  durationSec: number;
  /** Speech level: 90th percentile of 10 ms frame RMS (dBFS). */
  speechDb: number;
  /** Room noise floor by minimum statistics: energy mean of the quietest half second (ten 50 ms windows, or 5% of them when fewer) of signal-carrying audio (dBFS); it does not move when pauses are shortened. */
  noiseFloorDb: number;
  /** Room noise floor relative to the speech level (dB, more negative is cleaner). */
  noiseBelowSpeechDb: number;
  /** Average breath level relative to the speech level (dB, more negative is quieter), or null when no breath spans were measured. */
  breathBelowSpeechDb: number | null;
  breathsMeasured: number;
  /** Seconds of exact digital silence (5 ms runs or longer) between the first and last sound; a file may start or end from silence. */
  digitalSilenceSec: number;
  /** Times the room noise switches off and back on in the middle of the file (two per interior digital-silence gap). */
  noiseSwitches: number;
  /** Worst waveform jump against its local slope, in dB; hard splices of voiced audio score high, crossfaded joins stay near natural audio. */
  worstJumpDb: number;
  /** Sample jumps at least 20 dB above their local slope: audible clicks from hard cuts. */
  hardCuts: number;
}

// Mixes interleaved channels to mono so every decision is made once for all channels.
function monoMix(samples: Float32Array, channels: number): Float32Array {
  if (channels === 1) return samples;
  const frames = Math.floor(samples.length / channels);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += samples[i * channels + c];
    mono[i] = sum / channels;
  }
  return mono;
}

// Validates the PCM arguments every public function takes.
function assertPcm(samples: Float32Array, rate: number, channels: number): void {
  if (!(samples instanceof Float32Array)) throw new Error("Samples must be a Float32Array");
  if (!Number.isInteger(rate) || rate < 8000) throw new Error("Sample rate must be an integer of at least 8000 Hz");
  if (!Number.isInteger(channels) || channels < 1 || samples.length % channels !== 0) {
    throw new Error("Channel count must divide the interleaved sample count");
  }
}

// Low-passes the mono mix at 2.5 kHz with two cascaded Butterworth biquads (24 dB per octave), so each frame's low-band share can be measured.
function lowBand(mono: Float32Array, rate: number): Float32Array {
  const w = (2 * Math.PI * 2500) / rate;
  const alpha = Math.sin(w) / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = (1 - Math.cos(w)) / 2 / a0;
  const b1 = (1 - Math.cos(w)) / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  let out = mono;
  for (let pass = 0; pass < 2; pass++) {
    const input = out;
    out = new Float32Array(input.length);
    let [x1, x2, y1, y2] = [0, 0, 0, 0];
    for (let i = 0; i < input.length; i++) {
      const x = input[i];
      const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      [x2, x1, y2, y1] = [x1, x, y1, y];
      out[i] = y;
    }
  }
  return out;
}

// Cuts the mono mix into 10 ms frames with level, low-band energy share and a digital-silence flag.
function analyzeFrames(mono: Float32Array, rate: number): Frame[] {
  const size = Math.max(1, Math.round(rate * FRAME_SEC));
  const low = lowBand(mono, rate);
  const frames: Frame[] = [];
  for (let start = 0; start < mono.length; start += size) {
    const end = Math.min(mono.length, start + size);
    let energy = 0;
    let lowEnergy = 0;
    let peak = 0;
    for (let i = start; i < end; i++) {
      const x = mono[i];
      energy += x * x;
      lowEnergy += low[i] * low[i];
      peak = Math.max(peak, Math.abs(x));
    }
    const n = end - start;
    const rms = Math.sqrt(energy / n);
    const db = rms > 0 ? 20 * Math.log10(rms) : SILENT_DB;
    const lowShare = energy > 0 ? Math.min(1, lowEnergy / energy) : 0;
    frames.push({ db: Math.max(SILENT_DB, db), lowShare, digital: peak < DIGITAL_SILENCE });
  }
  return frames;
}

// Returns the value at a fraction of the sorted list.
function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * fraction)))];
}

// Speech level (90th percentile) and room floor from the frames that carry any signal. The floor is the most common level among frames at least 20 dB under the speech: room tone is a steady cluster, so the floor stays put when pauses are shortened. With no frame that quiet, the 10th percentile stands in.
function levelsOf(frames: Frame[]): VoiceLevels | undefined {
  const live = frames.filter((frame) => !frame.digital).map((frame) => frame.db).sort((a, b) => a - b);
  if (live.length < 10) return undefined;
  const speechDb = percentile(live, 0.9);
  const quiet = live.filter((db) => db <= speechDb - 20);
  if (quiet.length < 3) return { speechDb, floorDb: percentile(live, 0.1) };
  const counts = new Map<number, number>();
  for (const db of quiet) counts.set(Math.floor(db), (counts.get(Math.floor(db)) ?? 0) + 1);
  let floorDb = percentile(live, 0.1);
  let best = 0;
  for (const bin of counts.keys()) {
    // Score each 1 dB bin with its neighbours so a ragged histogram still finds the room's level.
    const score = (counts.get(bin - 1) ?? 0) + 2 * (counts.get(bin) ?? 0) + (counts.get(bin + 1) ?? 0);
    if (score > best || (score === best && bin + 0.5 < floorDb)) {
      best = score;
      floorDb = bin + 0.5;
    }
  }
  return { speechDb, floorDb };
}

// Measures the speech level and room floor of a take.
export function voiceLevels(samples: Float32Array, rate: number, channels = 1): VoiceLevels | undefined {
  assertPcm(samples, rate, channels);
  return levelsOf(analyzeFrames(monoMix(samples, channels), rate));
}

// True when a span overlaps spoken words for more than a third of its length.
function insideWords(span: Span, words: TimedWord[]): boolean {
  let overlap = 0;
  for (const word of words) {
    if (word.end <= span.start || word.start >= span.end) continue;
    overlap += Math.min(word.end, span.end) - Math.max(word.start, span.start);
  }
  return overlap > (span.end - span.start) / 3;
}

// Finds breaths: quiet broadband air noise that starts from a pause, well under the speech and above the room, below sibilant frequencies, and outside spoken words when timings exist.
export function detectBreaths(samples: Float32Array, rate: number, channels = 1, words: TimedWord[] = []): BreathSpan[] {
  assertPcm(samples, rate, channels);
  const frames = analyzeFrames(monoMix(samples, channels), rate);
  const levels = levelsOf(frames);
  if (!levels || levels.speechDb - levels.floorDb < BREATH_RULES.belowSpeechDb + BREATH_RULES.aboveFloorDb) return [];
  const top = levels.speechDb - BREATH_RULES.belowSpeechDb;
  const bottom = levels.floorDb + BREATH_RULES.aboveFloorDb;
  const candidate = frames.map((frame) => !frame.digital && frame.db >= bottom && frame.db <= top
    && frame.lowShare >= BREATH_RULES.minLowShare && frame.lowShare <= BREATH_RULES.maxLowShare);
  const quiet = frames.map((frame) => frame.digital || frame.db < bottom);
  const reach = Math.round(BREATH_RULES.pauseReachSec / FRAME_SEC);
  const spans: BreathSpan[] = [];
  let index = 0;
  while (index < frames.length) {
    if (!candidate[index]) {
      index++;
      continue;
    }
    // Join candidate frames, bridging a single odd frame inside one breath.
    let end = index + 1;
    while (end < frames.length && (candidate[end] || (end + 1 < frames.length && candidate[end + 1]))) end++;
    const sec = (end - index) * FRAME_SEC;
    const body = frames.slice(index, end);
    const startsFromPause = index === 0 || quiet.slice(Math.max(0, index - reach), index).some(Boolean);
    const endsInPause = end === frames.length || quiet.slice(end, Math.min(frames.length, end + reach)).some(Boolean);
    const meanLowShare = body.reduce((sum, frame) => sum + frame.lowShare, 0) / body.length;
    const shaped = endsInPause
      ? sec >= BREATH_RULES.minSec
      : sec >= BREATH_RULES.minSecIntoSpeech && meanLowShare >= BREATH_RULES.minLowShareIntoSpeech;
    if (startsFromPause && shaped && sec <= BREATH_RULES.maxSec) {
      const energy = body.reduce((sum, frame) => sum + 10 ** (frame.db / 10), 0) / body.length;
      const span = { start: index * FRAME_SEC, end: Math.min(end * FRAME_SEC, frames.length * FRAME_SEC), levelDb: 10 * Math.log10(energy) };
      if (!insideWords(span, words)) spans.push(span);
    }
    index = end;
  }
  return spans;
}

// Lowers each breath with smooth raised-cosine ramps inside the breath; the gain never exceeds 1 and never pushes a breath under the room floor.
export function tameBreaths(
  samples: Float32Array,
  rate: number,
  channels: number,
  breaths: BreathSpan[],
  floorDb: number,
  reductionDb = BREATH_REDUCTION_DB,
): { samples: Float32Array; lowered: number; maxReductionDb: number } {
  assertPcm(samples, rate, channels);
  if (!(reductionDb >= 0)) throw new Error("Breath reduction must be zero or more dB");
  const out = new Float32Array(samples);
  const frames = samples.length / channels;
  let lowered = 0;
  let maxReductionDb = 0;
  for (const breath of breaths) {
    const cut = Math.min(reductionDb, Math.max(0, breath.levelDb - (floorDb + 2)));
    if (cut < 1) continue;
    const gain = 10 ** (-cut / 20);
    const start = Math.max(0, Math.round(breath.start * rate));
    const end = Math.min(frames, Math.round(breath.end * rate));
    const ramp = Math.min(Math.round(BREATH_RAMP_SEC * rate), Math.floor((end - start) / 2));
    for (let i = start; i < end; i++) {
      const edge = Math.min(i - start, end - 1 - i);
      const blend = edge >= ramp ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * edge) / ramp);
      const g = 1 - blend * (1 - gain);
      for (let c = 0; c < channels; c++) out[i * channels + c] *= g;
    }
    lowered++;
    maxReductionDb = Math.max(maxReductionDb, cut);
  }
  return { samples: out, lowered, maxReductionDb };
}

// Finds runs of digital silence (every channel under the threshold) of at least 5 ms, in sample frames.
export function digitalSilenceRuns(samples: Float32Array, rate: number, channels = 1): Array<{ start: number; end: number }> {
  assertPcm(samples, rate, channels);
  const frames = samples.length / channels;
  const minRun = Math.round(MIN_DIGITAL_SEC * rate);
  const runs: Array<{ start: number; end: number }> = [];
  let runStart = -1;
  for (let i = 0; i <= frames; i++) {
    let silent = i < frames;
    for (let c = 0; silent && c < channels; c++) silent = Math.abs(samples[i * channels + c]) < DIGITAL_SILENCE;
    if (silent && runStart < 0) runStart = i;
    if (!silent && runStart >= 0) {
      if (i - runStart >= minRun) runs.push({ start: runStart, end: i });
      runStart = -1;
    }
  }
  return runs;
}

// Collects up to three seconds of the take's own room tone from its quietest signal-carrying stretches, joined with short crossfades.
function collectRoomTone(samples: Float32Array, rate: number, channels: number, frames: Frame[], levels: VoiceLevels): Float32Array {
  const size = Math.round(rate * FRAME_SEC);
  // Room tone is the quietest signal and sits well under speech; a take with nothing that quiet has no room tone.
  const ceiling = Math.min(levels.floorDb + 4, levels.speechDb - 20);
  const regions: Array<{ start: number; end: number }> = [];
  let open = -1;
  for (let f = 0; f <= frames.length; f++) {
    const quiet = f < frames.length && !frames[f].digital && frames[f].db <= ceiling;
    if (quiet && open < 0) open = f;
    if (!quiet && open >= 0) {
      // Drop one frame at each edge so speech tails and onsets never become room tone.
      if (f - open >= 5) regions.push({ start: open + 1, end: f - 1 });
      open = -1;
    }
  }
  regions.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  const fade = Math.round(TONE_FADE_SEC * rate);
  const limit = 3 * rate;
  const parts: Float32Array[] = [];
  let total = 0;
  for (const region of regions) {
    if (total >= limit) break;
    const from = region.start * size * channels;
    const to = Math.min(samples.length, region.end * size * channels);
    if (to - from < 2 * fade * channels) continue;
    parts.push(samples.subarray(from, to));
    total += (to - from) / channels;
  }
  if (!parts.length) return new Float32Array(0);
  let tone: Float32Array = Float32Array.from(parts[0]);
  for (const part of parts.slice(1)) tone = crossfadeJoin(tone, part, channels, fade);
  return tone;
}

// Joins two interleaved buffers with an equal-power crossfade, which keeps uncorrelated room noise at a steady level.
function crossfadeJoin(a: Float32Array, b: Float32Array, channels: number, fade: number): Float32Array {
  const overlap = Math.min(fade, a.length / channels, b.length / channels);
  const out = new Float32Array(a.length + b.length - overlap * channels);
  out.set(a.subarray(0, a.length - overlap * channels), 0);
  const base = a.length - overlap * channels;
  for (let i = 0; i < overlap; i++) {
    const t = (i + 0.5) / overlap;
    const fadeOut = Math.cos((Math.PI / 2) * t);
    const fadeIn = Math.sin((Math.PI / 2) * t);
    for (let c = 0; c < channels; c++) {
      out[base + i * channels + c] = a[base + i * channels + c] * fadeOut + b[i * channels + c] * fadeIn;
    }
  }
  out.set(b.subarray(overlap * channels), base + overlap * channels);
  return out;
}

// Turns room tone into a loop whose end crossfades (equal power) into its own start, so playing it round and round never jumps.
function seamlessLoop(tone: Float32Array, channels: number, fade: number): Float32Array {
  const frames = tone.length / channels;
  const length = frames - fade;
  const loop = new Float32Array(length * channels);
  for (let i = 0; i < length; i++) {
    const tail = i - (length - fade);
    for (let c = 0; c < channels; c++) {
      const own = tone[(fade + i) * channels + c];
      if (tail < 0) {
        loop[i * channels + c] = own;
        continue;
      }
      const t = (tail + 0.5) / fade;
      loop[i * channels + c] = own * Math.cos((Math.PI / 2) * t) + tone[tail * channels + c] * Math.sin((Math.PI / 2) * t);
    }
  }
  return loop;
}

// Fills every digital-silence gap with the take's own room tone, faded in and out, so room noise never switches off between phrases. The duration never changes.
export function fillDigitalSilence(
  samples: Float32Array,
  rate: number,
  channels = 1,
): { samples: Float32Array; gapsFilled: number; filledSec: number; toneSec: number | null } {
  assertPcm(samples, rate, channels);
  const runs = digitalSilenceRuns(samples, rate, channels);
  if (!runs.length) return { samples, gapsFilled: 0, filledSec: 0, toneSec: null };
  const frames = analyzeFrames(monoMix(samples, channels), rate);
  const levels = levelsOf(frames);
  if (!levels) return { samples, gapsFilled: 0, filledSec: 0, toneSec: 0 };
  const tone = collectRoomTone(samples, rate, channels, frames, levels);
  const toneFrames = tone.length / channels;
  const fade = Math.round(TONE_FADE_SEC * rate);
  if (toneFrames < 4 * fade) return { samples, gapsFilled: 0, filledSec: 0, toneSec: toneFrames / rate };
  const loop = seamlessLoop(tone, channels, fade);
  const loopFrames = loop.length / channels;
  const out = new Float32Array(samples);
  let filled = 0;
  for (const [n, run] of runs.entries()) {
    const length = run.end - run.start;
    // Start each gap at a different place in the tone so neighbouring gaps never repeat the same texture.
    let offset = (n * 7919 * fade) % loopFrames;
    const edge = Math.min(fade, Math.floor(length / 2));
    for (let i = 0; i < length; i++) {
      const pos = Math.min(i, length - 1 - i);
      const g = pos >= edge ? 1 : Math.sin((Math.PI / 2) * ((pos + 0.5) / edge));
      for (let c = 0; c < channels; c++) {
        out[(run.start + i) * channels + c] += g * loop[offset * channels + c];
      }
      offset = (offset + 1) % loopFrames;
    }
    filled += length;
  }
  return { samples: out, gapsFilled: runs.length, filledSec: filled / rate, toneSec: toneFrames / rate };
}

// Runs the continuity pass: fill digital gaps with room tone, then lower breaths. Duration and every spoken sample outside breaths stay the same.
export function improveContinuity(
  samples: Float32Array,
  rate: number,
  channels = 1,
  words: TimedWord[] = [],
): { samples: Float32Array; report: ContinuityReport; breaths: BreathSpan[] } {
  assertPcm(samples, rate, channels);
  const filled = fillDigitalSilence(samples, rate, channels);
  const levels = voiceLevels(filled.samples, rate, channels);
  const breaths = detectBreaths(filled.samples, rate, channels, words);
  const tamed = levels
    ? tameBreaths(filled.samples, rate, channels, breaths, levels.floorDb)
    : { samples: filled.samples, lowered: 0, maxReductionDb: 0 };
  return {
    samples: tamed.samples,
    breaths,
    report: {
      breathsFound: breaths.length,
      breathsLowered: tamed.lowered,
      maxBreathReductionDb: Number(tamed.maxReductionDb.toFixed(1)),
      digitalGapsFilled: filled.gapsFilled,
      roomToneFilledSec: Number(filled.filledSec.toFixed(3)),
      roomToneAvailableSec: filled.toneSec === null ? null : Number(filled.toneSec.toFixed(3)),
    },
  };
}

// Minimum-statistics room floor: energy mean of the quietest 50 ms windows (ten, or 5% when there are fewer than 200, at least three) that carry signal throughout.
function quietestFloorDb(frames: Frame[]): number | undefined {
  const windows: number[] = [];
  for (let i = 0; i + 5 <= frames.length; i += 5) {
    const group = frames.slice(i, i + 5);
    if (group.some((frame) => frame.digital)) continue;
    windows.push(group.reduce((sum, frame) => sum + 10 ** (frame.db / 10), 0) / 5);
  }
  if (windows.length < 3) return undefined;
  windows.sort((a, b) => a - b);
  const count = Math.max(3, Math.min(10, Math.round(windows.length * 0.05)));
  const quietest = windows.slice(0, count);
  return 10 * Math.log10(quietest.reduce((sum, energy) => sum + energy, 0) / count);
}

// Counts waveform jumps that stand far above their local slope: the signature of a splice made without a crossfade.
function jumpScan(mono: Float32Array, rate: number): { worstJumpDb: number; hardCuts: number } {
  const half = Math.max(8, Math.round(rate * 0.002));
  const n = mono.length;
  if (n < 4 * half) return { worstJumpDb: 0, hardCuts: 0 };
  const diff = new Float32Array(n);
  for (let i = 1; i < n; i++) diff[i] = mono[i] - mono[i - 1];
  // Prefix sums of squared slope give the local slope RMS in constant time per sample.
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + diff[i] * diff[i];
  let worst = 0;
  let hardCuts = 0;
  let lastCut = -rate;
  for (let i = half + 1; i < n - half - 1; i++) {
    const jump = Math.abs(diff[i]);
    if (jump < 1e-4) continue;
    // Local slope RMS around the sample, leaving out the sample itself and its neighbours.
    const around = prefix[i + half] - prefix[i - half] - (prefix[i + 2] - prefix[i - 1]);
    const local = Math.sqrt(Math.max(0, around) / (2 * half - 3));
    const ratio = jump / Math.max(local, 1e-5);
    if (ratio > worst) worst = ratio;
    if (ratio >= 10 && i - lastCut > half) {
      hardCuts++;
      lastCut = i;
    }
  }
  return { worstJumpDb: Number((20 * Math.log10(Math.max(1, worst))).toFixed(1)), hardCuts };
}

// Measures noise floor, breath level (at the given breath spans) and cut discontinuity of one file's samples.
export function measureCleanliness(
  samples: Float32Array,
  rate: number,
  channels = 1,
  breathSpans: Span[] = [],
): CleanlinessMetrics {
  assertPcm(samples, rate, channels);
  const mono = monoMix(samples, channels);
  const frames = analyzeFrames(mono, rate);
  const levels = levelsOf(frames) ?? { speechDb: SILENT_DB, floorDb: SILENT_DB };
  const floorDb = quietestFloorDb(frames) ?? levels.floorDb;
  const size = Math.round(rate * FRAME_SEC);
  const breathDbs: number[] = [];
  for (const span of breathSpans) {
    const from = Math.max(0, Math.floor((span.start * rate) / size));
    const to = Math.min(frames.length, Math.ceil((span.end * rate) / size));
    if (to <= from) continue;
    const energy = frames.slice(from, to).reduce((sum, frame) => sum + 10 ** (frame.db / 10), 0) / (to - from);
    breathDbs.push(10 * Math.log10(Math.max(energy, 1e-12)));
  }
  const total = mono.length;
  const runs = digitalSilenceRuns(samples, rate, channels).filter((run) => run.start > 0 && run.end < total);
  const switches = 2 * runs.length;
  const breathMean = breathDbs.length
    ? 10 * Math.log10(breathDbs.reduce((sum, db) => sum + 10 ** (db / 10), 0) / breathDbs.length)
    : null;
  const round = (value: number) => Number(value.toFixed(1));
  return {
    durationSec: Number((total / rate).toFixed(3)),
    speechDb: round(levels.speechDb),
    noiseFloorDb: round(floorDb),
    noiseBelowSpeechDb: round(floorDb - levels.speechDb),
    breathBelowSpeechDb: breathMean === null ? null : round(breathMean - levels.speechDb),
    breathsMeasured: breathDbs.length,
    digitalSilenceSec: Number((runs.reduce((sum, run) => sum + run.end - run.start, 0) / rate).toFixed(3)),
    noiseSwitches: switches,
    ...jumpScan(mono, rate),
  };
}

/** One kept stretch of an edit: source seconds and where it lands in the output. */
export interface EditSegment {
  start: number;
  end: number;
  outputStart: number;
}

// Maps source-time spans through an edit's kept segments, dropping the parts that were cut.
export function mapSpansThroughEdit(spans: Span[], segments: EditSegment[]): Span[] {
  const mapped: Span[] = [];
  for (const span of spans) {
    for (const segment of segments) {
      const start = Math.max(span.start, segment.start);
      const end = Math.min(span.end, segment.end);
      if (end - start <= 0) continue;
      mapped.push({ start: segment.outputStart + start - segment.start, end: segment.outputStart + end - segment.start });
    }
  }
  return mapped;
}
