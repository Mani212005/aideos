/**
 * File Description: Cinema soundtrack renderer: library music (or the procedural BPM score), layered effect events leveled under the voice and never below what the export gate hears (above 150 Hz, in its window around the event, against the voice at that instant), speech ducking, ITU-R BS.1770-4 LUFS normalization, mix measurement, and stem WAV writer.
 * Inputs and outputs: ResolvedCinemaTimeline, narration PCM and decoded library assets (loaded from the audio cache when not passed) -> narration.wav, music.wav, fx.wav, master.wav and measured loudness, mix, effect telemetry and warnings for every missing sound and every effect the peak cap keeps from being heard.
 * Used by: backend/cinema/runner.ts, backend/preview/cinemaPreview.ts, backend/cinema/audioSynth.test.ts, backend/cinema/cinema.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { THRESHOLDS } from "../../review/thresholds";
import { GATE_RULES } from "../../exportGate/rules";
import { encodeWav, type TimedWord } from "../../pcm";
import type { ResolvedAudioCue, ResolvedCinemaTimeline } from "../cues";
import {
  CINEMA_EFFECT_MAX_PREROLL_SEC,
  CINEMA_EFFECT_PLAY_MAX_SEC,
  type CinemaEffectEvent,
  type CinemaMusicDecision,
} from "../soundDesign";
import { loadCinemaSoundAssets, type CinemaSoundAssets } from "./libraryAudio";
import { rng as seededRandom } from "../../sceneKit/svg";
import {
  maxWindowRms,
  measureSpeech,
  monoOf,
  musicGuardGain,
  rmsOverSpeech,
  speechDuckEnvelope,
  stereoRms,
  toDb,
  type SpeechActivity,
} from "./mixMeter";

/** The music guard keeps every speech span this many dB beyond the review's musicUnderVoiceMinDb floor. */
const MUSIC_GUARD_MARGIN_DB = 3;
/** Music rises this many dB in speech gaps over its level under speech (canvas mixer: -18 dB in speech, -10 dB in pauses). */
const MUSIC_PAUSE_LIFT_DB = 8;

/** Stereo 48 kHz PCM buffers separated by stem. */
export interface StereoTrack {
  left: Float32Array;
  right: Float32Array;
}

/** Measured loudness and mix telemetry for a mastered Cinema soundtrack. */
export interface AudioMasterMetrics {
  sampleRate: number;
  durationSec: number;
  integratedLufs: number;
  truePeakDbtp: number;
  voiceToBedDb: number;
  /** The music that played: a library track with its identity, or the synth score and why. */
  music: CinemaMusicRecord;
  /** Delivered stem levels (dBFS) and the music level under the voice. */
  mix: CinemaMixLevels;
  /** Every layered effect event with its measured level under the voice. */
  effects: CinemaEffectRecord[];
  /** Every planned sound (music or effect) the audio cache could not supply, and every effect the peak cap keeps from being heard. */
  warnings: string[];
  stems: {
    narrationPath: string;
    musicPath: string;
    fxPath: string;
    masterPath: string;
  };
}

/** The film's music as rendered. */
export type CinemaMusicRecord =
  | {
      source: "library";
      track: string;
      title: string;
      artist: string;
      sha256: string;
      licence: string;
      offsetSec: number;
      gainDb: number;
      chosenBy: "author" | "default-scorer";
    }
  | { source: "synth"; reason: string };

/** Delivered stem levels; RMS values are whole-program dBFS, relative values are dB against the narration speech RMS. */
export interface CinemaMixLevels {
  voiceRmsDb: number;
  musicRmsDb: number;
  fxRmsDb: number;
  voiceSpeechRmsDb: number;
  musicUnderVoiceDb: number;
  effectAudibleMinDb: number;
  effectCount: number;
  effectLayerCount: number;
  allEffectsAudible: boolean;
}

/** One rendered effect event with its measured short-term level relative to the narration speech RMS; an event with no sounds is never audible. */
export interface CinemaEffectRecord {
  id: string;
  kind: string;
  hook: boolean;
  timeSec: number;
  frame: number;
  visualIds: string[];
  layers: string[];
  targetDb: number;
  levelDb: number;
  audible: boolean;
  /** Every sound the event plays, with its real start time after alignment. */
  sounds: CinemaEffectSound[];
}

/** One sound inside an effect event: a recorded library effect (automatic, or an authored foley cue) or a synthesized authored cue, and when it starts on the film clock. */
export interface CinemaEffectSound {
  layer: string;
  source: "library" | "authored";
  origin: "recorded" | "synthesized";
  startSec: number;
}

/** Deterministic PRNG state for repeatable noise and groove synthesis. */
interface SeededRng {
  next: () => number;
  normal: () => number;
}

// Creates a deterministic PRNG (the scene kit's mulberry32) with Box-Muller Gaussian sampling.
function createRng(seed: number): SeededRng {
  const next = seededRandom(seed);
  let spare: number | null = null;
  const normal = (): number => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const u = Math.max(1e-9, next());
    const v = next();
    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };
  return { next, normal };
}

// Converts a MIDI note number to frequency in Hz.
function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Second-order IIR biquad filter coefficients (normalized by a0). */
interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

// Applies a single second-order biquad filter in Direct Form II Transposed.
function applyBiquad(input: Float32Array, c: BiquadCoeffs): Float32Array {
  const out = new Float32Array(input.length);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = c.b0 * x + z1;
    z1 = c.b1 * x - c.a1 * y + z2;
    z2 = c.b2 * x - c.a2 * y;
    out[i] = y;
  }
  return out;
}

// Computes RBJ second-order high-pass biquad coefficients.
function highpassCoeffs(freqHz: number, sampleRate: number, q = Math.SQRT1_2): BiquadCoeffs {
  const w0 = (2 * Math.PI * Math.min(freqHz, sampleRate * 0.45)) / sampleRate;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cosW) / 2) / a0,
    b1: -(1 + cosW) / a0,
    b2: ((1 + cosW) / 2) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

// Computes RBJ second-order low-pass biquad coefficients.
function lowpassCoeffs(freqHz: number, sampleRate: number, q = Math.SQRT1_2): BiquadCoeffs {
  const w0 = (2 * Math.PI * Math.min(freqHz, sampleRate * 0.45)) / sampleRate;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cosW) / 2) / a0,
    b1: (1 - cosW) / a0,
    b2: ((1 - cosW) / 2) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

// Applies a smooth cascaded bandpass filter (2nd-order HP + 2nd-order LP).
function bandpassFilter(samples: Float32Array, loHz: number, hiHz: number, sampleRate: number): Float32Array {
  const clampedLo = Math.max(15, Math.min(loHz, sampleRate * 0.44));
  const clampedHi = Math.max(clampedLo + 20, Math.min(hiHz, sampleRate * 0.46));
  const hp = applyBiquad(samples, highpassCoeffs(clampedLo, sampleRate));
  return applyBiquad(hp, lowpassCoeffs(clampedHi, sampleRate));
}

// Computes standard deviation of a Float32Array signal.
function stdDev(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.sqrt(sumSq / samples.length);
}

// Mixes a mono event into a stereo track at timestamp atSec with constant-power stereo panning.
function addEvent(track: StereoTrack, atSec: number, mono: Float32Array, gain: number, pan: number, sampleRate: number): void {
  const n = track.left.length;
  const start = Math.round(atSec * sampleRate);
  const k0 = Math.max(0, -start);
  const k1 = Math.min(mono.length, n - start);
  if (k1 <= k0) return;

  const p = Math.max(-1, Math.min(1, pan));
  const gL = gain * Math.sqrt(1 - p);
  const gR = gain * Math.sqrt(1 + p);

  for (let k = k0; k < k1; k++) {
    const s = mono[k];
    track.left[start + k] += s * gL;
    track.right[start + k] += s * gR;
  }
}

// Synthesizes a resonant FM bell pluck, with 3 stereo bouncing dotted-eighth echoes when echoBeatSec is set.
function synthBell(
  track: StereoTrack,
  atSec: number,
  midi: number,
  gain: number,
  pan: number,
  lengthSec: number,
  bright: number,
  sampleRate: number,
  echoBeatSec?: number,
): void {
  const len = Math.max(1, Math.round(lengthSec * sampleRate));
  const x = new Float32Array(len);
  const hz = midiToHz(midi);
  const twoPiHz = 2 * Math.PI * hz;
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const p = twoPiHz * t;
    const mod = bright * Math.exp(-t * 25) * Math.sin(p * 2.003);
    const body = Math.sin(p + mod) + 0.29 * Math.sin(p * 2.009) + 0.15 * Math.sin(p * 3.02 + 1);
    const env = Math.exp((-6 * t) / lengthSec) * (1 - Math.exp(-t * 880));
    x[i] = body * env;
  }
  addEvent(track, atSec, x, gain, pan, sampleRate);
  if (echoBeatSec !== undefined) {
    for (const j of [1, 2, 3]) {
      addEvent(track, atSec + j * echoBeatSec * 0.75, x, gain * Math.pow(0.31, j), (j % 2 === 0 ? 1 : -1) * 0.71, sampleRate);
    }
  }
}

// Synthesizes a tight sub-punch kick drum that sits cleanly below narration frequencies.
function synthKick(track: StereoTrack, atSec: number, gain: number, sampleRate: number, rng: SeededRng): void {
  const len = Math.round(0.39 * sampleRate);
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const pitch = Math.sin(2 * Math.PI * (49 * t + 3.27 * (1 - Math.exp(-t * 57))));
    const env = Math.exp(-t * 15) * (1 - Math.exp(-t * 1400));
    const click = 0.23 * rng.normal() * Math.exp(-t * 560);
    x[i] = pitch * env + click;
  }
  addEvent(track, atSec, x, gain, 0, sampleRate);
}

// Synthesizes a band-limited exponential noise burst for hi-hats, snares, and switch springs.
function synthNoiseBurst(
  track: StereoTrack,
  atSec: number,
  gain: number,
  loHz: number,
  hiHz: number,
  decaySec: number,
  pan: number,
  sampleRate: number,
  rng: SeededRng,
): void {
  const len = Math.max(16, Math.round(decaySec * 6 * sampleRate));
  const raw = new Float32Array(len);
  for (let i = 0; i < len; i++) raw[i] = rng.normal();
  const filt = bandpassFilter(raw, loHz, hiHz, sampleRate);
  const invStd = 1 / (stdDev(filt) + 1e-6);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    filt[i] = filt[i] * invStd * Math.exp(-t / decaySec) * (1 - Math.exp(-t * 2000));
  }
  addEvent(track, atSec, filt, gain, pan, sampleRate);
}

// Synthesizes a warm saturated bass pulse with percussive upper harmonics.
function synthBass(
  track: StereoTrack,
  atSec: number,
  midi: number,
  durSec: number,
  gain: number,
  sampleRate: number,
): void {
  const len = Math.max(16, Math.round(durSec * sampleRate));
  const x = new Float32Array(len);
  const twoPiHz = 2 * Math.PI * midiToHz(midi);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const p = twoPiHz * t;
    const wave = Math.tanh(Math.sin(p) * 1.5 + 0.57 * Math.sin(2 * p) + 0.35 * Math.sin(3 * p) * Math.exp(-t * 11));
    const env = (1 - Math.exp(-t * 120)) * Math.min(1, (durSec - t) * 22) * Math.exp(-1.24 * t);
    x[i] = wave * env;
  }
  addEvent(track, atSec, x, gain, 0, sampleRate);
}

// Synthesizes a multi-stage tactile mechanical cartridge latch or keycap clack.
function synthClack(
  fx: StereoTrack,
  atSec: number,
  gain: number,
  pan: number,
  sampleRate: number,
  rng: SeededRng,
): void {
  const stages: ReadonlyArray<readonly [number, number, number]> = [
    [0, 1040, 0.72],
    [0.012, 560, 0.92],
    [0.031, 236, 1.0],
    [0.071, 183, 0.42],
  ];
  for (const [dt, hz, amp] of stages) {
    const len = Math.round(0.142 * sampleRate);
    const x = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      x[i] = (Math.sin(t * hz * 2 * Math.PI) + 0.48 * Math.sin(t * hz * 3.11 * Math.PI)) * Math.exp(-t * 65);
    }
    addEvent(fx, atSec + dt, x, gain * 0.14 * amp, pan, sampleRate);
    synthNoiseBurst(fx, atSec + dt, gain * 0.085 * amp, 660, 7450, 0.009, pan, sampleRate, rng);
  }
}

// Synthesizes a stereo pan-swept whoosh pre-lapping an editorial cut.
function synthSwish(
  fx: StereoTrack,
  atSec: number,
  durSec: number,
  gain: number,
  direction: 1 | -1,
  sampleRate: number,
  rng: SeededRng,
): void {
  const len = Math.max(32, Math.round(durSec * sampleRate));
  const raw = new Float32Array(len);
  for (let i = 0; i < len; i++) raw[i] = rng.normal();
  const filt = bandpassFilter(raw, 260, 2750, sampleRate);
  const invStd = 1 / (stdDev(filt) + 1e-7);

  const leftWave = new Float32Array(len);
  const rightWave = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const frac = i / len;
    const env = Math.pow(Math.sin(frac * Math.PI), 2.9);
    const s = filt[i] * invStd * env;
    leftWave[i] = s * (1 - frac);
    rightWave[i] = s * frac;
  }
  const start = atSec - durSec * 0.8;
  addEvent(fx, start, leftWave, gain, -0.77 * direction, sampleRate);
  addEvent(fx, start, rightWave, gain, 0.77 * direction, sampleRate);
}

// Synthesizes a deep 44 Hz sub-bass reveal drop plus warm low transient.
function synthSub(fx: StereoTrack, atSec: number, gain: number, sampleRate: number, rng: SeededRng): void {
  const len = Math.round(0.75 * sampleRate);
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    x[i] = Math.sin(2 * Math.PI * (44 * t + 2.5 * (1 - Math.exp(-t * 36)))) * Math.exp(-t * 7);
  }
  addEvent(fx, atSec, x, gain * 0.16, 0, sampleRate);
  synthNoiseBurst(fx, atSec, gain * 0.04, 150, 1800, 0.07, 0, sampleRate, rng);
}

// Synthesizes an analog thermal printer paper-feed sequence (latch + 17-step stepper zip + motor sweep).
function synthPaperFeed(fx: StereoTrack, atSec: number, gain: number, sampleRate: number, rng: SeededRng): void {
  synthClack(fx, atSec, gain * 0.72, 0, sampleRate, rng);
  for (let j = 0; j < 17; j++) {
    synthNoiseBurst(fx, atSec + 0.022 * j, gain * 0.036 * (1 - j / 26), 440 + j * 52, 4400, 0.012, 0.24, sampleRate, rng);
  }
  const len = Math.round(0.52 * sampleRate);
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    x[i] = Math.sin(2 * Math.PI * (340 * t - 223 * t * t)) * 0.026 * Math.exp(-t * 4);
  }
  addEvent(fx, atSec, x, gain, -0.23, sampleRate);
}

// Synthesizes a tactile socket lock confirmation (low thump + warm 3-note chime).
function synthLatchChime(fx: StereoTrack, atSec: number, gain: number, sampleRate: number, rng: SeededRng): void {
  synthClack(fx, atSec, gain * 0.95, 0, sampleRate, rng);
  synthNoiseBurst(fx, atSec, gain * 0.07, 180, 560, 0.085, 0, sampleRate, rng);
  const notes = [50, 57, 62];
  for (let i = 0; i < notes.length; i++) {
    synthBell(fx, atSec + i * 0.065, notes[i], gain * 0.042, 0.1, 0.39, 0.44, sampleRate);
  }
}

// O(N) centered sliding maximum filter matching scipy.ndimage.maximum_filter1d.
function slidingMax(input: Float32Array, windowSize: number): Float32Array {
  const n = input.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  const w = Math.max(1, windowSize);
  const half = Math.floor(w / 2);
  const deque = new Int32Array(n);
  let head = 0;
  let tail = 0;

  // Prime the first half window.
  for (let i = 0; i < Math.min(n, half); i++) {
    while (tail > head && input[deque[tail - 1]] <= input[i]) tail--;
    deque[tail++] = i;
  }

  for (let i = 0; i < n; i++) {
    const addIdx = i + half;
    if (addIdx < n) {
      while (tail > head && input[deque[tail - 1]] <= input[addIdx]) tail--;
      deque[tail++] = addIdx;
    }
    const minValid = i - half;
    while (tail > head && deque[head] < minValid) head++;
    out[i] = input[deque[head]];
  }
  return out;
}

// O(N) centered sliding mean filter matching scipy.ndimage.uniform_filter1d.
function slidingMean(input: Float32Array, windowSize: number): Float32Array {
  const n = input.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  const w = Math.max(1, windowSize);
  const half = Math.floor(w / 2);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + input[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n, i + half + 1);
    out[i] = (prefix[hi] - prefix[lo]) / (hi - lo);
  }
  return out;
}

// Resamples a mono Float32Array to targetSampleRate using linear interpolation.
export function resampleMono(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return Float32Array.from(samples);
  const outLen = Math.max(1, Math.round((samples.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

// Applies ITU-R BS.1770-4 K-weighting (48 kHz pre-filter shelf + RLB high-pass) to one channel.
function kWeight48k(samples: Float32Array): Float32Array {
  // Stage 1: ITU-R BS.1770-4 acoustic head high-shelf at 48 kHz.
  const shelf: BiquadCoeffs = {
    b0: 1.53512485958697,
    b1: -2.69169618940638,
    b2: 1.19839281085285,
    a1: -1.69065929318241,
    a2: 0.73248077421585,
  };
  // Stage 2: RLB high-pass at 48 kHz.
  const rlb: BiquadCoeffs = {
    b0: 1.0,
    b1: -2.0,
    b2: 1.0,
    a1: -1.99004745483398,
    a2: 0.99007225036621,
  };
  return applyBiquad(applyBiquad(samples, shelf), rlb);
}

// Measures integrated loudness (LUFS) and oversampled true peak (dBTP) of a 48 kHz stereo track per ITU-R BS.1770-4.
export function measureStereoLoudness(track: StereoTrack, sampleRate: number): { integratedLufs: number; truePeakDbtp: number } {
  const n = track.left.length;
  if (n === 0) return { integratedLufs: -70, truePeakDbtp: -100 };

  const kL = kWeight48k(track.left);
  const kR = kWeight48k(track.right);

  const blockLen = Math.round(0.4 * sampleRate);
  const stepLen = Math.round(0.1 * sampleRate);
  const blockEnergies: number[] = [];

  for (let start = 0; start + blockLen <= n; start += stepLen) {
    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < blockLen; i++) {
      const sl = kL[start + i];
      const sr = kR[start + i];
      sumL += sl * sl;
      sumR += sr * sr;
    }
    const z = sumL / blockLen + sumR / blockLen;
    const loudness = -0.691 + 10 * Math.log10(Math.max(1e-12, z));
    if (loudness > -70) {
      blockEnergies.push(z);
    }
  }

  let integratedLufs = -70;
  if (blockEnergies.length > 0) {
    const meanAll = blockEnergies.reduce((a, b) => a + b, 0) / blockEnergies.length;
    const relThresh = -0.691 + 10 * Math.log10(Math.max(1e-12, meanAll)) - 10;
    const gated = blockEnergies.filter((z) => -0.691 + 10 * Math.log10(Math.max(1e-12, z)) >= relThresh);
    const meanGated = (gated.length > 0 ? gated : blockEnergies).reduce((a, b) => a + b, 0) / (gated.length > 0 ? gated.length : blockEnergies.length);
    integratedLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, meanGated));
  }

  // Estimate true peak with 4x cubic Catmull-Rom interpolation between samples.
  let maxPeak = 0;
  const scanChannel = (ch: Float32Array): void => {
    for (let i = 1; i < ch.length - 2; i++) {
      const y0 = ch[i - 1];
      const y1 = ch[i];
      const y2 = ch[i + 1];
      const y3 = ch[i + 2];
      const a0 = Math.abs(y1);
      if (a0 > maxPeak) maxPeak = a0;
      for (const f of [0.25, 0.5, 0.75]) {
        const f2 = f * f;
        const f3 = f2 * f;
        const v =
          0.5 *
          (2 * y1 +
            (-y0 + y2) * f +
            (2 * y0 - 5 * y1 + 4 * y2 - y3) * f2 +
            (-y0 + 3 * y1 - 3 * y2 + y3) * f3);
        const av = Math.abs(v);
        if (av > maxPeak) maxPeak = av;
      }
    }
  };
  scanChannel(track.left);
  scanChannel(track.right);

  const truePeakDbtp = maxPeak > 1e-9 ? 20 * Math.log10(maxPeak) : -100;
  return {
    integratedLufs: Number(integratedLufs.toFixed(2)),
    truePeakDbtp: Number(truePeakDbtp.toFixed(2)),
  };
}

// Applies a lookahead smooth peak limiter targeting ceilingLinear.
function applySmoothLimiter(track: StereoTrack, ceilingLinear: number): void {
  const n = track.left.length;
  const absPeak = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    absPeak[i] = Math.max(Math.abs(track.left[i]), Math.abs(track.right[i]));
  }
  const env = slidingMax(absPeak, 960);
  const rawGain = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rawGain[i] = env[i] > ceilingLinear ? ceilingLinear / (env[i] + 1e-6) : 1;
  }
  const smoothGain = slidingMean(rawGain, 640);
  for (let i = 0; i < n; i++) {
    const g = smoothGain[i];
    track.left[i] = Math.max(-ceilingLinear, Math.min(ceilingLinear, track.left[i] * g));
    track.right[i] = Math.max(-ceilingLinear, Math.min(ceilingLinear, track.right[i] * g));
  }
}

// Deterministically synthesizes speech-cadence vocal formants locked to word timings for offline tests and fixtures.
export function synthesizeCadenceNarration(
  words: readonly TimedWord[],
  durationSec: number,
  sampleRate = 48000,
): Float32Array {
  const totalSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const out = new Float32Array(totalSamples);

  for (let idx = 0; idx < words.length; idx++) {
    const w = words[idx];
    const s0 = Math.max(0, Math.round(w.start * sampleRate));
    const s1 = Math.min(totalSamples, Math.round(w.end * sampleRate));
    const len = s1 - s0;
    if (len < 16) continue;

    // Pick a warm natural speaking pitch contour (130-165 Hz) varying smoothly per word.
    const f0 = 135 + ((idx * 17) % 28);
    const f1 = 480 + ((idx * 97) % 260);
    const f2 = 1350 + ((idx * 181) % 620);

    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const u = i / len;
      const pitch = f0 * (1 + 0.04 * Math.sin(u * Math.PI));
      const env = Math.sin(u * Math.PI) * (0.72 + 0.28 * Math.sin(u * Math.PI * 3));
      const glottal =
        0.55 * Math.sin(2 * Math.PI * pitch * t) +
        0.3 * Math.sin(2 * Math.PI * f1 * t) * Math.sin(2 * Math.PI * pitch * t) +
        0.15 * Math.sin(2 * Math.PI * f2 * t) * Math.sin(2 * Math.PI * pitch * t);
      out[s0 + i] += glottal * env * 0.28;
    }
  }
  return out;
}

// Dispatches a single resolved audio cue onto the stereo FX stem.
function renderAudioCue(
  fx: StereoTrack,
  cue: ResolvedAudioCue,
  sampleRate: number,
  rng: SeededRng,
): void {
  switch (cue.kind) {
    case "clack":
      synthClack(fx, cue.timeSec, cue.gain, cue.pan, sampleRate, rng);
      break;
    case "swish":
      synthSwish(fx, cue.timeSec, cue.durationSec ?? 0.3, cue.gain * 0.032, cue.direction ?? 1, sampleRate, rng);
      break;
    case "sub":
      synthSub(fx, cue.timeSec, cue.gain, sampleRate, rng);
      break;
    case "paperFeed":
      synthPaperFeed(fx, cue.timeSec, cue.gain, sampleRate, rng);
      break;
    case "latchChime":
      synthLatchChime(fx, cue.timeSec, cue.gain, sampleRate, rng);
      break;
    case "foley":
      throw new Error(`Foley cue "${cue.id}" plays a recorded library item and is never synthesized.`);
    case "bell":
      synthBell(fx, cue.timeSec, cue.midi ?? 81, cue.gain * 0.05, cue.pan, cue.durationSec ?? 0.48, 0.9, sampleRate);
      break;
    case "arpeggio": {
      const notes = [62, 65, 69, 72, 74, 77, 81, 84];
      for (let j = 0; j < notes.length; j++) {
        synthBell(fx, cue.timeSec + j * 0.055, notes[j], cue.gain * 0.02, j * 0.16 - 0.56, 0.14, 0.44, sampleRate);
      }
      break;
    }
  }
}

// Synthesizes the procedural BPM groove (kick, snare, hats, bass, pad and FM bell topline) onto the music stem.
function synthesizeScore(music: StereoTrack, timeline: ResolvedCinemaTimeline, rng: SeededRng): void {
  const sampleRate = timeline.sampleRate;
  const durationSec = timeline.durationSec;
  const score = timeline.manifest.score;
  const beatSec = 60 / score.bpm;
  const barSec = 4 * beatSec;
  const totalBars = Math.ceil(durationSec / barSec);
  const dropSet = score.dropBars ? new Set(score.dropBars) : null;
  const thinSet = score.thinBars ? new Set(score.thinBars) : null;
  const chords = score.chords;

  for (let b = 0; b < totalBars; b++) {
    const at = b * barSec;
    if (at >= durationSec - 0.15) break;
    const chord = chords[Math.floor(b / 2) % chords.length];
    const thin = thinSet ? thinSet.has(b) : b === 0;
    const drop = dropSet ? dropSet.has(b) : !thin;

    if (drop) {
      const kickSteps = b % 2 === 1 ? [0, 6, 10, 15] : [0, 3, 7, 10];
      for (const h of kickSteps) {
        synthKick(music, at + (h * beatSec) / 4, h === 0 ? 0.165 : 0.118, sampleRate, rng);
      }
      for (const h of [4, 12]) {
        const q = at + (h * beatSec) / 4;
        synthNoiseBurst(music, q, 0.05, 940, 7500, 0.045, 0, sampleRate, rng);
        synthNoiseBurst(music, q + 0.014, 0.025, 1200, 5900, 0.05, -0.26, sampleRate, rng);
        const sLen = Math.round(0.21 * sampleRate);
        const body = new Float32Array(sLen);
        for (let i = 0; i < sLen; i++) {
          const t = i / sampleRate;
          body[i] = Math.sin(2 * Math.PI * (180 * t + 0.88 * (1 - Math.exp(-49 * t)))) * Math.exp(-t * 31);
        }
        addEvent(music, q, body, 0.09, 0, sampleRate);
      }
      for (const h of [2, 5, 6, 9, 10, 13, 14, 15]) {
        const swing = h % 2 === 1 ? 0.11 : 0;
        synthNoiseBurst(
          music,
          at + ((h + swing) * beatSec) / 4,
          h % 2 === 1 ? 0.012 : 0.022,
          6500,
          14500,
          h === 14 ? 0.042 : 0.012,
          (h % 2 === 0 ? 1 : -1) * 0.41,
          sampleRate,
          rng,
        );
      }
    } else if (b % 2 === 0) {
      synthKick(music, at, 0.09, sampleRate, rng);
    }

    const bassPattern: ReadonlyArray<readonly [number, number, number]> = [
      [0.25, 1.15, 0],
      [1.57, 0.36, 12],
      [2.56, 0.67, 0],
      [3.44, 0.35, 7],
    ];
    for (let j = 0; j < bassPattern.length; j++) {
      if (thin && j > 0) continue;
      const [startB, durB, oct] = bassPattern[j];
      synthBass(music, at + startB * beatSec, chord[0] + oct, durB * beatSec, thin ? 0.051 : 0.085, sampleRate);
    }

    // Warm detuned stereo chord pad.
    const padDur = Math.min(2.4, Math.max(0.4, durationSec - at));
    const padLen = Math.round(padDur * sampleRate);
    for (let j = 0; j < Math.min(4, chord.length - 1); j++) {
      const hz = midiToHz(chord[1 + j] - 12);
      const pad = new Float32Array(padLen);
      for (let i = 0; i < padLen; i++) {
        const t = i / sampleRate;
        const p = 2 * Math.PI * hz * t;
        pad[i] = (Math.sin(p) + 0.47 * Math.sin(p * 1.004) + 0.21 * Math.sin(2 * p)) * Math.pow(Math.sin((Math.PI * t) / padDur), 1.3);
      }
      addEvent(music, at, pad, 0.012, -0.73 + j * 0.47, sampleRate);
    }

    // Syncopated FM bell topline.
    const bellSteps = thin ? [0, 10] : b % 2 === 0 ? [0, 3, 6, 7, 10, 14] : [2, 5, 8, 11, 14, 15];
    const order = [0, 2, 4, 3, 1, 2];
    for (let j = 0; j < bellSteps.length; j++) {
      const h = bellSteps[j];
      const noteIdx = 1 + order[(j + (b % 3)) % order.length];
      const midi = chord[Math.min(chord.length - 1, noteIdx)];
      const swing = h % 2 === 1 ? 0.085 : 0;
      synthBell(
        music,
        at + ((h + swing) * beatSec) / 4,
        midi,
        j % 2 === 0 ? 0.033 : 0.022,
        (j % 2 === 0 ? 1 : -1) * 0.46,
        j % 3 === 0 ? 0.72 : 0.46,
        0.92,
        sampleRate,
        beatSec,
      );
    }
  }
}

// Places the decoded library music window (which starts at the track's source offset) on the music stem, never looped, with a short fade-in.
function placeLibraryMusic(music: StereoTrack, clip: StereoTrack, offsetSec: number, gainDb: number, sampleRate: number): void {
  const total = music.left.length;
  if (clip.left.length < total) {
    throw new Error(
      `Library music decodes to ${(clip.left.length / sampleRate).toFixed(2)}s from offset ${offsetSec}s but the film needs ${(total / sampleRate).toFixed(2)}s; library music is never looped.`,
    );
  }
  const gain = Math.pow(10, gainDb / 20);
  const fadeIn = Math.min(total, Math.round(0.04 * sampleRate));
  for (let i = 0; i < total; i++) {
    const g = gain * (i < fadeIn ? i / fadeIn : 1);
    music.left[i] = clip.left[i] * g;
    music.right[i] = clip.right[i] * g;
  }
}

/** Seconds an effect event window opens before its visual event (covers peak-aligned pre-roll and synth pre-laps). */
const EFFECT_WINDOW_PRE_SEC = 0.8;
/** Seconds an effect event window stays open after its visual event (covers trimmed library tails); authored cues extend it. */
const EFFECT_WINDOW_POST_SEC = 2.6;
/** Extra time an authored cue's window keeps past its declared duration for echoes and decays. */
const AUTHORED_TAIL_SEC = 2;
/** Fade at the end of every effect window, so a tail still sounding there never ends in a click. */
const EFFECT_WINDOW_FADE_SEC = 0.05;
/**
 * An effect never peaks more than this many dB over the narration's speech RMS. Recorded foley transients (latches, clicks,
 * paper) carry a 17 to 25 dB crest factor; tying the cap to speech RMS rather than to the narration's own peak keeps them
 * audible whatever the narration's crest, while the master limiter still holds the true-peak ceiling.
 */
const EFFECT_PEAK_MAX_DB = 12;
/**
 * An effect event's level is its loudest 50 ms fx window above the export gate's phone-speaker cutoff, from the gate's
 * lead before its visual event to the gate's lag after it (GATE_RULES.sound), so the planner levels each effect on exactly
 * what the gate listens to: a low-end-heavy effect, or one that swells only after the gate stops listening, is not
 * leveled "audible" and then found buried.
 */
const EFFECT_MEASURE_PRE_SEC = GATE_RULES.sound.leadSec;
const EFFECT_MEASURE_POST_SEC = GATE_RULES.sound.lagSec;
const EFFECT_LEVEL_HIGHPASS_HZ = GATE_RULES.sound.highpassHz;
/**
 * Beyond its target, every event is raised (up to the peak cap) until at least one gate window around it is this many dB
 * inside the gate's hearing rule: no further under the voice sounding at that instant than GATE_RULES.sound.maxUnderMixDb
 * less this margin, and no further under the narration's level than maxUnderVoiceDb less it. The margin covers the
 * music, which sits at least musicUnderVoiceMinDb under the voice while it speaks, and mono versus stereo measurement.
 */
const EFFECT_HEARD_MARGIN_DB = 2;

// Returns the smallest gain at which an event's sound is heard by the export gate's rule in at least one 50 ms gate window
// around the event, measured above the gate's cutoff against the voice playing in that same window; 0 when it never sounds.
function gainToBeHeard(
  eventHp: Float32Array,
  voiceHp: Float32Array,
  windowStartSample: number,
  eventSec: number,
  referenceRms: number,
  sampleRate: number,
): number {
  const windowSamples = Math.round(GATE_RULES.sound.windowSec * sampleRate);
  const first = Math.max(0, Math.floor((eventSec - GATE_RULES.sound.leadSec) / GATE_RULES.sound.windowSec + 1e-6));
  const last = Math.floor((eventSec + GATE_RULES.sound.lagSec) / GATE_RULES.sound.windowSec + 1e-6);
  const underVoice = Math.pow(10, -(GATE_RULES.sound.maxUnderMixDb - EFFECT_HEARD_MARGIN_DB) / 20);
  const floor = referenceRms * Math.pow(10, -(GATE_RULES.sound.maxUnderVoiceDb - EFFECT_HEARD_MARGIN_DB) / 20);
  const rms = (track: Float32Array, start: number) => {
    let sum = 0;
    let count = 0;
    for (let i = Math.max(0, start); i < Math.min(track.length, start + windowSamples); i++, count++) sum += track[i] * track[i];
    return count ? Math.sqrt(sum / count) : 0;
  };
  let best = Infinity;
  for (let index = first; index <= last; index++) {
    const absolute = index * windowSamples;
    const effect = rms(eventHp, absolute - windowStartSample);
    if (effect <= 1e-9) continue;
    best = Math.min(best, Math.max(rms(voiceHp, absolute) * underVoice, floor) / effect);
  }
  return Number.isFinite(best) ? best : 0;
}
/** A library clip's sound starts at its first sample above this share of the clip's peak (recordings carry lead-in silence). */
const EFFECT_ONSET_SHARE = 0.05;
/** Fade applied where a library effect is trimmed, in seconds. */
const EFFECT_TRIM_FADE_SEC = 0.04;

// Scales a local stereo buffer to unit sample peak, so a sharp click and a long whoosh layer meet at the same hit level (silent buffers stay silent).
function normalizePeak(track: StereoTrack): void {
  let level = 0;
  for (let i = 0; i < track.left.length; i++) level = Math.max(level, Math.abs(track.left[i]), Math.abs(track.right[i]));
  if (level <= 1e-9) return;
  const g = 1 / level;
  for (let i = 0; i < track.left.length; i++) {
    track.left[i] *= g;
    track.right[i] *= g;
  }
}

// Writes a library effect clip into a local window, trimmed with a fade and aligned on its onset or its peak; returns where the clip starts in window seconds.
function renderLibraryLayer(
  local: StereoTrack,
  clip: StereoTrack,
  eventLocalSec: number,
  align: "peak" | "onset",
  pan: number,
  sampleRate: number,
): number {
  const playLen = Math.min(clip.left.length, Math.round(CINEMA_EFFECT_PLAY_MAX_SEC * sampleRate));
  const searchLen = Math.min(playLen, Math.round(1.0 * sampleRate));
  let peakIdx = 0;
  let peak = 0;
  for (let i = 0; i < searchLen; i++) {
    const v = Math.abs(clip.left[i]) + Math.abs(clip.right[i]);
    if (v > peak) {
      peak = v;
      peakIdx = i;
    }
  }
  let onsetIdx = 0;
  while (onsetIdx < peakIdx && Math.abs(clip.left[onsetIdx]) + Math.abs(clip.right[onsetIdx]) < peak * EFFECT_ONSET_SHARE) onsetIdx++;
  // Peak-aligned layers (whooshes) peak on the visual event; onset-aligned ones start sounding on it, past any lead-in silence.
  const leadIdx = align === "peak" ? peakIdx : onsetIdx;
  const startSec = eventLocalSec - Math.min(leadIdx / sampleRate, CINEMA_EFFECT_MAX_PREROLL_SEC);
  const start = Math.round(startSec * sampleRate);
  const fade = playLen < clip.left.length ? Math.min(playLen, Math.round(EFFECT_TRIM_FADE_SEC * sampleRate)) : 0;
  const p = Math.max(-1, Math.min(1, pan));
  const gL = Math.sqrt(1 - p);
  const gR = Math.sqrt(1 + p);
  for (let i = 0; i < playLen; i++) {
    const at = start + i;
    if (at < 0 || at >= local.left.length) continue;
    const g = fade > 0 && i >= playLen - fade ? (playLen - i) / fade : 1;
    local.left[at] += clip.left[i] * g * gL;
    local.right[at] += clip.right[i] * g * gR;
  }
  return start / sampleRate;
}

// Renders one layered effect event (each layer leveled on its own, then the sum set to the event's target level under the voice) onto the fx stem.
function renderEffectEvent(
  fx: StereoTrack,
  event: CinemaEffectEvent,
  context: {
    timeline: ResolvedCinemaTimeline;
    clips: ReadonlyMap<string, StereoTrack>;
    referenceRms: number;
    /** The voice above the gate's cutoff, sample-aligned with the film, so each event can be made audible against it. */
    voiceHp: Float32Array;
    rng: SeededRng;
  },
): { sounds: CinemaEffectSound[]; warning?: string } {
  const { timeline, clips, referenceRms, voiceHp, rng } = context;
  const sampleRate = timeline.sampleRate;
  const windowStartSec = event.timeSec - EFFECT_WINDOW_PRE_SEC;
  // An authored cue keeps its whole declared duration (a long bell or swish is not cut short).
  const authoredSec = event.layers.reduce((longest, layer) => {
    if (layer.source !== "authored") return longest;
    const cue = timeline.audioCues.find((candidate) => candidate.id === layer.cueId);
    return cue ? Math.max(longest, cue.timeSec - event.timeSec + (cue.durationSec ?? 0) + AUTHORED_TAIL_SEC) : longest;
  }, 0);
  const windowLen = Math.round((EFFECT_WINDOW_PRE_SEC + Math.max(EFFECT_WINDOW_POST_SEC, authoredSec)) * sampleRate);
  const eventLocalSec = EFFECT_WINDOW_PRE_SEC;
  const sum: StereoTrack = { left: new Float32Array(windowLen), right: new Float32Array(windowLen) };
  const sounds: CinemaEffectSound[] = [];

  for (const layer of event.layers) {
    const local: StereoTrack = { left: new Float32Array(windowLen), right: new Float32Array(windowLen) };
    if (layer.source === "library") {
      const clip = clips.get(layer.item);
      if (!clip) throw new Error(`Effect event "${event.id}" needs library item "${layer.item}", which was not decoded.`);
      const startLocal = renderLibraryLayer(local, clip, eventLocalSec, layer.align, layer.pan, sampleRate);
      // The planner lays only foley items (backend/cinema/soundDesign.ts), so a library layer is a recording.
      sounds.push({
        layer: layer.cueId ? `${layer.cueId} (${layer.item})` : layer.item,
        source: layer.cueId ? "authored" : "library",
        origin: "recorded",
        startSec: Number(Math.max(0, windowStartSec + startLocal).toFixed(4)),
      });
    } else {
      const cue = timeline.audioCues.find((candidate) => candidate.id === layer.cueId);
      if (!cue) throw new Error(`Effect event "${event.id}" names unknown authored cue "${layer.cueId}".`);
      renderAudioCue(local, { ...cue, gain: 1, timeSec: eventLocalSec + (cue.timeSec - event.timeSec) }, sampleRate, rng);
      sounds.push({ layer: `${cue.id} (${cue.kind})`, source: "authored", origin: "synthesized", startSec: Number(Math.max(0, cue.timeSec).toFixed(4)) });
    }
    normalizePeak(local);
    const g = Math.pow(10, layer.gainDb / 20);
    for (let i = 0; i < windowLen; i++) {
      sum.left[i] += local.left[i] * g;
      sum.right[i] += local.right[i] * g;
    }
  }

  const fade = Math.min(windowLen, Math.round(EFFECT_WINDOW_FADE_SEC * sampleRate));
  for (let i = windowLen - fade; i < windowLen; i++) {
    const g = (windowLen - 1 - i) / Math.max(1, fade);
    sum.left[i] *= g;
    sum.right[i] *= g;
  }
  // Level the event on the same window its audibility is measured on, so a late swell in a long layer cannot hold the moment itself down.
  const sumHp = applyBiquad(monoOf(sum.left, sum.right), highpassCoeffs(EFFECT_LEVEL_HIGHPASS_HZ, sampleRate));
  const level = maxWindowRms(
    sumHp,
    sampleRate,
    // Before the film starts nothing plays, so an event near 0 s is leveled only on what is heard.
    Math.max(eventLocalSec - EFFECT_MEASURE_PRE_SEC, -windowStartSec) * sampleRate,
    (eventLocalSec + EFFECT_MEASURE_POST_SEC) * sampleRate,
  );
  if (level <= 1e-9) return { sounds: [] };
  const heard = gainToBeHeard(sumHp, voiceHp, Math.round(windowStartSec * sampleRate), event.timeSec, referenceRms, sampleRate);
  let gain = Math.max((referenceRms * Math.pow(10, event.targetDb / 20)) / level, heard);
  let peak = 0;
  for (let i = 0; i < windowLen; i++) peak = Math.max(peak, Math.abs(sum.left[i]), Math.abs(sum.right[i]));
  const peakCap = referenceRms * Math.pow(10, EFFECT_PEAK_MAX_DB / 20);
  let warning: string | undefined;
  if (peak * gain > peakCap) {
    gain = peakCap / peak;
    // The cap may eat the safety margin; only an effect it holds under the gate's own line is reported.
    if (gain < heard * Math.pow(10, -EFFECT_HEARD_MARGIN_DB / 20)) {
      warning = `Effect "${event.id}" at ${event.timeSec.toFixed(2)}s cannot be heard against the voice: its sound is so sharp that the ` +
        `${EFFECT_PEAK_MAX_DB} dB peak cap stops it first. Add a smoother recorded layer on that moment (for example an audioCues foley "transition").`;
    }
  }
  const offset = Math.round(windowStartSec * sampleRate);
  for (let i = 0; i < windowLen; i++) {
    const at = offset + i;
    if (at < 0 || at >= fx.left.length) continue;
    fx.left[at] += sum.left[i] * gain;
    fx.right[at] += sum.right[i] * gain;
  }
  return { sounds, ...(warning ? { warning } : {}) };
}

// Synthesizes or places the music, lays every layered effect event at its level under the voice, ducks the music under speech, masters to LUFS and writes the stems.
export function renderCinemaSoundtrack(
  timeline: ResolvedCinemaTimeline,
  narrationMono: Float32Array,
  narrationSampleRate: number,
  outDir: string,
  assets: CinemaSoundAssets = loadCinemaSoundAssets(timeline),
): AudioMasterMetrics {
  const sampleRate = timeline.sampleRate;
  const totalSamples = timeline.totalSamples;
  const durationSec = timeline.durationSec;
  const score = timeline.manifest.score;
  const rng = createRng(score.seed);
  const musicDecision = assets.music;
  const effectPlan = assets.effects;
  const clips = assets.clips;

  const music: StereoTrack = { left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) };
  const fx: StereoTrack = { left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) };
  const voiceTrack: StereoTrack = { left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) };

  // Resample and fit narration cleanly into the exact timeline sample length.
  const resampledVoice = resampleMono(narrationMono, narrationSampleRate, sampleRate);
  const voiceRaw = new Float32Array(totalSamples);
  voiceRaw.set(resampledVoice.subarray(0, Math.min(totalSamples, resampledVoice.length)));
  const voiceFiltered = bandpassFilter(voiceRaw, 77, 11200, sampleRate);
  for (let i = 0; i < totalSamples; i++) {
    voiceTrack.left[i] = voiceFiltered[i];
    voiceTrack.right[i] = voiceFiltered[i];
  }
  const speech = measureSpeech(voiceFiltered, sampleRate);
  // Without narration, effects and music are leveled against a nominal -20 dBFS speech level.
  const referenceRms = speech.speechRms > 0 ? speech.speechRms : 0.1;

  // 1. Music: the chosen library track, or the procedural score.
  if (musicDecision.source === "library") {
    const clip = assets.musicClip;
    if (!clip) throw new Error(`Library music "${musicDecision.item.id}" was chosen but not decoded.`);
    placeLibraryMusic(music, clip, musicDecision.choice.offsetSec, musicDecision.choice.gainDb, sampleRate);
  } else {
    synthesizeScore(music, timeline, rng);
  }

  // 2. Every layered effect event, each set to its target level under the narration's speech RMS and never below what the
  // export gate hears against the voice at that instant.
  const voiceHp = applyBiquad(voiceFiltered, highpassCoeffs(EFFECT_LEVEL_HIGHPASS_HZ, sampleRate));
  const soundsByEvent = new Map<string, CinemaEffectSound[]>();
  const levelWarnings: string[] = [];
  for (const event of effectPlan) {
    const rendered = renderEffectEvent(fx, event, { timeline, clips, referenceRms, voiceHp, rng });
    soundsByEvent.set(event.id, rendered.sounds);
    if (rendered.warning) levelWarnings.push(rendered.warning);
  }

  // 3. Music ducks under speech phrases and rises in gaps; its speech level sits musicUnderVoiceTargetDb under the voice.
  const duck = speechDuckEnvelope(speech, totalSamples, sampleRate);
  const pauseLift = Math.pow(10, MUSIC_PAUSE_LIFT_DB / 20);
  for (let i = 0; i < totalSamples; i++) {
    const g = pauseLift - (pauseLift - 1) * duck[i];
    music.left[i] *= g;
    music.right[i] *= g;
  }
  const musicMono = monoOf(music.left, music.right);
  const musicSpeechRms = speech.speechRms > 0 ? rmsOverSpeech(musicMono, speech) : stereoRms(music.left, music.right);
  const musicTarget = referenceRms * Math.pow(10, -THRESHOLDS.loudness.musicUnderVoiceTargetDb / 20);
  const musicLevel = musicSpeechRms > 1e-9 ? musicTarget / musicSpeechRms : 1;
  const fadeOutSamples = Math.min(totalSamples, Math.round(0.45 * sampleRate));
  for (let i = 0; i < totalSamples; i++) {
    music.left[i] *= musicLevel;
    music.right[i] *= musicLevel;
  }
  // No speech span may hear the music closer than the review floor plus a margin, whatever the track does.
  const guard = musicGuardGain(voiceFiltered, monoOf(music.left, music.right), speech, sampleRate, THRESHOLDS.loudness.musicUnderVoiceMinDb + MUSIC_GUARD_MARGIN_DB);
  for (let i = 0; i < totalSamples; i++) {
    const tailFade = i >= totalSamples - fadeOutSamples ? (totalSamples - 1 - i) / Math.max(1, fadeOutSamples) : 1;
    music.left[i] *= guard[i] * tailFade;
    music.right[i] *= guard[i] * tailFade;
    fx.left[i] *= tailFade;
    fx.right[i] *= tailFade;
  }

  // 4. Master to the target LUFS with a true-peak ceiling; stems carry the same gain so their levels match the master.
  const master: StereoTrack = { left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) };
  for (let i = 0; i < totalSamples; i++) {
    master.left[i] = voiceTrack.left[i] + music.left[i] + fx.left[i];
    master.right[i] = voiceTrack.right[i] + music.right[i] + fx.right[i];
  }
  const ceilingLinear = Math.pow(10, (score.maxTruePeakDbtp - 0.25) / 20);
  applySmoothLimiter(master, ceilingLinear);
  let gainLin = 1;
  const preMeasure = measureStereoLoudness(master, sampleRate);
  if (preMeasure.integratedLufs > -65) {
    const gainDb = score.targetLufs - preMeasure.integratedLufs;
    gainLin = Math.pow(10, Math.max(-18, Math.min(18, gainDb)) / 20);
    for (let i = 0; i < totalSamples; i++) {
      master.left[i] *= gainLin;
      master.right[i] *= gainLin;
    }
    applySmoothLimiter(master, ceilingLinear);
  }
  for (const stem of [voiceTrack, music, fx]) {
    for (let i = 0; i < totalSamples; i++) {
      stem.left[i] *= gainLin;
      stem.right[i] *= gainLin;
    }
  }

  const finalMetrics = measureStereoLoudness(master, sampleRate);
  const voiceRmsSq = Math.pow(stdDev(voiceFiltered) * gainLin, 2);
  const bedLeft = new Float32Array(totalSamples);
  const bedRight = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    bedLeft[i] = music.left[i] + fx.left[i];
    bedRight[i] = music.right[i] + fx.right[i];
  }
  const bedRmsSq = 0.5 * (Math.pow(stdDev(bedLeft), 2) + Math.pow(stdDev(bedRight), 2));
  const voiceToBedDb = Number((10 * Math.log10(Math.max(1e-9, voiceRmsSq) / Math.max(1e-9, bedRmsSq))).toFixed(2));
  const mix = measureCinemaMix({ voiceTrack, music, fx, speech, effectPlan, soundsByEvent, sampleRate });

  // 5. Write all 4 stereo 48 kHz WAV stems.
  fs.mkdirSync(outDir, { recursive: true });
  const narrationPath = path.join(outDir, "narration.wav");
  const musicPath = path.join(outDir, "music.wav");
  const fxPath = path.join(outDir, "fx.wav");
  const masterPath = path.join(outDir, "master.wav");

  fs.writeFileSync(narrationPath, encodeWav([voiceTrack.left, voiceTrack.right], sampleRate));
  fs.writeFileSync(musicPath, encodeWav([music.left, music.right], sampleRate));
  fs.writeFileSync(fxPath, encodeWav([fx.left, fx.right], sampleRate));
  fs.writeFileSync(masterPath, encodeWav([master.left, master.right], sampleRate));

  return {
    sampleRate,
    durationSec,
    integratedLufs: finalMetrics.integratedLufs,
    truePeakDbtp: finalMetrics.truePeakDbtp,
    voiceToBedDb,
    music: musicRecord(musicDecision),
    mix: mix.levels,
    effects: mix.effects,
    warnings: [...assets.warnings, ...levelWarnings],
    stems: {
      narrationPath,
      musicPath,
      fxPath,
      masterPath,
    },
  };
}

// Describes the film's music decision for metrics and evidence.
function musicRecord(decision: CinemaMusicDecision): CinemaMusicRecord {
  if (decision.source === "synth") return { source: "synth", reason: decision.reason };
  return {
    source: "library",
    track: decision.item.id,
    title: decision.item.title,
    artist: decision.item.artist,
    sha256: decision.item.sha256,
    licence: decision.item.licence.id,
    offsetSec: decision.choice.offsetSec,
    gainDb: decision.choice.gainDb,
    chosenBy: decision.choice.chosenBy,
  };
}

// Measures the delivered stem levels and each effect event's short-term level relative to the narration's speech RMS.
function measureCinemaMix(params: {
  voiceTrack: StereoTrack;
  music: StereoTrack;
  fx: StereoTrack;
  speech: SpeechActivity;
  effectPlan: readonly CinemaEffectEvent[];
  soundsByEvent: ReadonlyMap<string, CinemaEffectSound[]>;
  sampleRate: number;
}): { levels: CinemaMixLevels; effects: CinemaEffectRecord[] } {
  const { voiceTrack, music, fx, speech, effectPlan, soundsByEvent, sampleRate } = params;
  const voiceMono = monoOf(voiceTrack.left, voiceTrack.right);
  const musicMono = monoOf(music.left, music.right);
  // Effects are reported on what a phone speaker plays, the same band they were leveled on.
  const fxMono = applyBiquad(monoOf(fx.left, fx.right), highpassCoeffs(EFFECT_LEVEL_HIGHPASS_HZ, sampleRate));
  const speechRms = rmsOverSpeech(voiceMono, speech);
  const reference = speechRms > 0 ? speechRms : 1e-6;
  const minDb = THRESHOLDS.cinemaSound.effectAudibleMinDb;
  const effects: CinemaEffectRecord[] = effectPlan.map((event) => {
    const start = (event.timeSec - EFFECT_MEASURE_PRE_SEC) * sampleRate;
    const end = (event.timeSec + EFFECT_MEASURE_POST_SEC) * sampleRate;
    const levelDb = Number((toDb(maxWindowRms(fxMono, sampleRate, start, end)) - toDb(reference)).toFixed(2));
    const sounds = soundsByEvent.get(event.id) ?? [];
    return {
      id: event.id,
      kind: event.kind,
      hook: event.hook,
      timeSec: Number(event.timeSec.toFixed(4)),
      frame: event.frame,
      visualIds: [...event.visualIds],
      layers: event.layers.map((layer) => (layer.source === "library" ? `library:${layer.item}` : `authored:${layer.cueId}`)),
      targetDb: Number(event.targetDb.toFixed(2)),
      levelDb,
      audible: sounds.length > 0 && levelDb >= minDb,
      sounds,
    };
  });
  const musicDuringSpeech = rmsOverSpeech(musicMono, speech);
  return {
    levels: {
      voiceRmsDb: Number(toDb(stereoRms(voiceTrack.left, voiceTrack.right)).toFixed(2)),
      musicRmsDb: Number(toDb(stereoRms(music.left, music.right)).toFixed(2)),
      fxRmsDb: Number(toDb(stereoRms(fx.left, fx.right)).toFixed(2)),
      voiceSpeechRmsDb: Number(toDb(reference).toFixed(2)),
      musicUnderVoiceDb: Number((toDb(reference) - toDb(musicDuringSpeech)).toFixed(2)),
      effectAudibleMinDb: minDb,
      effectCount: effects.length,
      effectLayerCount: effectPlan.reduce((n, event) => n + event.layers.length, 0),
      allEffectsAudible: effects.length > 0 && effects.every((effect) => effect.audible),
    },
    effects,
  };
}
