/**
 * File Description: Cinema soundtrack mixer: places library music (or silence when no cached track fits), layers recorded foley effect events leveled under the voice and never below what the export gate hears (above 150 Hz, in its window around the event, against the voice at that instant), ducks music under speech, masters to ITU-R BS.1770-4 LUFS, measures mix telemetry, and writes stem WAVs. Never synthesizes audio in code.
 * Inputs and outputs: ResolvedCinemaTimeline, narration PCM and decoded library assets (loaded from the audio cache when not passed) -> narration.wav, music.wav, fx.wav, master.wav and measured loudness, mix, effect telemetry and warnings for every missing sound and every effect the peak cap keeps from being heard.
 * Used by: backend/cinema/runner.ts, backend/preview/cinemaPreview.ts, backend/cinema/audioSynth.test.ts, backend/cinema/cinema.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { THRESHOLDS } from "../../review/thresholds";
import { GATE_RULES } from "../../exportGate/rules";
import { encodeWav } from "../../pcm";
import type { ResolvedCinemaTimeline } from "../cues";
import {
  CINEMA_EFFECT_MAX_PREROLL_SEC,
  CINEMA_EFFECT_PLAY_MAX_SEC,
  type CinemaEffectEvent,
  type CinemaMusicDecision,
} from "../soundDesign";
import { EFFECT_ONSET_SHARE } from "../../audioLibrary/musicProfile";
import { loadCinemaSoundAssets, type CinemaSoundAssets } from "./libraryAudio";
import {
  maxWindowRms,
  measureSpeech,
  monoOf,
  musicGuardGain,
  rmsOverSpeech,
  slidingMean,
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
  /** The music that played: a library track with its identity, or none when no cached track fit. */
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
  | { source: "none"; reason: string };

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
  /** Every recorded sound the event plays, with its real start time after alignment. */
  sounds: CinemaEffectSound[];
}

/** One sound inside an effect event: a recorded library effect (automatic, or an authored foley cue) and when it starts on the film clock. */
export interface CinemaEffectSound {
  layer: string;
  source: "library" | "authored";
  origin: "recorded";
  startSec: number;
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
  const shelf: BiquadCoeffs = {
    b0: 1.53512485958697,
    b1: -2.69169618940638,
    b2: 1.19839281085285,
    a1: -1.69065929318241,
    a2: 0.73248077421585,
  };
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

/** Seconds an effect event window opens before its visual event (covers peak-aligned pre-roll). */
const EFFECT_WINDOW_PRE_SEC = 0.8;
/** Seconds an effect event window stays open after its visual event (covers trimmed library tails). */
const EFFECT_WINDOW_POST_SEC = 2.6;
/** Fade at the end of every effect window, so a tail still sounding there never ends in a click. */
const EFFECT_WINDOW_FADE_SEC = 0.05;
/**
 * An effect never peaks more than this many dB over the narration's speech RMS. Recorded foley transients (latches, clicks,
 * paper) carry a 17 to 25 dB crest factor; tying the cap to speech RMS rather than to the narration's own peak keeps them
 * audible whatever the narration's crest, while the master limiter still holds the true-peak ceiling.
 */
const EFFECT_PEAK_MAX_DB = 12;
const EFFECT_MEASURE_PRE_SEC = GATE_RULES.sound.leadSec;
const EFFECT_MEASURE_POST_SEC = GATE_RULES.sound.lagSec;
const EFFECT_LEVEL_HIGHPASS_HZ = GATE_RULES.sound.highpassHz;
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

// Renders one layered recorded-foley effect event onto the fx stem.
function renderEffectEvent(
  fx: StereoTrack,
  event: CinemaEffectEvent,
  context: {
    timeline: ResolvedCinemaTimeline;
    clips: ReadonlyMap<string, StereoTrack>;
    referenceRms: number;
    voiceHp: Float32Array;
  },
): { sounds: CinemaEffectSound[]; warning?: string } {
  const { timeline, clips, referenceRms, voiceHp } = context;
  const sampleRate = timeline.sampleRate;
  const windowStartSec = event.timeSec - EFFECT_WINDOW_PRE_SEC;
  const windowLen = Math.round((EFFECT_WINDOW_PRE_SEC + EFFECT_WINDOW_POST_SEC) * sampleRate);
  const eventLocalSec = EFFECT_WINDOW_PRE_SEC;
  const sum: StereoTrack = { left: new Float32Array(windowLen), right: new Float32Array(windowLen) };
  const sounds: CinemaEffectSound[] = [];

  for (const layer of event.layers) {
    const local: StereoTrack = { left: new Float32Array(windowLen), right: new Float32Array(windowLen) };
    const clip = clips.get(layer.item);
    if (!clip) throw new Error(`Effect event "${event.id}" needs library item "${layer.item}", which was not decoded.`);
    const startLocal = renderLibraryLayer(local, clip, eventLocalSec, layer.align, layer.pan, sampleRate);
    sounds.push({
      layer: layer.cueId ? `${layer.cueId} (${layer.item})` : layer.item,
      source: layer.cueId ? "authored" : "library",
      origin: "recorded",
      startSec: Number(Math.max(0, windowStartSec + startLocal).toFixed(4)),
    });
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
  const sumHp = applyBiquad(monoOf(sum.left, sum.right), highpassCoeffs(EFFECT_LEVEL_HIGHPASS_HZ, sampleRate));
  const level = maxWindowRms(
    sumHp,
    sampleRate,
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

// Places library music (or leaves music silent), lays every recorded foley effect event under the voice, ducks music under speech, masters to LUFS and writes the stems.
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
  const musicDecision = assets.music;
  const effectPlan = assets.effects;
  const clips = assets.clips;

  const music: StereoTrack = { left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) };
  const fx: StereoTrack = { left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) };
  const voiceTrack: StereoTrack = { left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) };

  const resampledVoice = resampleMono(narrationMono, narrationSampleRate, sampleRate);
  const voiceRaw = new Float32Array(totalSamples);
  voiceRaw.set(resampledVoice.subarray(0, Math.min(totalSamples, resampledVoice.length)));
  const voiceFiltered = bandpassFilter(voiceRaw, 77, 11200, sampleRate);
  for (let i = 0; i < totalSamples; i++) {
    voiceTrack.left[i] = voiceFiltered[i];
    voiceTrack.right[i] = voiceFiltered[i];
  }
  const speech = measureSpeech(voiceFiltered, sampleRate);
  const referenceRms = speech.speechRms > 0 ? speech.speechRms : 0.1;

  // 1. Music: the chosen library track, or silence when no cached library track is available.
  if (musicDecision.source === "library") {
    const clip = assets.musicClip;
    if (!clip) throw new Error(`Library music "${musicDecision.item.id}" was chosen but not decoded.`);
    placeLibraryMusic(music, clip, musicDecision.choice.offsetSec, musicDecision.choice.gainDb, sampleRate);
  }

  // 2. Every layered recorded-foley effect event.
  const voiceHp = applyBiquad(voiceFiltered, highpassCoeffs(EFFECT_LEVEL_HIGHPASS_HZ, sampleRate));
  const soundsByEvent = new Map<string, CinemaEffectSound[]>();
  const levelWarnings: string[] = [];
  for (const event of effectPlan) {
    const rendered = renderEffectEvent(fx, event, { timeline, clips, referenceRms, voiceHp });
    soundsByEvent.set(event.id, rendered.sounds);
    if (rendered.warning) levelWarnings.push(rendered.warning);
  }

  // 3. Music ducks under speech phrases and rises in gaps; silent when no library track played.
  const fadeOutSamples = Math.min(totalSamples, Math.round(0.45 * sampleRate));
  if (musicDecision.source === "library") {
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
    for (let i = 0; i < totalSamples; i++) {
      music.left[i] *= musicLevel;
      music.right[i] *= musicLevel;
    }
    const guard = musicGuardGain(voiceFiltered, monoOf(music.left, music.right), speech, sampleRate, THRESHOLDS.loudness.musicUnderVoiceMinDb + MUSIC_GUARD_MARGIN_DB);
    for (let i = 0; i < totalSamples; i++) {
      const tailFade = i >= totalSamples - fadeOutSamples ? (totalSamples - 1 - i) / Math.max(1, fadeOutSamples) : 1;
      music.left[i] *= guard[i] * tailFade;
      music.right[i] *= guard[i] * tailFade;
    }
  }
  for (let i = totalSamples - fadeOutSamples; i < totalSamples; i++) {
    const tailFade = (totalSamples - 1 - i) / Math.max(1, fadeOutSamples);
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
  const voiceRmsSq = Math.pow(stereoRms(voiceFiltered, voiceFiltered) * gainLin, 2);
  const bedLeft = new Float32Array(totalSamples);
  const bedRight = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    bedLeft[i] = music.left[i] + fx.left[i];
    bedRight[i] = music.right[i] + fx.right[i];
  }
  const bedRmsSq = Math.pow(stereoRms(bedLeft, bedRight), 2);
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
  if (decision.source === "none") return { source: "none", reason: decision.reason };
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
      layers: event.layers.map((layer) => `library:${layer.item}`),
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
