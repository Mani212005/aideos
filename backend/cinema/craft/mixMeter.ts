/**
 * File Description: Pure PCM mix meter for Cinema soundtracks: short-term window levels, narration speech activity and speech RMS, a speech duck envelope, a per-window music guard under speech, and stem level measurements in dB.
 * Inputs and outputs: Float32 mono or stereo PCM and a sample rate -> window RMS arrays, speech activity summaries, per-sample duck and guard gains, and dB levels (no I/O).
 * Used by: backend/cinema/craft/audioSynth.ts and backend/cinema/soundDesign.test.ts.
 */

/** Short-term measurement window, in seconds. */
export const MIX_WINDOW_SEC = 0.05;
/** A window counts as speech when it is within this many dB of the narration's loud (95th percentile) level. */
export const SPEECH_RANGE_DB = 30;
/** Absolute floor below which a window is never speech, in dBFS. */
export const SPEECH_FLOOR_DBFS = -55;
/** Silences shorter than this stay inside the phrase (music stays ducked), matching src/dl/audio/voiceActivity.ts. */
export const SPEECH_PHRASE_JOIN_SEC = 0.6;
/** The music starts ducking this long before speech, matching the canvas mixer. */
export const SPEECH_PRE_DUCK_SEC = 0.25;
/** Duck ramps take this long, so music never steps. */
export const DUCK_RAMP_SEC = 0.12;

/** Narration speech activity on the short-term window grid. */
export interface SpeechActivity {
  windowSamples: number;
  /** One flag per window: true where the narration is speaking. */
  active: boolean[];
  /** RMS of the narration over speech windows only (0 when there is no speech). */
  speechRms: number;
  /** Largest absolute narration sample. */
  peak: number;
}

// Converts a linear amplitude to dB, clamping silence to -120 dB.
export function toDb(linear: number): number {
  return 20 * Math.log10(Math.max(1e-6, linear));
}

// Downmixes a stereo pair to mono by averaging the channels.
export function monoOf(left: Float32Array, right: Float32Array): Float32Array {
  const out = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) out[i] = 0.5 * (left[i] + right[i]);
  return out;
}

// Computes the RMS of each consecutive short-term window of a mono signal.
export function windowRms(mono: Float32Array, windowSamples: number): Float32Array {
  const count = Math.ceil(mono.length / windowSamples);
  const out = new Float32Array(count);
  for (let w = 0; w < count; w++) {
    const start = w * windowSamples;
    const end = Math.min(mono.length, start + windowSamples);
    let sum = 0;
    for (let i = start; i < end; i++) sum += mono[i] * mono[i];
    out[w] = Math.sqrt(sum / Math.max(1, end - start));
  }
  return out;
}

// Returns the loudest short-term window RMS of a mono signal inside [startSample, endSample).
export function maxWindowRms(mono: Float32Array, sampleRate: number, startSample: number, endSample: number): number {
  const windowSamples = Math.max(1, Math.round(MIX_WINDOW_SEC * sampleRate));
  const lo = Math.max(0, Math.floor(startSample));
  const hi = Math.min(mono.length, Math.ceil(endSample));
  if (hi <= lo) return 0;
  // Only full windows count (a few samples on a waveform crest would read hot); a range shorter than one window is measured whole.
  const lastStart = Math.max(lo, hi - windowSamples);
  let best = 0;
  for (let start = lo; start <= lastStart; start += Math.max(1, windowSamples >> 1)) {
    const end = Math.min(hi, start + windowSamples);
    let sum = 0;
    for (let i = start; i < end; i++) sum += mono[i] * mono[i];
    best = Math.max(best, Math.sqrt(sum / Math.max(1, end - start)));
  }
  return best;
}

// Finds where the narration is speaking and its speech RMS, relative to its own loud level so any recording level works.
export function measureSpeech(voiceMono: Float32Array, sampleRate: number): SpeechActivity {
  const windowSamples = Math.max(1, Math.round(MIX_WINDOW_SEC * sampleRate));
  const rms = windowRms(voiceMono, windowSamples);
  const sortedDb = Array.from(rms, toDb).sort((a, b) => a - b);
  const loudDb = sortedDb.length ? sortedDb[Math.min(sortedDb.length - 1, Math.floor(sortedDb.length * 0.95))] : -120;
  const threshold = Math.max(SPEECH_FLOOR_DBFS, loudDb - SPEECH_RANGE_DB);
  const active = Array.from(rms, (value) => toDb(value) > threshold);
  let peak = 0;
  for (let i = 0; i < voiceMono.length; i++) peak = Math.max(peak, Math.abs(voiceMono[i]));
  return { windowSamples, active, speechRms: activeRms(rms, active), peak };
}

// Builds a per-sample duck envelope in [0, 1]: 1 through speech phrases (short pauses joined, pre-ducked, released after the phrase), ramped smoothly in and out.
export function speechDuckEnvelope(activity: SpeechActivity, totalSamples: number, sampleRate: number): Float32Array {
  const { windowSamples, active } = activity;
  const phrase = [...active];
  const joinWindows = Math.round(SPEECH_PHRASE_JOIN_SEC / MIX_WINDOW_SEC);
  let lastActive = -1;
  for (let w = 0; w < phrase.length; w++) {
    if (!active[w]) continue;
    if (lastActive >= 0 && w - lastActive - 1 > 0 && w - lastActive - 1 < joinWindows) {
      for (let k = lastActive + 1; k < w; k++) phrase[k] = true;
    }
    lastActive = w;
  }
  const preWindows = Math.round(SPEECH_PRE_DUCK_SEC / MIX_WINDOW_SEC);
  // The release ramp starts only once the phrase has ended, so speech never hears the music rising.
  const postWindows = Math.ceil(DUCK_RAMP_SEC / MIX_WINDOW_SEC);
  const ducked = [...phrase];
  for (let w = 0; w < phrase.length; w++) {
    if (phrase[w] && (w === 0 || !phrase[w - 1])) {
      for (let k = Math.max(0, w - preWindows); k < w; k++) ducked[k] = true;
    }
    if (phrase[w] && (w === phrase.length - 1 || !phrase[w + 1])) {
      for (let k = w + 1; k <= Math.min(phrase.length - 1, w + postWindows); k++) ducked[k] = true;
    }
  }
  const step = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) step[i] = ducked[Math.min(ducked.length - 1, Math.floor(i / windowSamples))] ? 1 : 0;
  return smoothSteps(step, sampleRate);
}

// O(N) centered sliding mean filter matching scipy.ndimage.uniform_filter1d (prefix sums; the window is cut short at both ends).
export function slidingMean(input: Float32Array, windowSize: number): Float32Array {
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

// Turns each step of a per-sample step signal into a linear ramp of DUCK_RAMP_SEC.
function smoothSteps(step: Float32Array, sampleRate: number): Float32Array {
  const half = Math.max(1, Math.round((DUCK_RAMP_SEC * sampleRate) / 2));
  return slidingMean(step, 2 * half);
}

// The RMS of per-window RMS values over the active windows only (0 when none is active).
function activeRms(rms: Float32Array, active: readonly boolean[]): number {
  let sum = 0;
  let count = 0;
  for (let w = 0; w < rms.length && w < active.length; w++) {
    if (!active[w]) continue;
    sum += rms[w] * rms[w];
    count += 1;
  }
  return count ? Math.sqrt(sum / count) : 0;
}

// Measures the RMS of a mono signal over the speech windows only (0 when there is no speech).
export function rmsOverSpeech(mono: Float32Array, activity: SpeechActivity): number {
  return activeRms(windowRms(mono, activity.windowSamples), activity.active);
}

// Measures the whole-program RMS of a stereo stem as the mean channel power, in linear amplitude.
export function stereoRms(left: Float32Array, right: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < left.length; i++) sum += 0.5 * (left[i] * left[i] + right[i] * right[i]);
  return Math.sqrt(sum / Math.max(1, left.length));
}

/** The guard compares voice and music over this span, matching the review's 400 ms music windows. */
export const MUSIC_GUARD_SPAN_SEC = 0.4;

// Builds a per-sample music gain (at most 1) that keeps music at least minGapDb under the voice in every speech span, so a swell in a library track never masks a soft word.
export function musicGuardGain(
  voiceMono: Float32Array,
  musicMono: Float32Array,
  activity: SpeechActivity,
  sampleRate: number,
  minGapDb: number,
): Float32Array {
  const { windowSamples, active } = activity;
  const voice = windowRms(voiceMono, windowSamples);
  const music = windowRms(musicMono, windowSamples);
  const span = Math.max(1, Math.round(MUSIC_GUARD_SPAN_SEC / MIX_WINDOW_SEC));
  const count = Math.min(voice.length, music.length, active.length);
  const cut = new Float32Array(count).fill(1);
  for (let w = 0; w + span <= count; w++) {
    let speaking = 0;
    let voicePower = 0;
    let musicPower = 0;
    for (let k = w; k < w + span; k++) {
      if (active[k]) speaking += 1;
      voicePower += voice[k] * voice[k];
      musicPower += music[k] * music[k];
    }
    if (speaking === 0 || musicPower <= 0) continue;
    const gapDb = 10 * Math.log10(voicePower / musicPower);
    if (gapDb >= minGapDb) continue;
    const gain = Math.pow(10, (gapDb - minGapDb) / 20);
    for (let k = w; k < w + span; k++) cut[k] = Math.min(cut[k], gain);
  }
  const step = new Float32Array(musicMono.length);
  for (let i = 0; i < step.length; i++) step[i] = cut[Math.min(count - 1, Math.floor(i / windowSamples))] ?? 1;
  // Ramp the reductions like the duck (a centered moving average), taking the lower of ramp and step so no window is left louder.
  const out = smoothSteps(step, sampleRate);
  for (let i = 0; i < step.length; i++) out[i] = Math.min(step[i], out[i]);
  return out;
}
