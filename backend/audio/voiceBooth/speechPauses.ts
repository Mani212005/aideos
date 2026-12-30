/**
 * File Description: Find where the voice really speaks, quieten everything between the phrases down to the room (breaths, rustles, clicks), and plan natural pause lengths. Word attacks and endings are always kept whole.
 * Inputs and outputs: Interleaved float PCM and optional word timings -> phrase and pause spans, a processed copy of the samples, and pause cuts in seconds. No I/O.
 * Used by: backend/audio/voiceBooth/autoTrim.ts.
 */
import { biquad, section } from "./biquad";
import { voiceLevels } from "./voiceContinuity";
import type { Span } from "./trimPlan";
import type { TranscribedWord } from "../../transcribe";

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
export function findPauses(samples: Float32Array, rate: number, channels = 1, words: Span[] = []): Span[] {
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

/** A short low-energy acoustic valley between spoken words (even shorter than a full phrase pause). */
export interface QuietValley extends Span {
  /** Exact lowest-energy time inside the valley, guaranteed outside voiced cores. */
  minAt: number;
  /** Lowest 10 ms frame level inside the valley, dBFS. */
  minDb: number;
}

/** Finds quiet acoustic valleys >= 90 ms where neither voiced low-band nor broadband energy is at speech level (long enough to exclude 40-80 ms stop-consonant closures like p/t/k). */
export function findQuietValleys(samples: Float32Array, rate: number, channels = 1): QuietValley[] {
  const voice = mono(samples, channels);
  const size = Math.round(rate * FRAME_SEC);
  const total = frameDb(voice, size);
  const levels = voiceLevels(samples, rate, channels);
  // Support both room-noise recordings and digitally silent pauses where voiceLevels sees only tone frames.
  let speechDb = levels?.speechDb ?? -120;
  let floorDb = levels?.floorDb ?? -120;
  if (!levels || speechDb - floorDb < 12) {
    const sorted = Array.from(total).sort((a, b) => a - b);
    if (!sorted.length) return [];
    speechDb = sorted[Math.floor(sorted.length * 0.9)];
    floorDb = sorted[Math.floor(sorted.length * 0.05)];
    if (speechDb - floorDb < 12) return [];
  }
  const low = frameDb(biquad(biquad(voice, section("high", 90, 0.7, rate)), section("low", 1000, 0.7, rate)), size);
  const lowCeil = Math.max(floorDb + 8, speechDb - 22);
  const totalCeil = Math.max(floorDb + 10, speechDb - 22);
  const minFrames = Math.round(0.09 / FRAME_SEC);
  const duration = voice.length / rate;
  const valleys: QuietValley[] = [];
  for (let f = 0; f < total.length; f++) {
    if (low[f] >= lowCeil || total[f] >= totalCeil) continue;
    let end = f;
    while (end < total.length && low[end] < lowCeil && total[end] < totalCeil) end++;
    if (end - f >= minFrames || f === 0 || end === total.length) {
      // Prefer an interior quiet frame at least 20 ms from both edges so cuts keep clear of word attacks and tails.
      const inset = end - f >= 6 ? 2 : 0;
      let best = f + inset;
      let bestDb = total[best];
      for (let k = f + inset; k < end - inset; k++) {
        if (total[k] < bestDb) {
          bestDb = total[k];
          best = k;
        }
      }
      valleys.push({
        start: f * FRAME_SEC,
        end: Math.min(duration, end * FRAME_SEC),
        minAt: Math.min(duration, (best + 0.5) * FRAME_SEC),
        minDb: bestDb,
      });
    }
    f = end;
  }
  return valleys.length === 1 && valleys[0].start === 0 && valleys[0].end >= duration ? [] : valleys;
}

/**
 * Aligns recognizer word boundaries to real acoustic pauses and quiet valleys (>= 90 ms):
 * - Extends phrase-final word ends outward when ASR ended early inside a spoken word (up to 0.65 s).
 * - Pulls phrase-final word ends back out of a long silence when ASR overshot into a pause.
 * - Pulls phrase-initial word starts to the true acoustic onset when ASR drifted into a pause.
 * Always keeps words strictly ordered and non-overlapping.
 */
export function alignWordsToAcousticPauses(
  words: TranscribedWord[],
  pauses: Span[],
  valleys: QuietValley[],
  duration: number,
): TranscribedWord[] {
  if (!words.length || (!pauses.length && !valleys.length)) return words;
  // Combine full pauses with non-overlapping inter-phrase valleys (>= 90 ms), sorted in time order.
  const gaps: Array<{ start: number; end: number; minAt: number }> = [
    ...pauses.map((p) => ({ start: p.start, end: p.end, minAt: (p.start + p.end) / 2 })),
    ...valleys.filter((v) => v.end - v.start >= 0.09 && !pauses.some((p) => p.start < v.end && p.end > v.start)),
  ].sort((a, b) => a.start - b.start);

  const aligned = words.map((w) => ({ ...w }));
  for (let i = 0; i < aligned.length; i++) {
    const cur = aligned[i];
    const next = aligned[i + 1];
    const curMid = (cur.start + cur.end) / 2;
    const nextMid = next ? (next.start + next.end) / 2 : duration;
    // Pick the widest measured pause/valley sitting strictly between this word's centre and the next word's centre.
    const candidates = gaps.filter((g) => g.minAt > curMid && g.minAt < nextMid && g.start - cur.end <= 0.65);
    const between = candidates.sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
    if (between) {
      const targetEnd = Math.min(duration, Math.max(cur.start + 0.02, between.start));
      if (between.start > cur.end + 0.02 || cur.end > between.start + 0.02) {
        cur.end = targetEnd;
      }
      if (next && next.start < between.end && between.end < next.end - 0.02) {
        next.start = Math.max(cur.end, between.end);
      } else if (next && next.start < cur.end) {
        next.start = cur.end;
      }
    }
    if (next && cur.end > next.start) {
      const split = Math.max(cur.start + 0.01, Math.min(next.end - 0.01, (cur.end + next.start) / 2));
      cur.end = split;
      next.start = split;
    }
  }
  return aligned;
}

/** Result of snapping proposed speech removals strictly into real acoustic pauses or quiet valleys. */
interface SnappedSpeechCuts {
  safe: Span[];
  /** Proposed cuts whose boundary fell inside voiced speech with no quiet valley nearby (never sliced automatically). */
  heldBack: Span[];
}

/**
 * Pause-Only Cut Rule: snaps every speech-removal boundary into a real measured pause or quiet valley.
 * Never allows a cut start or cut end to land inside voiced speech, cross the midpoint of a kept word,
 * or leave half of a removed word behind. Any boundary that cannot satisfy those bounds is held back
 * for human review rather than slicing mid-word or eating a short kept word.
 */
export function snapSpeechCutsToPauses(
  removed: Span[],
  pauses: Span[],
  valleys: QuietValley[],
  duration: number,
  words: TranscribedWord[] = [],
  maxReachSec = 0.28,
): SnappedSpeechCuts {
  if (!removed.length) return { safe: [], heldBack: [] };
  const safeRegions = [
    ...pauses.map((p) => ({ start: p.start, end: p.end, anchor: (p.start + p.end) / 2, isPause: true })),
    ...valleys.map((v) => ({ start: v.start, end: v.end, anchor: v.minAt, isPause: false })),
  ];

  // Finds a safe acoustic cut timestamp near `t` within [lowerBound, upperBound], or null when none exists.
  const snapPoint = (t: number, side: "start" | "end", lowerBound: number, upperBound: number): number | null => {
    if (lowerBound > upperBound) return null;
    if (side === "start" && t <= 0.03 && 0 >= lowerBound && 0 <= upperBound) return 0;
    if (side === "end" && t >= duration - 0.03 && duration >= lowerBound && duration <= upperBound) return duration;
    // Already inside a full measured pause and within word bounds: safe as-is.
    const insidePause = pauses.find((p) => t >= p.start && t <= p.end);
    if (insidePause && t >= lowerBound && t <= upperBound) return t;
    // Already inside a quiet valley: prefer its quietest interior frame when it stays inside word bounds.
    const insideValley = valleys.find((v) => t >= v.start && t <= v.end);
    if (insideValley && insideValley.minAt >= lowerBound && insideValley.minAt <= upperBound) return insideValley.minAt;
    // Otherwise pick the nearest pause or valley whose safe cut point sits inside [lowerBound, upperBound].
    let best: { dist: number; at: number } | null = null;
    for (const region of safeRegions) {
      const dist = t < region.start ? region.start - t : t > region.end ? t - region.end : 0;
      if (dist > maxReachSec) continue;
      const at = region.isPause
        ? (side === "start" ? Math.max(region.start, region.end - 0.02) : Math.min(region.end, region.start + 0.02))
        : region.anchor;
      if (at < lowerBound || at > upperBound) continue;
      if (!best || dist < best.dist) best = { dist, at };
    }
    return best ? best.at : null;
  };

  const safe: Span[] = [];
  const heldBack: Span[] = [];
  for (const span of removed) {
    // Word-midpoint guards: a snap may never cross over a kept word ("so", "not", "ten") or leave half a removed word behind.
    let keptBeforeMid = 0;
    let keptAfterMid = duration;
    let firstRemovedMid: number | null = null;
    let lastRemovedMid: number | null = null;
    for (const w of words) {
      const mid = (w.start + w.end) / 2;
      if (mid < span.start) keptBeforeMid = Math.max(keptBeforeMid, mid + 0.005);
      else if (mid > span.end) keptAfterMid = Math.min(keptAfterMid, mid - 0.005);
      else {
        if (firstRemovedMid === null) firstRemovedMid = mid;
        lastRemovedMid = mid;
      }
    }
    const startUpper = firstRemovedMid !== null ? firstRemovedMid : span.end - 0.04;
    const endLower = lastRemovedMid !== null ? lastRemovedMid : span.start + 0.04;
    const start = snapPoint(span.start, "start", keptBeforeMid, startUpper);
    const end = snapPoint(span.end, "end", Math.max(endLower, (start ?? span.start) + 0.04), keptAfterMid);
    if (start !== null && end !== null && end > start + 0.04) {
      safe.push({ start, end });
    } else {
      heldBack.push(span);
    }
  }
  return { safe, heldBack };
}

// Natural length of one pause: longest after a sentence, shorter after a comma, shortest inside a phrase. Without words, only the recorded length can tell.
export function pauseLength(pause: Span, words: Span[] & { word?: string }[]): number {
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
  pauses: Span[], removed: Span[], words: Span[] & { word?: string }[], duration: number, crossfadeSec: number,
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
