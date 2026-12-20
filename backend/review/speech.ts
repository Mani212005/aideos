/**
 * File Description: Pure facts about the narration for `aideos review`.
 * Loads word timings (an aideos voiceover_words.json, a plain `{words}` list or a bare array) or a
 * plain narration text, and derives pace, dead air, which moments are narrated, whether a cut lands
 * inside a spoken word, how far cues sit from word starts compared with chance, whether caption
 * text matches what is said, and the frame a cue phrase lands on inside one shot. No I/O besides
 * reading the file named by the caller.
 * Inputs and outputs: voiceover words or script text -> SpeechFacts on pace, dead air, cut alignment and cue frames.
 * Used by: backend/review/review.ts, backend/review/criteria.ts, backend/review/stageTruth.ts.
 */

import fs from "node:fs";
import type { ReviewWord } from "./types";
export {
  isSentenceEndingWord,
  sentenceSpansFromWords,
  detectInSentenceWordGaps,
  detectInSentenceSilences,
  type InSentenceGap,
  type SentenceSpan,
} from "../narrationFlow";

/** Narration as the review got it: timed words, or only text. */
export interface Narration {
  /** Timed words in order; empty when only text was given. */
  words: ReviewWord[];
  /** The narration as plain text (always present). */
  text: string;
  timed: boolean;
}

// Lowercases and strips everything but letters and digits so spoken and written forms compare equal.
export function normalizeWord(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Reads narration from a JSON word list (several shapes accepted) or a plain text file.
export function loadNarration(file: string): Narration {
  const raw = fs.readFileSync(file, "utf8");
  if (/\.json$/i.test(file)) {
    const data = JSON.parse(raw) as unknown;
    // A script with scenes ({scenes: [{text}]}, text may carry {written|spoken} pronunciations) is narration without timings.
    const scenes = (data as { scenes?: Array<{ text?: unknown }> }).scenes;
    if (!Array.isArray(data) && Array.isArray(scenes)) {
      return { words: [], text: scenes.map((sc) => String(sc.text ?? "")).join(" ").replace(/\{([^|}]*)\|([^}]*)\}/g, "$1 $2"), timed: false };
    }
    const list = Array.isArray(data) ? data : (data as { words?: unknown }).words;
    if (!Array.isArray(list)) throw new Error(`${file}: expected a word list ({"words": [...]}) with word, start and end per entry`);
    const words: ReviewWord[] = list.map((w, i) => {
      const e = w as { word?: string; punctuated_word?: string; start?: number; end?: number; startSec?: number; endSec?: number };
      const start = e.start ?? e.startSec;
      const end = e.end ?? e.endSec;
      const word = e.punctuated_word ?? e.word;
      if (typeof word !== "string" || typeof start !== "number" || typeof end !== "number") throw new Error(`${file}: word ${i} needs word, start and end`);
      return { word, start, end };
    });
    return { words, text: words.map((w) => w.word).join(" "), timed: true };
  }
  return { words: [], text: raw, timed: false };
}

// Words per minute over the span from the first word's start to the last word's end.
export function wordsPerMinute(words: ReviewWord[]): number | null {
  if (words.length < 2) return null;
  const span = words[words.length - 1].end - words[0].start;
  return span > 0 ? (words.length / span) * 60 : null;
}

/** A pause between two spoken words. */
export interface Gap {
  start: number;
  end: number;
}

// Pauses between consecutive words longer than `minSec`.
export function pauses(words: ReviewWord[], minSec: number): Gap[] {
  const out: Gap[] = [];
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].start - words[i - 1].end;
    if (gap > minSec) out.push({ start: words[i - 1].end, end: words[i].start });
  }
  return out;
}

// Lists the times that cut through a spoken word by more than `tolSec` on both sides.
export function cutsThroughWords(words: ReviewWord[], times: number[], tolSec: number): Array<{ t: number; word: string }> {
  const out: Array<{ t: number; word: string }> = [];
  for (const t of times) {
    const w = words.find((x) => t > x.start + tolSec && t < x.end - tolSec);
    if (w) out.push({ t, word: w.word });
  }
  return out;
}

// Share of the given times that sit within `tolSec` of a word's start (where a cue aimed at a word lands).
export function shareNearWordStarts(words: ReviewWord[], times: number[], tolSec: number): number {
  if (times.length === 0) return 0;
  const near = (t: number) => words.some((w) => Math.abs(w.start - t) <= tolSec);
  return times.filter(near).length / times.length;
}

// The share of evenly spaced moments across the narration that sit near a word start by chance alone.
export function chanceNearWordStarts(words: ReviewWord[], tolSec: number): number {
  if (words.length < 2) return 0;
  const from = words[0].start;
  const to = words[words.length - 1].end;
  const n = 2000;
  const times = Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 0.5)) / n);
  return shareNearWordStarts(words, times, tolSec);
}

// Share of caption tokens found among the narration's words (within `windowSec` of `t` when timed), supporting spoken/digit number equivalence.
export function captionMatch(caption: string, narration: Narration, t: number, windowSec = 4): number | null {
  const rawTokens = caption.split(/\s+/).filter(Boolean);
  const tokens = rawTokens
    .map((raw) => ({ raw, norm: normalizeWord(raw) }))
    .filter((tok) => tok.norm.length > 1 || /^\d$/.test(tok.norm));
  if (tokens.length === 0) return null;
  const windowText = narration.timed
    ? narration.words.filter((w) => w.end >= t - windowSec && w.start <= t + windowSec).map((w) => w.word).join(" ")
    : narration.text;
  const have = new Set(windowText.split(/\s+/).map(normalizeWord).filter(Boolean));
  const spokenNums = new Set(spokenNumericValues(windowText));
  const matched = tokens.filter((tok) => {
    if (have.has(tok.norm)) return true;
    const num = parseCaptionNumericValue(tok.raw);
    return num !== null && spokenNums.has(num);
  }).length;
  return matched / tokens.length;
}

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 };
const YEAR_PREFIXES: Record<string, number> = { seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
const YEAR_PHRASE = /\b(seventeen|eighteen|nineteen|twenty)\s+(?:(ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)|(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\s-]+(one|two|three|four|five|six|seven|eight|nine))?)\b(?!\s+(?:thousand|million|billion|trillion)\b)/gi;

// Every number in a piece of narration, written as digits or spoken ("seven hundred sixty eight" -> 768, "a hundred million" -> 1e8).
export function spokenNumbers(text: string): number[] {
  const out: number[] = [];
  const yearText = text.replace(YEAR_PHRASE, (_match, prefix: string, unit: string | undefined, tens: string | undefined, remainder: string | undefined) => {
    const tail = unit ? UNITS[unit.toLowerCase()] : tens ? TENS[tens.toLowerCase()] + (remainder ? UNITS[remainder.toLowerCase()] : 0) : 0;
    out.push(YEAR_PREFIXES[prefix.toLowerCase()] * 100 + tail);
    return " ";
  });
  for (const m of yearText.matchAll(/\d[\d,]*(?:\.\d+)?/g)) out.push(Number(m[0].replace(/,/g, "")));
  const tokens = yearText.toLowerCase().replace(/[^a-z\s-]/g, " ").replace(/-/g, " ").split(/\s+/).filter(Boolean);
  let total = 0;
  let current = 0;
  let inNumber = false;
  const flush = () => {
    if (inNumber) out.push(total + current);
    total = 0;
    current = 0;
    inNumber = false;
  };
  tokens.forEach((tok, i) => {
    if (tok in UNITS) {
      current += UNITS[tok];
      inNumber = true;
    } else if (tok in TENS) {
      current += TENS[tok];
      inNumber = true;
    } else if (tok === "hundred") {
      current = (current || 1) * 100;
      inNumber = true;
    } else if (tok in SCALES) {
      total += (current || 1) * SCALES[tok];
      current = 0;
      inNumber = true;
    } else if (tok === "and" && inNumber && tokens[i + 1] && (tokens[i + 1] in UNITS || tokens[i + 1] in TENS)) {
      // "a hundred and twelve": the connector continues the number.
    } else if (tok === "a" && !inNumber && (tokens[i + 1] === "hundred" || tokens[i + 1] === "thousand" || tokens[i + 1] === "million" || tokens[i + 1] === "billion")) {
      // "a hundred million": the article stands for one.
    } else flush();
  });
  flush();
  return out;
}

const DIGIT_WORDS: Record<string, string> = {
  zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
};

// Parses a formatted numeric caption token such as "65,536", "0.39%", or "4,096" into a finite number, or null.
export function parseCaptionNumericValue(token: string): number | null {
  const cleaned = token.trim().replace(/^[^0-9.-]+|[^0-9%]+$/g, "").replace(/%$/, "").replace(/,/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

// Extracts both integer and spoken decimal values (such as "zero point three nine" -> 0.39) from narration text.
export function spokenNumericValues(text: string): number[] {
  const values = spokenNumbers(text);
  const wordNum = "zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred";
  const decimalRe = new RegExp(`\\b((?:${wordNum})(?:[\\s-]+(?:${wordNum}))*)\\s+point\\s+((?:${wordNum})(?:[\\s-]+(?:${wordNum}))*)\\b`, "gi");
  for (const m of text.matchAll(decimalRe)) {
    const whole = spokenNumbers(m[1])[0];
    const fracTokens = m[2].toLowerCase().split(/[\s-]+/).filter(Boolean);
    if (whole === undefined || fracTokens.length === 0) continue;
    let frac: number | null = null;
    if (fracTokens.every((tok) => tok in DIGIT_WORDS)) {
      frac = Number(`0.${fracTokens.map((tok) => DIGIT_WORDS[tok]).join("")}`);
    } else {
      const card = spokenNumbers(m[2])[0];
      if (card !== undefined) frac = card / 10 ** String(Math.abs(card)).length;
    }
    if (frac !== null && Number.isFinite(frac)) {
      values.push(Math.round((whole + frac) * 1e6) / 1e6);
    }
  }
  return values;
}

// Finds the film frame a spoken phrase starts or ends on among the words that start inside one shot, as design build resolves a word cue.
export function phraseFrame(narration: Narration | null, phrase: string, edge: "start" | "end", range: { startSec: number; endSec: number }, fps: number): number | null {
  if (!narration?.timed) return null;
  const want = phrase.split(/\s+/).map(normalizeWord).filter(Boolean);
  if (!want.length) return null;
  const words = narration.words.filter((w) => w.start >= range.startSec - 1e-6 && w.start < range.endSec - 1e-6);
  for (let index = 0; index <= words.length - want.length; index++) {
    if (want.every((word, offset) => normalizeWord(words[index + offset].word) === word)) {
      return Math.round((edge === "start" ? words[index].start : words[index + want.length - 1].end) * fps);
    }
  }
  return null;
}
