/**
 * File Description: Pure TypeScript 48 kHz stereo procedural tactile synth, BPM electronic score, voice-activity ducking, ITU-R BS.1770-4 LUFS normalization, and stem WAV writer.
 * Inputs and outputs: ResolvedCinemaTimeline and narration PCM -> narration.wav, music.wav, fx.wav, master.wav and measured loudness/peak telemetry.
 * Used by: backend/cinema/runner.ts, backend/cinema/audioSynth.test.ts, backend/cinema/cinema.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { THRESHOLDS } from "../../review/thresholds";
import type { TimedWord } from "../../pcm";
import type { ResolvedAudioCue, ResolvedCinemaTimeline } from "../cues";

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
  stems: {
    narrationPath: string;
    musicPath: string;
    fxPath: string;
    masterPath: string;
  };
}

/** Deterministic PRNG state for repeatable noise and groove synthesis. */
interface SeededRng {
  next: () => number;
  normal: () => number;
}

// Creates a deterministic Mulberry32 PRNG with Box-Muller Gaussian sampling.
function createRng(seed: number): SeededRng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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

// Synthesizes a resonant FM bell pluck with 3 stereo bouncing dotted-eighth echoes.
function synthBell(
  track: StereoTrack,
  atSec: number,
  midi: number,
  gain: number,
  pan: number,
  lengthSec: number,
  bright: number,
  beatSec: number,
  sampleRate: number,
  withEchoes = true,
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
  if (withEchoes) {
    for (const j of [1, 2, 3]) {
      addEvent(track, atSec + j * beatSec * 0.75, x, gain * Math.pow(0.31, j), (j % 2 === 0 ? 1 : -1) * 0.71, sampleRate);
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
function synthLatchChime(fx: StereoTrack, atSec: number, gain: number, beatSec: number, sampleRate: number, rng: SeededRng): void {
  synthClack(fx, atSec, gain * 0.95, 0, sampleRate, rng);
  synthNoiseBurst(fx, atSec, gain * 0.07, 180, 560, 0.085, 0, sampleRate, rng);
  const notes = [50, 57, 62];
  for (let i = 0; i < notes.length; i++) {
    synthBell(fx, atSec + i * 0.065, notes[i], gain * 0.042, 0.1, 0.39, 0.44, beatSec, sampleRate, false);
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

// Encodes a stereo Float32Array track as a 16-bit PCM WAV Buffer.
export function encodeStereoWav(track: StereoTrack, sampleRate: number): Buffer {
  const frames = track.left.length;
  const channels = 2;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = frames * blockAlign;
  const buf = Buffer.allocUnsafe(44 + dataBytes);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  let off = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, track.left[i]));
    const r = Math.max(-1, Math.min(1, track.right[i]));
    buf.writeInt16LE(Math.round(l * 32767), off);
    buf.writeInt16LE(Math.round(r * 32767), off + 2);
    off += 4;
  }
  return buf;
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
  beatSec: number,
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
      synthLatchChime(fx, cue.timeSec, cue.gain, beatSec, sampleRate, rng);
      break;
    case "bell":
      synthBell(fx, cue.timeSec, cue.midi ?? 81, cue.gain * 0.05, cue.pan, cue.durationSec ?? 0.48, 0.9, beatSec, sampleRate, false);
      break;
    case "arpeggio": {
      const notes = [62, 65, 69, 72, 74, 77, 81, 84];
      for (let j = 0; j < notes.length; j++) {
        synthBell(fx, cue.timeSec + j * 0.055, notes[j], cue.gain * 0.02, j * 0.16 - 0.56, 0.14, 0.44, beatSec, sampleRate, false);
      }
      break;
    }
  }
}

/** Strength of the automatic swish on a cut, on the scale of an authored effect of gain 1: loud enough to be heard under speech. */
const CUT_SWISH_GAIN = 0.08;

/** How far the loudest effect sits under the narration's usual level, both heard in 50 ms steps. */
const EFFECTS_UNDER_VOICE_DB = 2;

// Returns the level of each 50 ms step above 150 Hz, the part of a sound that a phone speaker plays.
function stepLevels(samples: Float32Array, sampleRate: number): number[] {
  const heard = bandpassFilter(samples, 150, 11200, sampleRate);
  const step = Math.round(0.05 * sampleRate);
  const levels: number[] = [];
  for (let at = 0; at < heard.length; at += step) levels.push(stdDev(heard.subarray(at, at + step)));
  return levels;
}

// Returns the gain that puts the loudest effect just under the narration, or 1 when either of them is silent.
function effectsGainFor(fx: StereoTrack, voice: Float32Array, sampleRate: number): number {
  const loudest = Math.max(...stepLevels(fx.left, sampleRate), ...stepLevels(fx.right, sampleRate));
  const voiceSteps = stepLevels(voice, sampleRate);
  const floor = Math.max(...voiceSteps) * 0.05;
  const spoken = voiceSteps.filter((level) => level > floor).sort((a, b) => a - b);
  if (!(loudest > 0) || spoken.length === 0) return 1;
  return (spoken[Math.floor(spoken.length / 2)] * 10 ** (-EFFECTS_UNDER_VOICE_DB / 20)) / loudest;
}

// Synthesizes the complete reactive score, cue-bound FX, voice ducking, and LUFS-mastered stereo WAV stems.
export function renderCinemaSoundtrack(
  timeline: ResolvedCinemaTimeline,
  narrationMono: Float32Array,
  narrationSampleRate: number,
  outDir: string,
): AudioMasterMetrics {
  const sampleRate = timeline.sampleRate;
  const totalSamples = timeline.totalSamples;
  const durationSec = timeline.durationSec;
  const score = timeline.manifest.score;
  const beatSec = 60 / score.bpm;
  const rng = createRng(score.seed);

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

  // 1. Synthesize syncopated BPM groove with drop/thin bar structure.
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
        beatSec,
        sampleRate,
        true,
      );
    }
  }

  // 2. Optional automatic stereo cut swishes on editorial transitions.
  if (score.autoCutSwish) {
    for (const edit of timeline.edits) {
      const dir: 1 | -1 = edit.index % 2 === 0 ? 1 : -1;
      synthSwish(fx, edit.timeSec, edit.index % 2 === 0 ? 0.27 : 0.36, CUT_SWISH_GAIN, dir, sampleRate, rng);
    }
  }

  // 3. Render every authored cue-bound tactile foley event onto fx stem.
  for (const cue of timeline.audioCues) {
    renderAudioCue(fx, cue, beatSec, sampleRate, rng);
  }

  // 4. Voice-activity envelope ducking so speech always stays crisp and intelligible.
  const absVoice = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) absVoice[i] = Math.abs(voiceFiltered[i]);
  const voiceEnv = slidingMean(slidingMax(absVoice, Math.round(0.18 * sampleRate)), Math.round(0.12 * sampleRate));

  const fadeOutSamples = Math.min(totalSamples, Math.round(0.45 * sampleRate));

  for (let i = 0; i < totalSamples; i++) {
    const duck = Math.max(0, Math.min(1, (voiceEnv[i] - 0.03) * 5.0));
    const musicGain = 0.82 - 0.36 * duck;
    const fxGain = 0.96 - 0.16 * duck;
    const tailFade = i >= totalSamples - fadeOutSamples ? (totalSamples - 1 - i) / Math.max(1, fadeOutSamples) : 1;

    music.left[i] *= musicGain * tailFade;
    music.right[i] *= musicGain * tailFade;
    fx.left[i] *= fxGain * tailFade;
    fx.right[i] *= fxGain * tailFade;
  }

  // Leave headroom for quieter speech windows when setting the whole-program bed level.
  const voiceLevel = stdDev(voiceFiltered);
  const bedLevel = Math.hypot(stdDev(music.left), stdDev(music.right)) / Math.SQRT2;
  const bedGain = voiceLevel > 0 && bedLevel > 0 ? Math.min(1, voiceLevel * 10 ** (-THRESHOLDS.loudness.musicUnderVoiceTargetDb / 20) / bedLevel) : 1;
  // The bed target is for music alone. Held to the music's level the effects are buried under the voice, and the export gate
  // refuses a visual event whose sound nobody can hear (docs/EXPORT_GATE.md).
  const effectsGain = effectsGainFor(fx, voiceFiltered, sampleRate);
  const master: StereoTrack = { left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) };
  for (let i = 0; i < totalSamples; i++) {
    music.left[i] *= bedGain;
    music.right[i] *= bedGain;
    fx.left[i] *= effectsGain;
    fx.right[i] *= effectsGain;
    master.left[i] = voiceTrack.left[i] + music.left[i] + fx.left[i];
    master.right[i] = voiceTrack.right[i] + music.right[i] + fx.right[i];
  }

  // 5. Normalize master to target LUFS (default -16 LUFS) with true-peak ceiling <= maxTruePeakDbtp.
  const ceilingLinear = Math.pow(10, (score.maxTruePeakDbtp - 0.25) / 20);
  applySmoothLimiter(master, ceilingLinear);

  const preMeasure = measureStereoLoudness(master, sampleRate);
  if (preMeasure.integratedLufs > -65) {
    const gainDb = score.targetLufs - preMeasure.integratedLufs;
    const gainLin = Math.pow(10, Math.max(-18, Math.min(18, gainDb)) / 20);
    for (let i = 0; i < totalSamples; i++) {
      master.left[i] *= gainLin;
      master.right[i] *= gainLin;
    }
    applySmoothLimiter(master, ceilingLinear);
  }

  const finalMetrics = measureStereoLoudness(master, sampleRate);
  const voiceRmsSq = Math.pow(stdDev(voiceFiltered), 2);
  const bedRmsSq = 0.5 * (Math.pow(stdDev(music.left), 2) + Math.pow(stdDev(music.right), 2));
  const voiceToBedDb = Number((10 * Math.log10(Math.max(1e-9, voiceRmsSq) / Math.max(1e-9, bedRmsSq))).toFixed(2));

  // 6. Write all 4 stereo 48 kHz WAV stems.
  fs.mkdirSync(outDir, { recursive: true });
  const narrationPath = path.join(outDir, "narration.wav");
  const musicPath = path.join(outDir, "music.wav");
  const fxPath = path.join(outDir, "fx.wav");
  const masterPath = path.join(outDir, "master.wav");

  fs.writeFileSync(narrationPath, encodeStereoWav(voiceTrack, sampleRate));
  fs.writeFileSync(musicPath, encodeStereoWav(music, sampleRate));
  fs.writeFileSync(fxPath, encodeStereoWav(fx, sampleRate));
  fs.writeFileSync(masterPath, encodeStereoWav(master, sampleRate));

  return {
    sampleRate,
    durationSec,
    integratedLufs: finalMetrics.integratedLufs,
    truePeakDbtp: finalMetrics.truePeakDbtp,
    voiceToBedDb,
    stems: {
      narrationPath,
      musicPath,
      fxPath,
      masterPath,
    },
  };
}

// Finds the exact timestamp (in seconds) of the highest-energy audio transient inside [windowStartSec, windowEndSec] of a 16-bit WAV file.
export function findWavPeakTimeInWindow(wavPath: string, windowStartSec: number, windowEndSec: number): { peakTimeSec: number; peakAmplitude: number } {
  const buf = fs.readFileSync(wavPath);
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF") {
    throw new Error(`Invalid WAV file at ${wavPath}`);
  }
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const dataOffset = 44;
  const frameStride = channels * 2;
  const totalFrames = Math.floor((buf.length - dataOffset) / frameStride);

  const lo = Math.max(0, Math.floor(windowStartSec * sampleRate));
  const hi = Math.min(totalFrames - 1, Math.ceil(windowEndSec * sampleRate));
  let bestFrame = lo;
  let bestAmp = 0;

  for (let f = lo; f <= hi; f++) {
    let amp = 0;
    for (let ch = 0; ch < channels; ch++) {
      const v = Math.abs(buf.readInt16LE(dataOffset + f * frameStride + ch * 2) / 32768);
      if (v > amp) amp = v;
    }
    if (amp > bestAmp) {
      bestAmp = amp;
      bestFrame = f;
    }
  }
  return {
    peakTimeSec: Number((bestFrame / sampleRate).toFixed(4)),
    peakAmplitude: Number(bestAmp.toFixed(4)),
  };
}
