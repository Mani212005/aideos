/**
 * File Description: Find where the voice really speaks, quieten everything between the phrases down to the room (breaths, rustles, clicks), and plan natural pause lengths. Word attacks and endings are always kept whole.
 * Inputs and outputs: Interleaved float PCM and optional word timings -> phrase and pause spans, a processed copy of the samples, and pause cuts in seconds. No I/O.
 * Used by: backend/audio/voiceBooth/autoTrim.ts.
 */
import { voiceLevels, type TimedWord } from "./voiceContinuity";
import type { Span } from "./trimPlan";

const FRAME_SEC = 0.01;

/** Thresholds of the phrase finder, in dB under the speech level and seconds. */
const PHRASE_RULES = {
  /** A voiced core has low-band (90 to 1000 Hz) energy at least this close to the speech level. */
  coreBelowSpeechDb: 24,
  /** Shorter cores are clicks and mouth noises, not syllables. */
  minCoreSec: 0.05,
  /** Consonants around a core belong to the word while they stay this close to the speech level. */
  edgeBelowSpeechDb: 38,
  /** Further out than closeSec only a real "s" or "sh" still belongs to the word; a breath right beside a word is weaker than this. */
  farEdgeBelowSpeechDb: 29,
  closeSec: 0.13,
  /** Furthest a word can start before its first voiced sound, and ring on after its last one. */
  leadSec: 0.22,
  tailSec: 0.36,
  /** Extra untouched audio on both sides, so an attack or a room tail is never clipped. */
  leadPadSec: 0.05,
  tailPadSec: 0.08,
  /** A phrase that never comes this close to the speech level is weak, and dropped when it stands alone by this many seconds. */
  strongBelowSpeechDb: 15,
  islandSec: 0.3,
  /** A sound this short, this far from every phrase and not at full voice is a recording beep or a knock, whatever the recognizer called it. */
  loneSec: 1,
  loneMaxSec: 0.45,
  loneBelowSpeechDb: 8,
  /** A shorter silence is a stop consonant or a word gap, never a pause. */
  minPauseSec: 0.12,
};

/** Furthest a pause is turned down, and the level under the speech where turning down stops: a pause stays a quiet room, never dead silence. The owner chose these softer pauses by ear on 2026-12-25. */
const MAX_HUSH_DB = 18;
const PAUSE_BELOW_SPEECH_DB = 45;
const HUSH_RAMP_SEC = 0.06;

/** Natural pause lengths in seconds. The untouched audio around each word (about 0.13 s) and its fading tail come on top, so a sentence break sounds like half a second. */
export const PAUSE_SEC = { sentence: 0.38, clause: 0.24, phrase: 0.14, unknownLong: 0.3 };

// Filters one channel with a single biquad section.
export function biquad(input: Float32Array, [b0, b1, b2, a1, a2]: number[]): Float32Array {
  const out = new Float32Array(input.length);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    out[i] = y;
  }
  return out;
}

// Normalized band-pass, low-pass or high-pass section with the usual audio cookbook formulas.
export function section(kind: "band" | "low" | "high", hz: number, q: number, rate: number): number[] {
  const w = (2 * Math.PI * Math.min(hz, rate * 0.45)) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b = kind === "band" ? [alpha, 0, -alpha]
    : kind === "low" ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2] : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  return [...b, -2 * cos, 1 - alpha].map((x) => x / a0);
}

// Mixes interleaved channels to mono, so one decision covers every channel.
function mono(samples: Float32Array, channels: number): Float32Array {
  if (channels === 1) return samples;
  const out = new Float32Array(samples.length / channels);
  for (let i = 0; i < out.length; i++) for (let c = 0; c < channels; c++) out[i] += samples[i * channels + c] / channels;
  return out;
}

// Level of every 10 ms frame in dBFS.
function frameDb(samples: Float32Array, size: number): Float32Array {
  const out = new Float32Array(Math.ceil(samples.length / size));
  for (let f = 0; f < out.length; f++) {
    const end = Math.min(samples.length, (f + 1) * size);
    let sum = 0;
    for (let i = f * size; i < end; i++) sum += samples[i] * samples[i];
    out[f] = 10 * Math.log10(sum / (end - f * size) + 1e-12);
  }
  return out;
}

// Finds the pauses between spoken phrases. A pause may hold breaths, rustles and clicks; it never holds part of a word.
// Word timings, when there are any, protect a very quiet word from being taken for a rustle.
export function findPauses(samples: Float32Array, rate: number, channels = 1, words: TimedWord[] = []): Span[] {
  const levels = voiceLevels(samples, rate, channels);
  if (!levels || levels.speechDb - levels.floorDb < 15) return [];
  const voice = mono(samples, channels);
  const size = Math.round(rate * FRAME_SEC);
  const total = frameDb(voice, size);
  const low = frameDb(biquad(biquad(voice, section("high", 90, 0.7, rate)), section("low", 1000, 0.7, rate)), size);
  const frames = (sec: number) => Math.round(sec / FRAME_SEC);
  const speech = new Uint8Array(total.length);
  const phrases: { from: number; to: number; strong: boolean; coreSec: number; peakDb: number }[] = [];
  const edge = Math.max(levels.floorDb + 6, levels.speechDb - PHRASE_RULES.edgeBelowSpeechDb);
  const farEdge = Math.max(edge, levels.speechDb - PHRASE_RULES.farEdgeBelowSpeechDb);
  const close = frames(PHRASE_RULES.closeSec);
  for (let f = 0; f < total.length; f++) {
    if (low[f] < levels.speechDb - PHRASE_RULES.coreBelowSpeechDb) continue;
    let end = f;
    while (end < total.length && low[end] >= levels.speechDb - PHRASE_RULES.coreBelowSpeechDb) end++;
    if (end - f >= frames(PHRASE_RULES.minCoreSec)) {
      // Walk outwards over consonants, bridging the short closure of a stop such as "t" or "p".
      let from = f;
      for (let i = f - 1; i >= Math.max(0, f - frames(PHRASE_RULES.leadSec)); i--) if (total[i] >= (f - i > close ? farEdge : edge)) from = i; else if (from - i > 6) break;
      let to = end;
      for (let i = end; i < Math.min(total.length, end + frames(PHRASE_RULES.tailSec)); i++) if (total[i] >= (i - end >= close ? farEdge : edge)) to = i + 1; else if (i - to > 8) break;
      const strong = low.subarray(f, end).filter((db) => db >= levels.speechDb - PHRASE_RULES.strongBelowSpeechDb).length >= 3;
      phrases.push({
        from: Math.max(0, from - frames(PHRASE_RULES.leadPadSec)), to: Math.min(total.length, to + frames(PHRASE_RULES.tailPadSec)), strong,
        coreSec: (end - f) * FRAME_SEC, peakDb: low.subarray(f, end).reduce((top, db) => Math.max(top, db), -120),
      });
    }
    f = end;
  }
  // A weak sound far from any real syllable is a gust, a chair or a mouth noise. Close to speech it may be a quiet word ending, so it stays.
  const near = frames(PHRASE_RULES.islandSec);
  const far = frames(PHRASE_RULES.loneSec);
  phrases.forEach((item) => {
    const company = phrases.some((other) => other !== item && other.coreSec > PHRASE_RULES.loneMaxSec / 3
      && other.from < item.to + far && other.to > item.from - far);
    if (!company && item.coreSec <= PHRASE_RULES.loneMaxSec && item.peakDb < levels.speechDb - PHRASE_RULES.loneBelowSpeechDb) return;
    const spoken = item.strong || phrases.some((other) => other.strong && other.from < item.to + near && other.to > item.from - near)
      || words.some((word) => (word.start + word.end) / 2 > item.from * FRAME_SEC && (word.start + word.end) / 2 < item.to * FRAME_SEC);
    if (spoken) speech.fill(1, item.from, item.to);
  });
  const pauses: Span[] = [];
  const duration = voice.length / rate;
  for (let f = 0; f < speech.length; f++) {
    if (speech[f]) continue;
    let end = f;
    while (end < speech.length && !speech[end]) end++;
    if (end - f >= frames(PHRASE_RULES.minPauseSec) || f === 0 || end === speech.length) {
      pauses.push({ start: f * FRAME_SEC, end: Math.min(duration, end * FRAME_SEC) });
    }
    f = end;
  }
  // One pause over the whole file means no phrase was found: leave the take alone.
  return pauses.length === 1 && pauses[0].start === 0 && pauses[0].end >= duration ? [] : pauses;
}

// Turns every pause down to the room floor with smooth ramps. Gain is never above 1, and nothing outside a pause changes.
// Before denoising the room under the words is still there, so pauses stop at that level. Once the voice is denoised they go down to one steady quiet level.
export function hushPauses(
  samples: Float32Array, rate: number, channels: number, pauses: Span[], denoised = false,
): { samples: Float32Array; hushed: number; maxReductionDb: number } {
  const out = new Float32Array(samples);
  const levels = voiceLevels(samples, rate, channels);
  if (!levels) return { samples: out, hushed: 0, maxReductionDb: 0 };
  const size = Math.round(rate * FRAME_SEC);
  const db = frameDb(mono(samples, channels), size);
  const target = Math.max(denoised ? -120 : levels.floorDb + 3, levels.speechDb - PAUSE_BELOW_SPEECH_DB);
  const length = samples.length / channels;
  const ramp = Math.round(HUSH_RAMP_SEC * rate);
  let hushed = 0;
  let maxReductionDb = 0;
  for (const pause of pauses) {
    const from = Math.round(pause.start / FRAME_SEC);
    const to = Math.min(db.length, Math.round(pause.end / FRAME_SEC));
    if (to <= from) continue;
    // Each frame is cut by its loudest neighbour within 50 ms, so a click or gust is covered before it starts.
    const cut = new Float32Array(to - from);
    let deepest = 0;
    for (let f = from; f < to; f++) {
      let loudest = -120;
      for (let k = Math.max(from, f - 5); k < Math.min(to, f + 6); k++) loudest = Math.max(loudest, db[k]);
      cut[f - from] = Math.min(MAX_HUSH_DB, Math.max(0, loudest - target));
      deepest = Math.max(deepest, cut[f - from]);
    }
    if (deepest < 1) continue;
    hushed++;
    maxReductionDb = Math.max(maxReductionDb, deepest);
    const start = from * size;
    const end = Math.min(length, to * size);
    for (let i = start; i < end; i++) {
      const at = (i - start) / size - 0.5;
      const a = Math.max(0, Math.min(cut.length - 1, Math.floor(at)));
      const b = Math.min(cut.length - 1, a + 1);
      const mix = Math.max(0, Math.min(1, at - a));
      const near = Math.min(start === 0 ? ramp : i - start, end === length ? ramp : end - 1 - i, ramp) / ramp;
      const gain = 10 ** (-((cut[a] * (1 - mix) + cut[b] * mix) * (0.5 - 0.5 * Math.cos(Math.PI * near))) / 20);
      for (let c = 0; c < channels; c++) out[i * channels + c] *= gain;
    }
  }
  return { samples: out, hushed, maxReductionDb };
}

// Natural length of one pause: longest after a sentence, shorter after a comma, shortest inside a phrase. Without words, only the recorded length can tell.
export function pauseLength(pause: Span, words: TimedWord[] & { word?: string }[]): number {
  const middle = (pause.start + pause.end) / 2;
  let before: { word?: string } | undefined;
  for (const item of words) {
    if ((item.start + item.end) / 2 > middle) break;
    before = item;
  }
  if (!before?.word) return pause.end - pause.start > 0.9 ? PAUSE_SEC.unknownLong : PAUSE_SEC.phrase + 0.06;
  if (/[.!?]["')\]]*$/.test(before.word)) return PAUSE_SEC.sentence;
  return /[,;:-]["')\]]*$/.test(before.word) ? PAUSE_SEC.clause : PAUSE_SEC.phrase;
}

// Cuts that bring each long pause to its natural length and take out removed speech (fillers, restarts) together with the pauses around it. A cut starts and ends inside a pause wherever there is one, so the words around it keep their full attack and ending.
export function pauseCuts(
  pauses: Span[], removed: Span[], words: TimedWord[] & { word?: string }[], duration: number, crossfadeSec: number,
): Span[] {
  const spans = [...pauses, ...removed].sort((a, b) => a.start - b.start);
  const cuts: Span[] = [];
  for (let i = 0; i < spans.length;) {
    // Recognizer times are loose, so a removed word joins a pause that starts or ends within 100 ms of it.
    const group = { ...spans[i] };
    let next = i + 1;
    while (next < spans.length && spans[next].start <= group.end + (removed.length ? 0.1 : 0)) {
      group.end = Math.max(group.end, spans[next].end);
      next++;
    }
    const gone = removed.filter((item) => item.start < group.end && item.end > group.start);
    i = next;
    const left = gone.length ? Math.max(0, gone[0].start - group.start) : group.end - group.start;
    const right = gone.length ? Math.max(0, group.end - gone[gone.length - 1].end) : left;
    const atStart = group.start <= 0;
    const atEnd = group.end >= duration;
    // The take starts and ends with a short stretch of room instead of the recorded wait.
    const keep = atStart ? 0.12 : atEnd ? 0.3 : pauseLength(group, words) + crossfadeSec;
    if (!gone.length && group.end - group.start <= keep + 0.04) continue;
    const head = atStart ? 0 : Math.min(left, atEnd ? keep : keep * 0.55);
    const tail = atEnd ? 0 : Math.min(right, keep - head);
    if (group.end - tail > group.start + head) cuts.push({ start: group.start + head, end: group.end - tail });
  }
  return cuts;
}
