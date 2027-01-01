/**
 * File Description: Plan conservative sample-aligned edits for a spoken recording.
 * Inputs and outputs: Transcript, silence windows and script hints -> source and preview ranges in seconds.
 * Used by: Voice Booth autoTrim and offline tests.
 */
import { z } from "zod";
import { detectFillers } from "../../editContext/detectFillers";
import { asDigits, likeness } from "../../narrationLines";
import type { TranscribedWord } from "../../transcribe";

import type { VoiceBackend } from "./neuralEnhance";
import type { ToneReport } from "./voiceTone";
import { pauseCuts, snapSpeechCutsToPauses, type QuietValley } from "./speechPauses";
import type { ContinuityReport } from "./voiceContinuity";
import { falseStarts } from "./falseStarts";

/** What a clean-up does, in this order; the Booth shows it while the owner waits. */
export const CLEANUP_STEPS = ["words", "cuts", "sound", "check"] as const;
export type CleanupStep = (typeof CLEANUP_STEPS)[number];

export const RATE = 48000;
const FADE = 1200;
const span = z.object({ start: z.number().finite().nonnegative(), end: z.number().finite().positive() });
const word = span.extend({ word: z.string().trim().min(1), confidence: z.number().min(0).max(1).optional() });
const segment = span.extend({ text: z.string().trim().min(1), words: z.array(word).optional() });
export const transcriptSchema = z.union([z.array(word), z.object({ words: z.array(word) }),
  z.object({ segments: z.array(segment) }), z.array(segment)]);
export type Transcript = z.input<typeof transcriptSchema>;
export type Span = z.infer<typeof span>;
export interface KeptSegment extends Span {
  outputStart: number;
  outputEnd: number;
  crossfadeSec: number;
}
/** One cut decision produced by the acoustic planner, kept reversible for the Studio and ear-check. */
interface CutDecision extends Span {
  kind: "pause" | "retake" | "filler";
  text: string;
  /** The later reading this try appears to repeat, when flagged or cut as a retake so a person sees both lines together. */
  keptText?: string;
  /** True when the cut was NOT auto-removed (e.g. near-identical retake with word differences or fused boundary) and waits for the person's ear. */
  flagged?: boolean;
  reason: string;
}

export interface TrimReport {
  polishBackend?: VoiceBackend;
  /** Cleanup strength the FFmpeg polish chose from the measured room (absent for neural polish or no polish). */
  polishStrength?: "quiet" | "moderate" | "noisy-room";
  /** Why the neural enhancer did not run when polish fell back to FFmpeg. */
  neuralSkipped?: string;
  transcriptSource?: "supplied" | "whisper-cli" | "faster-whisper" | "silence-only";
  /** Why local whisper-cli alignment did not run when the edit used pauses only. */
  whisperSkipped?: string;
  /** Room tone and breath work done before the edit. */
  continuity?: ContinuityReport;
  /** Pauses between phrases turned down to the room floor, and by how much at most. */
  hushedPauses?: { count: number; maxReductionDb: number };
  /** Tone, sibilance and level work done on the voice after denoising. */
  tone?: ToneReport;
  /** Breaths found in the source, in source seconds (map them through keptSegments for the output). */
  breaths?: Span[];
  /** True when no cut was made, so the output keeps the source's exact timing. */
  keptTiming?: boolean;
  rawDurationSec: number;
  cleanedDurationSec: number;
  removedFillers: number;
  removedRetakes: number;
  retakeCuts?: Array<Span & { text: string }>;
  /** Proposed speech cuts held back because a boundary fell inside voiced speech with no quiet valley nearby. */
  flaggedCuts?: CutDecision[];
  /** Full reversible cut list (retakes, fillers, pauses, and any held-back cuts). */
  cuts?: CutDecision[];
  trimmedSilenceSec: number;
  keptSegments: KeptSegment[];
}

// Never invent individual word boundaries inside a coarsely timed segment.
export function transcriptWords(input: Transcript, duration: number): TranscribedWord[] {
  const parsed = transcriptSchema.parse(input);
  const entries = Array.isArray(parsed) ? parsed : "words" in parsed ? parsed.words : parsed.segments;
  const words: TranscribedWord[] = [];
  for (const entry of entries) {
    if ("word" in entry) words.push(entry);
    else if (entry.words?.length) words.push(...entry.words);
    else words.push({ word: entry.text, start: entry.start, end: entry.end });
  }
  let end = 0;
  for (const item of words) {
    if (item.start < end || item.end <= item.start || item.end > duration + 1 / RATE) {
      throw new Error("Timestamps must be ordered, non-overlapping and inside the recording");
    }
    end = item.end;
  }
  return words;
}

// Compare speech independently of punctuation and case.
function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, "").replace(/\s+/g, " ").trim();
}

// Words as a repeat is judged: a number is the same written in digits or in words.
function spokenForm(text: string): string {
  return asDigits(normalize(text.replace(/-/g, " ")));
}

const DIGITS_ONLY = /^\d( \d)*$/;

// How many times in a row the phrase stands in the words, starting at `from`.
function copies(parts: readonly string[], from: number, size: number): number {
  let count = 1;
  while (from + (count + 1) * size <= parts.length
    && parts.slice(from, from + size).every((part, i) => part === parts[from + count * size + i])) count++;
  return count;
}

/**
 * Compare adjacent readings first, then check for a paused, unfinished prefix of the next reading.
 * Without a script, a repeat inside a number being read out is not cut; it is put in `held` for the person.
 */
export function detectRetakes(words: TranscribedWord[], expectedLines: string[] = [], held: Span[] = []): Span[] {
  const script = " " + spokenForm(expectedLines.join(" ")) + " ";
  const inScript = (text: string) => script.includes(` ${spokenForm(text)} `);
  const parts = words.map((item) => spokenForm(item.word));
  // Whether the script itself says the phrase as many times in a row as it was heard from `first` on.
  const written = (first: number, size: number): boolean => {
    const phrase = spokenForm(words.slice(first, first + size).map((item) => item.word).join(" "));
    const heard = copies(parts, first, size);
    return script.includes(" " + Array(Math.max(2, heard)).fill(phrase).join(" ") + " ");
  };
  // A repeated number with another number before or after it, when there is no script to say whether it is meant.
  const readOut = (first: number, size: number): boolean => {
    if (expectedLines.length > 0 || !parts.slice(first, first + size).every((part) => DIGITS_ONLY.test(part))) return false;
    const after = first + copies(parts, first, size) * size;
    return [parts[first - 1], parts[after]].some((part) => part !== undefined && DIGITS_ONLY.test(part));
  };
  const cuts: Span[] = [];
  // Follow only earlier occurrences of the same opening word, nearest first.
  const last = new Map<string, number>();
  const previous = parts.map((part, index) => {
    const before = last.get(part) ?? -1;
    last.set(part, index);
    return before;
  });
  let earliest = 0;
  for (let next = 1; next < words.length; next++) {
    // Whisper often emits touching timestamps even for an audible restart.
    const gap = words[next].start - words[next - 1].end;
    if (parts[next]) {
      const lower = Math.max(earliest, 2 * next - words.length);
      for (let first = previous[next]; first >= lower; first = previous[first]) {
        const size = next - first;
        if (parts[next - 1] !== parts[next + size - 1]) continue;
        const complete = /(?:[!?]|(?<!\.)\.)$/.test(words[next - 1].word);
        if (gap > 3 && !complete) continue;
        let matched = 1;
        while (matched < size && parts[first + matched] === parts[next + matched]) matched++;
        if (matched !== size) continue;
        if (written(first, size)) continue;
        // A shared opening alone is not a second complete sentence.
        if (complete && !/[.!?]$/.test(words[next + size - 1].word) && next + size < words.length) continue;
        if (readOut(first, size)) {
          if (!held.some((span) => span.end > words[first].start)) held.push({ start: words[first].start, end: words[next - 1].end });
          continue;
        }
        cuts.push({ start: words[first].start, end: words[next - 1].end });
        earliest = next;
        break;
      }
    }
    if (earliest === next || gap < 0.15) continue;
    for (let first = Math.max(earliest, next - 14); first < next; first++) {
      if (first > 0 && first !== earliest && words[first].start - words[first - 1].end < 0.15
        && !/[.!?]$/.test(words[first - 1].word)) continue;
      const attempt = parts.slice(first, next).join(" ");
      if (!attempt || written(first, next - first) || readOut(first, next - first)) continue;
      const restart = parts.slice(next, next + 16).join(" ");
      const prefix = attempt.split(" ");
      let matched = 0;
      const following = restart.split(" ");
      while (matched < prefix.length && following[matched] === prefix[matched]) matched++;
      const guided = expectedLines.length > 0 && inScript(following.slice(0, matched + 1).join(" "));
      if (matched < 2 && !(guided && matched === 1 && prefix.length === 1)) continue;
      if (matched < prefix.length && (!guided || prefix.length - matched > 2)) continue;
      if (following.length <= matched && !guided) continue;
      // Preserve complete scripted sentences even when the next sentence shares a lead-in.
      if (/[.!?]$/.test(words[next - 1].word) && (!guided || inScript(attempt))) continue;
      if (matched < prefix.length && inScript(attempt)) continue;
      cuts.push({ start: words[first].start, end: words[next - 1].end });
      earliest = next;
      break;
    }
  }
  return cuts;
}

// Common function words & auxiliaries (still checked in opening-prefix matching; negations in NEGATION_WORDS stay exact-protected).
const FUNCTION_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "so", "if", "of", "to", "in", "on", "at", "by", "for", "from", "with",
  "is", "are", "was", "were", "be", "been", "being", "it", "its", "this", "that", "these", "those",
  "i", "you", "we", "they", "he", "she", "my", "your", "our", "their", "as", "just", "very", "basically", "actually",
  "can", "could", "will", "would", "should", "do", "does", "did", "have", "has", "had",
  "some", "more", "why", "how", "what", "when", "where", "who", "no", "not",
]);

// Numbers, months, days and negations must match exactly between tries; a difference means the first try carries meant information.
const NUMBER_WORDS = new Set([
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
  "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
  "hundred", "thousand", "million", "billion", "lakh", "crore",
  "first", "second", "third", "fourth", "fifth", "half", "quarter", "double", "triple", "once", "twice",
]);

const MONTH_DAY_WORDS = new Set([
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun",
]);

const NEGATION_WORDS = new Set([
  "no", "not", "never", "none", "nothing", "nobody", "neither", "nor", "without",
  "don't", "doesn't", "didn't", "won't", "wouldn't", "can't", "cannot", "couldn't",
  "isn't", "aren't", "wasn't", "weren't", "haven't", "hasn't", "hadn't", "shouldn't",
]);

// Words that cannot end a complete English sentence on their own (signal a broken-off false start).
const DANGLING_END = new Set([
  "a", "an", "the", "and", "or", "but", "so", "if", "because", "when", "while", "that", "which", "who",
  "to", "of", "in", "on", "at", "by", "for", "from", "with", "into", "about", "like", "is", "are", "was", "were",
  "will", "would", "can", "could", "should", "have", "has", "had",
]);

// Minor discourse/connective hedges that speakers often drop or insert between takes (used only in Result Check, never weakens lossless auto-cut).
const MINOR_CONNECTORS = new Set([
  "even", "though", "still", "then", "now", "well", "really", "actually", "here", "there", "too", "also", "about", "around", "like",
]);

// Morphological stem for matching inflected content words ("notes"/"note", "thinking"/"think", "pushes"/"push", "flies"/"fly", "starts"/"start").
function stem(word: string): string {
  if (word.length <= 4) return word;
  if (/(?:s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("ies") && word.length > 4) return word.slice(0, -3) + "y";
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

// Splits a word stream into spoken clauses at acoustic pauses, gaps >= 120 ms, or sentence boundaries.
function spokenClauses(words: TranscribedWord[], pauses: Span[] = []): Array<{ from: number; to: number }> {
  if (!words.length) return [];
  const clauses: Array<{ from: number; to: number }> = [];
  let start = 0;
  for (let i = 0; i < words.length - 1; i++) {
    const cur = words[i];
    const next = words[i + 1];
    const gap = next.start - cur.end;
    const mid = (cur.end + next.start) / 2;
    const hasPause = pauses.some((p) => p.start <= mid + 0.05 && p.end >= mid - 0.05);
    const endsSentence = /(?:[!?]|(?<!\.)\.)$/.test(cur.word);
    if (gap >= 0.12 || hasPause || endsSentence) {
      clauses.push({ from: start, to: i + 1 });
      start = i + 1;
    }
  }
  clauses.push({ from: start, to: words.length });
  return clauses;
}

// Splits a word stream into whole sentences at sentence punctuation, long pauses (>= 0.75 s),
// or pauses (>= 0.25 s) before a new capitalized sentence start (preserving mid-sentence breaths and comma pauses).
function spokenSentences(words: TranscribedWord[], pauses: Span[] = []): Array<{ from: number; to: number }> {
  if (!words.length) return [];
  const sentences: Array<{ from: number; to: number }> = [];
  let start = 0;
  for (let i = 0; i < words.length - 1; i++) {
    const cur = words[i];
    const next = words[i + 1];
    const gap = next.start - cur.end;
    const mid = (cur.end + next.start) / 2;
    const pauseSpan = pauses.find((p) => p.start <= mid + 0.05 && p.end >= mid - 0.05);
    const pauseDur = pauseSpan ? pauseSpan.end - pauseSpan.start : gap;
    const endsPunct = /(?:[!?]|(?<!\.)\.)$/.test(cur.word);
    const endsComma = /[,;:-]$/.test(cur.word);
    const nextCap = /^[A-Z]/.test(next.word.trim());
    const longPause = pauseDur >= 0.75 || gap >= 0.75;
    const newCapPause = !endsComma && nextCap && (pauseDur >= 0.25 || gap >= 0.25) && i - start >= 2;
    if (endsPunct || longPause || newCapPause) {
      sentences.push({ from: start, to: i + 1 });
      start = i + 1;
    }
  }
  sentences.push({ from: start, to: words.length });
  return sentences;
}

// Token similarity allowing exact match, stem match, or high character likeness (for ASR mishears like "if"/"its", "you"/"your", "week"/"weak").
function tokenSimilar(x: string, y: string): boolean {
  return x === y || stem(x) === stem(y) || (x.length >= 3 && y.length >= 3 && likeness(x, y) >= 0.72);
}

// Character-bigram Dice similarity on space-stripped text: catches split-word ASR mishears ("you or pin" vs "your pin").
function joinedBigramSim(a: readonly string[], b: readonly string[]): number {
  const sa = a.join("");
  const sb = b.join("");
  if (sa.length < 4 || sb.length < 4) return sa === sb ? 1 : 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < sa.length - 1; i++) {
    const bg = sa.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < sb.length - 1; i++) {
    const bg = sb.slice(i, i + 2);
    const left = counts.get(bg) ?? 0;
    if (left > 0) {
      overlap++;
      counts.set(bg, left - 1);
    }
  }
  return (2 * overlap) / (sa.length - 1 + sb.length - 1);
}

// Monotone token alignment mapping each index in `a` to its matched index in `b` (or -1),
// weighting content words higher than function words and recovering 2-to-1 / 1-to-2 ASR word splits ("you or" <-> "your").
function alignTokenSeqs(a: readonly string[], b: readonly string[]): Int16Array {
  const m = a.length;
  const n = b.length;
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = 1; i <= m; i++) {
    const weight = FUNCTION_WORDS.has(a[i - 1]) ? 1 : 3;
    for (let j = 1; j <= n; j++) {
      let best = dp[(i - 1) * cols + j];
      const left = dp[i * cols + (j - 1)];
      if (left > best) best = left;
      if (tokenSimilar(a[i - 1], b[j - 1])) {
        const diag = dp[(i - 1) * cols + (j - 1)] + weight;
        if (diag > best) best = diag;
      }
      dp[i * cols + j] = best;
    }
  }
  const matchB = new Int16Array(m).fill(-1);
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    const weight = FUNCTION_WORDS.has(a[i - 1]) ? 1 : 3;
    if (tokenSimilar(a[i - 1], b[j - 1]) && dp[i * cols + j] === dp[(i - 1) * cols + (j - 1)] + weight) {
      matchB[i - 1] = j - 1;
      i--;
      j--;
    } else if (dp[(i - 1) * cols + j] >= dp[i * cols + (j - 1)]) {
      i--;
    } else {
      j--;
    }
  }
  // Recover 2-to-1 ASR word splits ("you or" <-> "your") inside unmatched gaps.
  for (let p = 0; p < m - 1; p++) {
    if (matchB[p] !== -1 || matchB[p + 1] !== -1) continue;
    let lo = 0;
    for (let u = p - 1; u >= 0; u--) if (matchB[u] !== -1) { lo = matchB[u] + 1; break; }
    let hi = n - 1;
    for (let v = p + 2; v < m; v++) if (matchB[v] !== -1) { hi = matchB[v] - 1; break; }
    for (let q = lo; q <= hi; q++) {
      if (joinedBigramSim([a[p], a[p + 1]], [b[q]]) >= 0.78) {
        matchB[p] = q;
        matchB[p + 1] = q;
        break;
      }
    }
  }
  // Recover 1-to-2 ASR word merges ("your" <-> "you or") inside unmatched gaps.
  for (let p = 0; p < m; p++) {
    if (matchB[p] !== -1) continue;
    let lo = 0;
    for (let u = p - 1; u >= 0; u--) if (matchB[u] !== -1) { lo = matchB[u] + 1; break; }
    let hi = n - 2;
    for (let v = p + 1; v < m; v++) if (matchB[v] !== -1) { hi = matchB[v] - 2; break; }
    for (let q = lo; q <= hi; q++) {
      if (joinedBigramSim([a[p]], [b[q], b[q + 1]]) >= 0.78) {
        matchB[p] = q;
        break;
      }
    }
  }
  return matchB;
}

/** Result of script-free retake detection: clear lossless auto-cuts vs possible retakes kept for human ear (with both texts). */
interface UnscriptedRetakeResult {
  autoCuts: Span[];
  reviewCuts: Array<Span & { keptText: string; reason: string }>;
}

const MAX_WINDOW_CLAUSES = 6;
const MAX_WINDOW_WORDS = 36;
const MAX_WINDOW_SEC = 30;
const MAX_SENTENCE_RUN = 3;
const MAX_SENTENCE_WORDS = 48;
const MAX_SENTENCE_SEC = 36;
const INTERJECTION_RE = /^(?:sorry|wait|no|actually|oops|hold on|one sec|let me|i mean|um+|uh+|ah+|er+)$/i;

interface TokenItem {
  raw: string;
  norm: string;
  midClauseCap: boolean;
  endsSentence: boolean;
}

function isProtectedItem(item: { norm: string; midClauseCap: boolean }): boolean {
  return NUMBER_WORDS.has(item.norm) || /\d/.test(item.norm) || MONTH_DAY_WORDS.has(item.norm)
    || NEGATION_WORDS.has(item.norm) || item.midClauseCap;
}

// Counts leading tokens that match via exact/stem/high-likeness (allowing 1 skipped function word inside the opening).
function similarLeadCount(ta: readonly string[], tb: readonly string[]): number {
  let ia = 0;
  let ib = 0;
  let count = 0;
  while (ia < ta.length && ib < tb.length) {
    if (tokenSimilar(ta[ia], tb[ib])) {
      count++;
      ia++;
      ib++;
    } else if (FUNCTION_WORDS.has(tb[ib]) && ib + 1 < tb.length && tokenSimilar(ta[ia], tb[ib + 1])) {
      ib++;
    } else if (FUNCTION_WORDS.has(ta[ia]) && ia + 1 < ta.length && tokenSimilar(ta[ia + 1], tb[ib])) {
      ia++;
    } else {
      break;
    }
  }
  return count;
}

// Verifies Result Check (1) for a candidate flagged pair `A` -> `B`:
// - Both spans open cleanly on the repeated try (never a stray preceding sentence or single-word tail like "fast.").
// - Every sentence inside `A` keeps its payload in `B` (either direct match, aligned same-sentence counterpart,
//   or at most 1 non-protected dropped slip/stutter word inside a high-overlap sentence) so removing `A` loses nothing said only once.
function isAlignedFlaggedPair(
  itemsA: readonly TokenItem[],
  itemsB: readonly TokenItem[],
  matchB: Int16Array,
  completeA: boolean,
  relaxedEdge = false,
): boolean {
  const ta = itemsA.map((x) => x.norm);
  const tb = itemsB.map((x) => x.norm);
  if (ta.length < 2 || tb.length < 2) return false;
  // Never start on a stray single-word sentence tail (e.g. "fast. So a phone..."),
  // while still allowing a repeated 1-word discourse opener like "Still. Newton worked out..." when word 0 matches word 0.
  if (itemsA[0].endsSentence && matchB[0] !== 0) return false;
  if (itemsB[0].endsSentence && matchB[0] !== 0) return false;

  // 1. Opening alignment: both spans must open at the first matching word of the clause/sentence
  //    (allowing at most one misheard opening word or leading discourse function word, never across a sentence break).
  let firstMatchA = -1;
  for (let p = 0; p < ta.length; p++) {
    if (matchB[p] >= 0) {
      firstMatchA = p;
      break;
    }
  }
  if (firstMatchA < 0) return false;
  const firstMatchB = matchB[firstMatchA];
  for (let p = 0; p < firstMatchA; p++) if (itemsA[p].endsSentence) return false;
  for (let q = 0; q < firstMatchB; q++) if (itemsB[q].endsSentence) return false;
  const cleanOpen =
    (firstMatchA === 0 && firstMatchB === 0)
    || (firstMatchA === 1 && firstMatchB === 1 && ta.length >= 4 && tb.length >= 4)
    || (firstMatchA === 1 && firstMatchB === 0 && (FUNCTION_WORDS.has(ta[0]) || MINOR_CONNECTORS.has(ta[0])) && ta.length >= 4)
    || (firstMatchA === 0 && firstMatchB === 1 && (FUNCTION_WORDS.has(tb[0]) || MINOR_CONNECTORS.has(tb[0])) && tb.length >= 4)
    || (relaxedEdge && firstMatchA <= 2 && firstMatchB <= 2 && ta.length >= 6 && tb.length >= 6);
  if (!cleanOpen) return false;
  // A single stray function word ("the" matching "in the") is not a real opening alignment:
  // require at least 2 matched tokens within the opening 4 tokens of both spans (or an immediate content-word match on a 2-3 word start).
  let openMatches = 0;
  let openContentMatches = 0;
  const openLimitA = Math.min(ta.length, firstMatchA + 4);
  const openLimitB = Math.min(tb.length, firstMatchB + 5);
  for (let p = firstMatchA; p < openLimitA; p++) {
    if (matchB[p] >= firstMatchB && matchB[p] < openLimitB) {
      openMatches++;
      if (!FUNCTION_WORDS.has(ta[p])) openContentMatches++;
    }
  }
  if (openMatches < 2 && !(openMatches >= 1 && openContentMatches >= 1 && ta.length <= 3)) return false;

  // 2. Every sentence inside A (and every sentence inside B) must participate in the match (never piggyback an unrelated sentence),
  //    and A must not lump two separate tries that both reopen the same line into a single flagged span.
  const matchedInB = new Uint8Array(tb.length);
  for (let p = 0; p < ta.length; p++) if (matchB[p] >= 0) matchedInB[matchB[p]] = 1;
  const exactB = new Set(tb);
  const stemsB = new Set(tb.map(stem));
  const standsInB = (p: number) =>
    matchB[p] >= 0 || exactB.has(ta[p]) || stemsB.has(stem(ta[p]))
    || (ta[p].length >= 4 && tb.some((bw) => bw.length >= 4 && tokenSimilar(ta[p], bw)));

  // Precompute per-sentence stats for Result Check (1) so each sentence in a multi-sentence run is checked individually.
  const sentIndexOf = new Int16Array(itemsA.length);
  const sentStats: Array<{ content: number; matchedContent: number; complete: boolean; droppedNoCounterpart: number }> = [];
  let sentStart = 0;
  for (let p = 0; p < itemsA.length; p++) {
    if (itemsA[p].endsSentence || p === itemsA.length - 1) {
      if (sentStart > 0 && p - sentStart + 1 >= 2 && tokenSimilar(ta[sentStart], tb[0]) && tokenSimilar(ta[sentStart + 1], tb[1])) {
        // A later sentence inside A restarts B's opening (e.g. Try 1 + Try 2 vs Try 3): keep each try separate unless B also repeats it.
        const bHasSecondSentence = itemsB.slice(0, -1).some((x) => x.endsSentence);
        if (!bHasSecondSentence) return false;
      }
      let sentMatches = 0;
      let sentContent = 0;
      let sentContentMatched = 0;
      const sIdx = sentStats.length;
      for (let u = sentStart; u <= p; u++) {
        sentIndexOf[u] = sIdx;
        const isPayload = !FUNCTION_WORDS.has(ta[u]) && !MINOR_CONNECTORS.has(ta[u]);
        if (isPayload) sentContent++;
        if (matchB[u] >= 0) {
          sentMatches++;
          if (isPayload) sentContentMatched++;
        } else if (isPayload && standsInB(u)) {
          sentContentMatched++;
        }
      }
      if (sentMatches === 0 || (p - sentStart + 1 >= 2 && sentContentMatched === 0 && sentMatches < 2)) return false;
      const sentComplete = itemsA[p].endsSentence && !DANGLING_END.has(ta[p]);
      // Every complete sentence inside A must keep at least 55% of its payload content words in B (and at most 2 unmatched unless long).
      if (sentComplete && sentContent > 0 && (sentContent - sentContentMatched) > Math.max(2, Math.floor(sentContent * 0.45))) {
        return false;
      }
      sentStats.push({ content: sentContent, matchedContent: sentContentMatched, complete: sentComplete, droppedNoCounterpart: 0 });
      sentStart = p + 1;
    }
  }
  sentStart = 0;
  for (let q = 0; q < itemsB.length; q++) {
    if (itemsB[q].endsSentence || q === itemsB.length - 1) {
      let sentMatches = 0;
      for (let v = sentStart; v <= q; v++) if (matchedInB[v]) sentMatches++;
      if (sentMatches === 0) return false;
      sentStart = q + 1;
    }
  }

  // 3. Content-word coverage invariant: every payload content word in A either stands in B,
  //    occupies a same-sentence counterpart slot with a counterpart in B, or is a single dropped non-protected slip inside a high-overlap sentence.
  const hasInternalSentenceBreak = itemsA.slice(0, -1).some((x) => x.endsSentence);
  let totalContentA = 0;
  let unmatchedContentA = 0;
  for (let p = 0; p < ta.length; p++) {
    const w = ta[p];
    if (FUNCTION_WORDS.has(w)) continue;
    const isMinor = MINOR_CONNECTORS.has(w);
    if (!isMinor) totalContentA++;
    if (standsInB(p)) continue;
    if (isMinor) {
      const st = sentStats[sentIndexOf[p]];
      if (st && st.matchedContent >= 2) continue;
    }
    unmatchedContentA++;

    // Find enclosing matched anchors within the same sentence, and whether this specific sentence ends with punctuation.
    let leftA = -1;
    for (let u = p - 1; u >= 0; u--) {
      if (itemsA[u].endsSentence) break;
      if (matchB[u] >= 0) { leftA = u; break; }
    }
    let rightA = ta.length;
    let thisSentComplete = completeA;
    for (let v = p + 1; v < ta.length; v++) {
      if (matchB[v] >= 0) { rightA = v; break; }
      if (itemsA[v].endsSentence) { thisSentComplete = true; break; }
    }
    if (itemsA[p].endsSentence) thisSentComplete = true;
    if (leftA === -1 && rightA === ta.length) return false;

    const leftB = leftA >= 0 ? matchB[leftA] : -1;
    const rightB = rightA < ta.length ? matchB[rightA] : tb.length;
    const gapB = rightB - leftB - 1;
    const gapA = rightA - leftA - 1;

    if (gapB >= 1) {
      if (thisSentComplete) {
        if (gapA > 4) return false;
        let gapContent = 0;
        for (let u = leftA + 1; u < rightA; u++) {
          if (!FUNCTION_WORDS.has(ta[u]) && !MINOR_CONNECTORS.has(ta[u]) && !standsInB(u)) {
            gapContent++;
          }
        }
        if (gapContent > 2) return false;
      }
      continue;
    }

    // Speaker stumbled with 1 extra non-protected word in Try 1 and dropped it cleanly in Try 2 (gapB === 0):
    // allow at most 1 such dropped slip word in a high-overlap sentence (>= 70% content survival, >= 3 matched content words).
    const st = sentStats[sentIndexOf[p]];
    if (
      st
      && !isProtectedItem(itemsA[p])
      && st.matchedContent >= 3
      && st.content > 0
      && st.matchedContent / st.content >= 0.7
      && st.droppedNoCounterpart < 1
    ) {
      st.droppedNoCounterpart++;
      continue;
    }

    // For a short broken-off single-sentence fragment (e.g. "When you push air in from the pump" -> "When the pump pushes harder..."),
    // allow a reworded content word only when B introduces unmatched replacement content words in the same sentence.
    if (!completeA && !hasInternalSentenceBreak) {
      let unmatchedContentB = 0;
      for (let q = Math.max(0, leftB + 1); q < tb.length; q++) {
        if (!matchedInB[q] && !FUNCTION_WORDS.has(tb[q])) unmatchedContentB++;
      }
      if (unmatchedContentB >= 1) continue;
    }
    return false;
  }

  if (completeA && unmatchedContentA > Math.max(2, Math.floor(totalContentA * 0.45))) return false;
  return true;
}

/**
 * Script-free "LAST complete reading" retake detector for unscripted talking clips:
 * - Pass 1 (clauses): strict lossless auto-cuts (0 lost payload/numbers/months/names/negations) + clause-level flags.
 * - Pass 2 (whole sentence runs, 1..3 sentences): compares whole sentence runs so multi-pause sentences and
 *   multi-sentence repeats ("Each bird flies fast. So a hunter...") are caught as one unit without fragmentation.
 * - Pass 3 (Result Check 2): expands any flagged span backward/forward over adjacent identical/near-identical sentences
 *   so removing a mark neither loses anything said only once nor leaves part of the repeated run twice.
 */
export function detectUnscriptedRetakes(words: TranscribedWord[], pauses: Span[] = []): UnscriptedRetakeResult {
  const clauses = spokenClauses(words, pauses);
  if (clauses.length < 2) return { autoCuts: [], reviewCuts: [] };
  const sentences = spokenSentences(words, pauses);
  const autoCuts: Span[] = [];
  interface ReviewEntry {
    aFrom: number;
    aTo: number;
    bFrom: number;
    bTo: number;
    span: Span;
    keptText: string;
    reason: string;
    score: number;
  }
  const clauseReviews: ReviewEntry[] = [];

  const rangeItems = (from: number, to: number): TokenItem[] =>
    words.slice(from, to).flatMap((w, wordIdx) =>
      w.word.trim().split(/\s+/).filter(Boolean).map((raw, subIdx) => ({
        raw,
        norm: normalize(raw),
        midClauseCap: (wordIdx > 0 || subIdx > 0) && /^[A-Z]/.test(raw),
        endsSentence: /(?:[!?]|(?<!\.)\.)$/.test(raw),
      })),
    ).filter((item) => item.norm.length > 0);

  const rangeText = (from: number, to: number) => words.slice(from, to).map((w) => w.word).join(" ");

  const isCompleteRange = (to: number, norms: string[]) => {
    const lastWord = words[to - 1].word;
    const lastNorm = norms[norms.length - 1] ?? "";
    return /(?:[!?]|(?<!\.)\.)$/.test(lastWord) && !DANGLING_END.has(lastNorm);
  };

  // Shared evaluator for flagging a candidate (A, B) pair under Result Check (1) while keeping meant contrasts out.
  const scoreFlagCandidate = (
    bTo: number,
    itemsA: TokenItem[],
    itemsB: TokenItem[],
    completeA: boolean,
    danglingA: boolean,
    skippedGap: boolean,
    relaxedEdge = false,
  ): { score: number; reason: string } | null => {
    const ta = itemsA.map((x) => x.norm);
    const tb = itemsB.map((x) => x.norm);
    const exactB = new Set(tb);
    const stemsB = new Set(tb.map(stem));
    let lostProtected = false;
    let lostNumber = false;
    let lostContent = false;
    for (const item of itemsA) {
      if (isProtectedItem(item)) {
        if (!exactB.has(item.norm)) {
          lostProtected = true;
          if (NUMBER_WORDS.has(item.norm) || /\d/.test(item.norm)) lostNumber = true;
        }
      } else if (!FUNCTION_WORDS.has(item.norm)) {
        if (!exactB.has(item.norm) && !stemsB.has(stem(item.norm))) lostContent = true;
      }
    }
    const allPayloadInB = !lostProtected && !lostContent;

    const matchB = alignTokenSeqs(ta, tb);
    if (!isAlignedFlaggedPair(itemsA, itemsB, matchB, completeA, relaxedEdge)) return null;

    const payloadA = itemsA.filter((x) => !FUNCTION_WORDS.has(x.norm) && !MINOR_CONNECTORS.has(x.norm));
    const payloadBSet = new Set(itemsB.filter((x) => !FUNCTION_WORDS.has(x.norm) && !MINOR_CONNECTORS.has(x.norm)).map((x) => stem(x.norm)));
    let sharedContent = 0;
    const seenA = new Set<string>();
    for (const item of payloadA) {
      const st = stem(item.norm);
      if (seenA.has(st)) continue;
      seenA.add(st);
      if (payloadBSet.has(st) || tb.some((bw) => !FUNCTION_WORDS.has(bw) && tokenSimilar(item.norm, bw))) sharedContent++;
    }
    const uniqueContentA = seenA.size;
    const contentRatio = uniqueContentA > 0 ? sharedContent / uniqueContentA : 0;

    let lcs = 0;
    for (let p = 0; p < ta.length; p++) if (matchB[p] >= 0) lcs++;
    const coverA = lcs / ta.length;
    const coverB = lcs / tb.length;
    const charSim = joinedBigramSim(ta, tb);
    const simLead = similarLeadCount(ta, tb);

    const nearSameSentence =
      ta.length >= 4 && tb.length >= 4 && (
        // High content-word survival (>= 62% of A's payload content words survive in B) separates true retakes from meant parallel contrasts.
        (sharedContent >= 2 && contentRatio >= 0.62 && ((coverA >= 0.58 && coverB >= 0.42) || (charSim >= 0.70 && coverA >= 0.50) || (simLead >= 2 && coverA >= 0.56)))
        // Pause-split complete try whose payload all appears in a longer following reading.
        || (allPayloadInB && sharedContent >= 2 && simLead >= 2 && coverA >= 0.72)
        // Short sentence with matching opening and a changed number ("by the sixth" / "by about 38 millionth").
        || (lostNumber && simLead >= 3 && sharedContent >= 1 && contentRatio >= 0.5 && (coverA >= 0.52 || charSim >= 0.58))
      );

    const rephrasedBroken =
      !completeA && !lostProtected && (
        (danglingA && simLead >= 2)
        || (simLead >= 1 && sharedContent >= 2 && ta.length <= 10)
      );

    if (!nearSameSentence && !rephrasedBroken) return null;
    const completeB = isCompleteRange(bTo, tb);
    const score = lcs * 4 + sharedContent * 5 + coverB * 6
      + (completeA ? 3 : 0) + (completeB ? 2 : 0)
      + (charSim >= 0.75 ? 4 : 0) - (skippedGap ? 3 : 0)
      - Math.abs(tb.length - ta.length) * 0.25;
    const reason = relaxedEdge
      ? "Whole repeated sentence run kept for your ear; remove to keep only the later reading."
      : nearSameSentence
        ? "Possible repeated line with word or number differences; both kept for your ear."
        : "Possible rephrased restart: shares opening with the next line but has different words; kept for your ear.";
    return { score, reason };
  };

  // Pass 1: Clause-level scan (handles lossless auto-cuts on broken-off starts & exact repeats, plus clause-level rephrases).
  for (let i = 0; i < clauses.length - 1; i++) {
    let bestAuto: { endClause: number; span: Span; score: number } | null = null;
    let bestReview: (ReviewEntry & { endClause: number }) | null = null;

    const aFrom = clauses[i].from;
    for (let j = i; j < Math.min(clauses.length - 1, i + MAX_WINDOW_CLAUSES); j++) {
      const aTo = clauses[j].to;
      if (aTo - aFrom > MAX_WINDOW_WORDS) break;
      const itemsA = rangeItems(aFrom, aTo);
      const ta = itemsA.map((x) => x.norm);
      if (ta.length < 2) continue;

      const completeA = isCompleteRange(aTo, ta);
      const lastNormA = ta[ta.length - 1] ?? "";
      const danglingA = DANGLING_END.has(lastNormA);
      const spanA: Span = { start: words[aFrom].start, end: words[aTo - 1].end };

      const bStarts: number[] = [j + 1];
      if (j + 2 < clauses.length) {
        const skippedText = normalize(rangeText(clauses[j + 1].from, clauses[j + 1].to));
        const skippedWords = clauses[j + 1].to - clauses[j + 1].from;
        if (skippedWords <= 3 && INTERJECTION_RE.test(skippedText)) {
          bStarts.push(j + 2);
        } else if (completeA) {
          for (let bs = j + 2; bs < Math.min(clauses.length, j + 4); bs++) {
            const gapWords = clauses[bs].from - aTo;
            const gapSec = words[clauses[bs].from].start - spanA.end;
            const prevEndsSent = /(?:[!?]|(?<!\.)\.)$/.test(words[clauses[bs].from - 1].word);
            if (gapWords <= 12 && gapSec <= 10 && prevEndsSent) bStarts.push(bs);
          }
        }
      }

      for (const bStart of bStarts) {
        const bFrom = clauses[bStart].from;
        for (let k = bStart; k < Math.min(clauses.length, bStart + MAX_WINDOW_CLAUSES); k++) {
          const bTo = clauses[k].to;
          if (bTo - bFrom > MAX_WINDOW_WORDS + 4) break;
          if (words[bTo - 1].end - spanA.start > MAX_WINDOW_SEC) break;

          const itemsB = rangeItems(bFrom, bTo);
          const tb = itemsB.map((x) => x.norm);
          if (tb.length < 2) continue;

          let sharedLead = 0;
          while (sharedLead < ta.length && sharedLead < tb.length && ta[sharedLead] === tb[sharedLead]) sharedLead++;

          const exactB = new Set(tb);
          const stemsB = new Set(tb.map(stem));
          let lostProtected = false;
          let lostContent = false;
          for (const item of itemsA) {
            if (isProtectedItem(item)) {
              if (!exactB.has(item.norm)) lostProtected = true;
            } else if (!FUNCTION_WORDS.has(item.norm)) {
              if (!exactB.has(item.norm) && !stemsB.has(stem(item.norm))) lostContent = true;
            }
          }
          const allPayloadInB = !lostProtected && !lostContent;

          // 1. Strict lossless auto-cut (immediately adjacent window only, zero lost payload and no changed words).
          if (allPayloadInB && bStart === j + 1) {
            const isPureStart = !completeA && sharedLead === ta.length && tb.length > ta.length;
            const isDanglingLossless = !completeA && danglingA && sharedLead >= 2 && tb.length >= ta.length;
            const isExactRepeat = ta.join(" ") === tb.join(" ");
            const allTokensExactInB = ta.every((w) => exactB.has(w));
            const isFullRetake = completeA && allTokensExactInB && ta.length >= 4 && tb.length >= ta.length && sharedLead >= 2 && ta.length / tb.length >= 0.85;
            if (isPureStart || isDanglingLossless || isExactRepeat || isFullRetake) {
              const score = ta.length * 10 + (isExactRepeat ? 5 : 0);
              if (!bestAuto || score > bestAuto.score) {
                bestAuto = { endClause: j, span: spanA, score };
              }
              continue;
            }
          }

          // 2. Clause-level flagging under Result Check (1).
          const judged = scoreFlagCandidate(bTo, itemsA, itemsB, completeA, danglingA, bStart > j + 1, false);
          if (judged && (!bestReview || judged.score > bestReview.score)) {
            bestReview = {
              endClause: j,
              aFrom,
              aTo,
              bFrom,
              bTo,
              span: spanA,
              keptText: rangeText(bFrom, bTo),
              reason: judged.reason,
              score: judged.score,
            };
          }
        }
      }
    }

    if (bestAuto) {
      autoCuts.push(bestAuto.span);
      i = bestAuto.endClause;
    } else if (bestReview) {
      clauseReviews.push(bestReview);
      i = bestReview.endClause;
    }
  }

  // Pass 2: Whole-sentence-run scan (1..3 consecutive sentences vs following 1..3 sentences).
  // Catches multi-pause sentences and multi-sentence repeats (e.g. two sentences read twice) as one complete run.
  const overlapsAuto = (span: Span) => autoCuts.some((c) => c.start < span.end && c.end > span.start);
  const sentenceReviews: ReviewEntry[] = [];
  for (let si = 0; si < sentences.length - 1; si++) {
    let bestRun: (ReviewEntry & { endSent: number }) | null = null;
    const aFrom = sentences[si].from;
    for (let sj = si; sj < Math.min(sentences.length - 1, si + MAX_SENTENCE_RUN); sj++) {
      const aTo = sentences[sj].to;
      if (aTo - aFrom > MAX_SENTENCE_WORDS) break;
      const spanA: Span = { start: words[aFrom].start, end: words[aTo - 1].end };
      if (overlapsAuto(spanA)) break;
      const itemsA = rangeItems(aFrom, aTo);
      const ta = itemsA.map((x) => x.norm);
      if (ta.length < 4) continue;
      const completeA = isCompleteRange(aTo, ta);
      const danglingA = DANGLING_END.has(ta[ta.length - 1] ?? "");

      const bSentStarts: number[] = [sj + 1];
      for (let bs = sj + 2; bs < Math.min(sentences.length, sj + 4); bs++) {
        const gapWords = sentences[bs].from - aTo;
        const gapSec = words[sentences[bs].from].start - spanA.end;
        if (gapWords <= 14 && gapSec <= 12) bSentStarts.push(bs);
      }

      for (const bSentStart of bSentStarts) {
        const bFrom = sentences[bSentStart].from;
        for (let sk = bSentStart; sk < Math.min(sentences.length, bSentStart + MAX_SENTENCE_RUN); sk++) {
          const bTo = sentences[sk].to;
          if (bTo - bFrom > MAX_SENTENCE_WORDS + 6) break;
          if (words[bTo - 1].end - spanA.start > MAX_SENTENCE_SEC) break;
          const itemsB = rangeItems(bFrom, bTo);
          if (itemsB.length < 4) continue;

          // Prefer strict opening alignment; if sub-sentence edge is unsure on a high-overlap whole sentence, allow relaxed whole-sentence fallback.
          const judged =
            scoreFlagCandidate(bTo, itemsA, itemsB, completeA, danglingA, bSentStart > sj + 1, false)
            ?? scoreFlagCandidate(bTo, itemsA, itemsB, completeA, danglingA, bSentStart > sj + 1, true);
          if (judged) {
            const multiBonus = (sj > si && sk > bSentStart) ? 12 : 0;
            const totalScore = judged.score + multiBonus;
            if (!bestRun || totalScore > bestRun.score) {
              bestRun = {
                endSent: sj,
                aFrom,
                aTo,
                bFrom,
                bTo,
                span: spanA,
                keptText: rangeText(bFrom, bTo),
                reason: judged.reason,
                score: totalScore,
              };
            }
          }
        }
      }
    }
    if (bestRun) {
      sentenceReviews.push(bestRun);
      si = bestRun.endSent;
    }
  }

  // Combine Pass 2 whole-sentence runs with Pass 1 clause-level flags: a whole-sentence run supersedes smaller partial marks inside it.
  const combined: ReviewEntry[] = [...sentenceReviews];
  for (const cr of clauseReviews) {
    if (!combined.some((sr) => sr.aFrom < cr.aTo && sr.aTo > cr.aFrom)) {
      combined.push(cr);
    }
  }
  combined.sort((a, b) => a.aFrom - b.aFrom);

  // Pass 3 (Result Check 2): expand any flagged span backward/forward over adjacent repeated sentences
  // so removing the mark never leaves the repeated sentence still there twice.
  const sameSentencePair = (saIdx: number, sbIdx: number): boolean => {
    const sa = sentences[saIdx];
    const sb = sentences[sbIdx];
    if (!sa || !sb || sa.to > sb.from) return false;
    const spanA: Span = { start: words[sa.from].start, end: words[sa.to - 1].end };
    if (overlapsAuto(spanA)) return false;
    const itemsA = rangeItems(sa.from, sa.to);
    const itemsB = rangeItems(sb.from, sb.to);
    if (itemsA.length < 3 || itemsB.length < 3) return false;
    const ta = itemsA.map((x) => x.norm);
    const tb = itemsB.map((x) => x.norm);
    const matchB = alignTokenSeqs(ta, tb);
    if (!isAlignedFlaggedPair(itemsA, itemsB, matchB, isCompleteRange(sa.to, ta), false)) return false;
    let lcs = 0;
    for (let p = 0; p < ta.length; p++) if (matchB[p] >= 0) lcs++;
    return lcs / ta.length >= 0.7 && lcs / tb.length >= 0.65;
  };

  for (let idx = 0; idx < combined.length; idx++) {
    const cur = combined[idx];
    const prevEndWord = idx > 0 ? combined[idx - 1].aTo : 0;
    let aSentStart = sentences.findIndex((s) => s.from === cur.aFrom);
    let aSentEnd = sentences.findIndex((s) => s.to === cur.aTo);
    let bSentStart = sentences.findIndex((s) => s.from === cur.bFrom);
    let bSentEnd = sentences.findIndex((s) => s.to === cur.bTo);
    if (aSentStart < 0 || aSentEnd < 0 || bSentStart < 0 || bSentEnd < 0) continue;

    while (
      aSentStart > 0
      && bSentStart > aSentEnd + 1
      && sentences[aSentStart - 1].from >= prevEndWord
      && sameSentencePair(aSentStart - 1, bSentStart - 1)
    ) {
      aSentStart--;
      bSentStart--;
    }
    const nextStartWord = idx + 1 < combined.length ? combined[idx + 1].aFrom : words.length;
    while (
      aSentEnd + 1 < bSentStart
      && bSentEnd + 1 < sentences.length
      && sentences[aSentEnd + 1].to <= nextStartWord
      && sameSentencePair(aSentEnd + 1, bSentEnd + 1)
    ) {
      aSentEnd++;
      bSentEnd++;
    }
    if (sentences[aSentStart].from !== cur.aFrom || sentences[aSentEnd].to !== cur.aTo) {
      cur.aFrom = sentences[aSentStart].from;
      cur.aTo = sentences[aSentEnd].to;
      cur.bFrom = sentences[bSentStart].from;
      cur.bTo = sentences[bSentEnd].to;
      cur.span = { start: words[cur.aFrom].start, end: words[cur.aTo - 1].end };
      cur.keptText = rangeText(cur.bFrom, cur.bTo);
      cur.reason = "Whole repeated sentence run kept for your ear; remove to keep only the later reading.";
    }
  }

  // Pass 3b: if a flagged try skipped over an intervening middle try of the exact same line (e.g. Try 1 matched Try 3 while Try 2 shared Try 1's frame),
  // flag that middle try against the final kept reading too so removing Try 1 never leaves Try 2 behind as a stray repeat.
  const extraMiddleTries: ReviewEntry[] = [];
  for (const cur of combined) {
    const aSentEnd = sentences.findIndex((s) => s.to === cur.aTo);
    const bSentStart = sentences.findIndex((s) => s.from === cur.bFrom);
    if (aSentEnd < 0 || bSentStart <= aSentEnd + 1) continue;
    const itemsA = rangeItems(cur.aFrom, cur.aTo);
    for (let ms = aSentEnd + 1; ms < bSentStart; ms++) {
      const mid = sentences[ms];
      const midSpan: Span = { start: words[mid.from].start, end: words[mid.to - 1].end };
      if (overlapsAuto(midSpan)) continue;
      if (combined.some((e) => e.aFrom < mid.to && e.aTo > mid.from)) continue;
      if (extraMiddleTries.some((e) => e.aFrom < mid.to && e.aTo > mid.from)) continue;
      const itemsMid = rangeItems(mid.from, mid.to);
      if (itemsMid.length < 4) continue;
      const taMid = itemsMid.map((x) => x.norm);
      const judgedVsA = scoreFlagCandidate(
        cur.aTo,
        itemsMid, itemsA, isCompleteRange(mid.to, taMid), DANGLING_END.has(taMid[taMid.length - 1] ?? ""), false, false,
      );
      if (judgedVsA) {
        extraMiddleTries.push({
          aFrom: mid.from,
          aTo: mid.to,
          bFrom: cur.bFrom,
          bTo: cur.bTo,
          span: midSpan,
          keptText: cur.keptText,
          reason: "Middle try of a repeated line; kept for your ear against the final reading.",
          score: judgedVsA.score,
        });
      }
    }
  }
  if (extraMiddleTries.length) {
    combined.push(...extraMiddleTries);
    combined.sort((a, b) => a.aFrom - b.aFrom);
  }

  // Pass 4: Merge adjacent sub-clauses belonging to ONE single repeated try (never merge distinct tries that both point to the same kept line).
  const merged: ReviewEntry[] = [];
  for (const entry of combined) {
    const prev = merged[merged.length - 1];
    if (
      prev
      && entry.aFrom <= prev.aTo + 1
      && prev.bFrom >= entry.aTo
      && entry.bFrom > prev.bFrom
      && entry.bFrom <= prev.bTo + 4
    ) {
      prev.aTo = entry.aTo;
      prev.bTo = Math.max(prev.bTo, entry.bTo);
      prev.span = { start: words[prev.aFrom].start, end: words[prev.aTo - 1].end };
      prev.keptText = rangeText(prev.bFrom, prev.bTo);
    } else {
      merged.push({ ...entry });
    }
  }

  // For multi-try chains (Try 1 -> Try 2 -> Final Try), point earlier tries at the final surviving reading when it still passes alignment.
  for (let idx = merged.length - 2; idx >= 0; idx--) {
    const cur = merged[idx];
    const next = merged[idx + 1];
    if (cur.bFrom < next.aTo && cur.bTo > next.aFrom) {
      const itemsA = rangeItems(cur.aFrom, cur.aTo);
      const itemsB = rangeItems(next.bFrom, next.bTo);
      const ta = itemsA.map((x) => x.norm);
      const tb = itemsB.map((x) => x.norm);
      const matchB = alignTokenSeqs(ta, tb);
      if (isAlignedFlaggedPair(itemsA, itemsB, matchB, isCompleteRange(cur.aTo, ta))) {
        cur.bFrom = next.bFrom;
        cur.bTo = next.bTo;
        cur.keptText = next.keptText;
      }
    }
  }

  return {
    autoCuts,
    reviewCuts: merged.map((m) => ({
      ...m.span,
      keptText: m.keptText,
      reason: m.reason,
    })),
  };
}

// Every restart of a reading: exact repeats, clear unscripted retakes, and with a script also tries that were broken off or said a little differently.
function restarts(words: TranscribedWord[], expectedLines: string[], pauses: Span[] = []): { cuts: Span[]; review: Array<Span & { keptText: string; reason: string; number: boolean }> } {
  const tries = falseStarts(words, expectedLines);
  const left = words.filter((_, i) => !tries.some(({ from, to }) => i >= from && i < to));
  const unscripted = expectedLines.length === 0 ? detectUnscriptedRetakes(left, pauses) : { autoCuts: [], reviewCuts: [] };
  const held: Span[] = [];
  const all = [
    ...tries.map(({ from, to }) => ({ start: words[from].start, end: words[to - 1].end })),
    ...detectRetakes(left, expectedLines, held),
    ...unscripted.autoCuts,
  ];
  // A try that holds a smaller repeat is one restart; two tries after each other stay two, so each can be restored.
  const out: Span[] = [];
  for (const cut of all.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out[out.length - 1];
    if (last && cut.start < last.end) last.end = Math.max(last.end, cut.end);
    else out.push({ ...cut });
  }
  const numbers = held.map((span) => ({
    ...span,
    keptText: words.find((item) => item.start >= span.end)?.word ?? "",
    reason: "Repeated number inside a number being read out; kept for your ear.",
    number: true,
  }));
  const review = [...unscripted.reviewCuts.map((r) => ({ ...r, number: false })), ...numbers]
    .filter((r) => !out.some((c) => c.start < r.end && c.end > r.start));
  return { cuts: out, review };
}

/**
 * Merges words heard in independent utterance islands (-mc 0) back into a whole-file transcript when
 * the whole-file recognizer smoothed away a repeated word or false start.
 */
export function mergeVerbatimIslands(first: TranscribedWord[], islands: TranscribedWord[], pauses: Span[] = []): TranscribedWord[] {
  if (!islands.length) return first;
  const known = restarts(first, [], pauses).cuts;
  const islandRetakes = restarts(islands, [], pauses).cuts;
  const newlyFound = islandRetakes.filter((cut) => !known.some((k) => k.start < cut.end && k.end > cut.start));
  if (!newlyFound.length) return first;
  // Replace the span covering both the uncovered false start and the replacement try right after it (mirroring addFalseStarts).
  const windows = union(newlyFound.map((c) => {
    const spanLen = Math.max(0.5, c.end - c.start);
    return { start: Math.max(0, c.start - 0.15), end: c.end + spanLen + 0.35 };
  }));
  const middle = (item: Span) => (item.start + item.end) / 2;
  const inWindow = (item: Span) => windows.some((w) => middle(item) >= w.start && middle(item) <= w.end);
  let end = 0;
  return [...first.filter((item) => !inWindow(item)), ...islands.filter(inWindow)]
    .sort((a, b) => middle(a) - middle(b))
    .flatMap((item) => {
      const start = Math.max(end, item.start);
      if (item.end <= start) return [];
      end = item.end;
      return [{ ...item, start }];
    });
}

/**
 * Adds the false starts that only a second hearing in short pieces found. In a long recording a recogniser often writes a repeated
 * word once. Only the words around such a false start are taken over; everywhere else the first hearing stays, which knows the
 * whole sentence.
 */
export function addFalseStarts(first: TranscribedWord[], pieces: TranscribedWord[], expectedLines: string[]): TranscribedWord[] {
  const known = restarts(first, expectedLines).cuts;
  const middle = (item: Span) => (item.start + item.end) / 2;
  // From the earlier try to the end of the one that replaces it.
  const tries = falseStarts(pieces, expectedLines).map(({ from, to }) => ({
    start: pieces[from].start, tried: pieces[to - 1].end, end: pieces[Math.min(pieces.length, 2 * to - from) - 1].end,
  }));
  const isKnown = ({ start, tried }: (typeof tries)[number]) => known.some((cut) => cut.start < tried && cut.end > start);
  // One that both found keeps its first words, unless it touches a new one: the two hearings time their words a little differently.
  const places = union(tries).filter((place) => tries.some((one) => one.start < place.end && one.end > place.start && !isKnown(one)));
  const isNew = (item: Span) => places.some(({ start, end }) => middle(item) >= start && middle(item) < end);
  let end = 0;
  return [...first.filter((item) => !isNew(item)), ...pieces.filter(isNew)].sort((a, b) => middle(a) - middle(b)).flatMap((item) => {
    const start = Math.max(end, item.start);
    if (item.end <= start) return [];
    end = item.end;
    return [{ ...item, start }];
  });
}

// Combine touching windows so a filler inside a restart never causes a second cut.
function union(ranges: Span[]): Span[] {
  const merged: Span[] = [];
  for (const range of ranges.slice().sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ start: range.start, end: range.end });
  }
  return merged;
}

// A filler between two quiet stretches becomes one pause after removal. Keep quiet edges only.
function compressPauses(speech: Span[], silence: Span[]): Span[] {
  const cuts: Span[] = [];
  let index = 0;
  for (const group of union([...speech, ...silence])) {
    const first = index;
    let quiet = group.end - group.start;
    while (index < speech.length && speech[index].start < group.end) {
      quiet -= speech[index].end - speech[index].start;
      index++;
    }
    if (Math.round(quiet * RATE) <= 0.45 * RATE) {
      cuts.push(...speech.slice(first, index));
      continue;
    }
    const left = first === index ? quiet : speech[first].start - group.start;
    const right = first === index ? quiet : group.end - speech[index - 1].end;
    const head = Math.min(left, Math.max(0.12, 0.24 - right));
    const tail = Math.min(right, 0.24 - head);
    cuts.push({ start: group.start + head, end: group.end - tail });
  }
  return cuts;
}

// Compress gaps to 215 ms after the 25 ms overlap and account for each sample once.
// With phrase pauses, each pause gets its natural length for the punctuation before it instead.
// When `valleys` is provided, enforces the Pause-Only Cut Rule: every speech cut snaps into a real pause or quiet valley, never inside a word.
export function planTrim(
  duration: number,
  words: TranscribedWord[],
  silence: Span[],
  expectedLines: string[] = [],
  phrasePauses?: Span[],
  restoredStarts: readonly number[] = [],
  valleys?: QuietValley[],
): TrimReport {
  // Normalize drawn-out vocal hesitations without changing the shared detector's vocabulary.
  const fillers = detectFillers(words.map((item) =>
    /^(?:u+h+|u+m+|h+m+|m{2,}|a+h+|e+r+|e+h+|erm+)$/i.test(normalize(item.word))
      ? { ...item, word: "um" } : item));
  const excluded = new Set(fillers.flatMap((item) => [item.startIndex, item.endIndex]));
  const spoken = words.filter((_, index) => !excluded.has(index));
  const restored = new Set(restoredStarts);
  const foundRestarts = restarts(spoken, expectedLines, phrasePauses ?? []);
  const proposedRetakes = foundRestarts.cuts.filter((cut) => !restored.has(cut.start));
  const textIn = (span: Span, list: TranscribedWord[] = words): string =>
    list.filter((w) => (w.start + w.end) / 2 >= span.start - 0.02 && (w.start + w.end) / 2 <= span.end + 0.02).map((w) => w.word).join(" ");

  // Snap retakes and fillers individually so held-back boundaries are never miscounted as removed.
  const snappedRetakes = valleys
    ? snapSpeechCutsToPauses(proposedRetakes, phrasePauses ?? [], valleys, duration, words)
    : { safe: proposedRetakes, heldBack: [] };
  const snappedFillers = valleys
    ? snapSpeechCutsToPauses(fillers, phrasePauses ?? [], valleys, duration, words)
    : { safe: fillers, heldBack: [] };

  const speechCuts = union([...snappedFillers.safe, ...snappedRetakes.safe]);
  const cuts = phrasePauses ? pauseCuts(phrasePauses, speechCuts, words, duration, FADE / RATE) : compressPauses(speechCuts, silence);

  // Report only retakes and fillers that actually landed in an executed cut (never count held-back ones).
  const appliedRetakes = proposedRetakes.filter((orig, idx) => {
    const wasHeld = snappedRetakes.heldBack.includes(orig);
    if (wasHeld) return false;
    const safeSpan = valleys ? snappedRetakes.safe.find((s) => s.start <= orig.end && s.end >= orig.start) : snappedRetakes.safe[idx];
    return Boolean(safeSpan && cuts.some((c) => c.start < safeSpan.end && c.end > safeSpan.start));
  });
  const appliedFillers = fillers.filter((orig) => {
    if (snappedFillers.heldBack.includes(orig)) return false;
    const safeSpan = snappedFillers.safe.find((s) => s.start <= orig.end && s.end >= orig.start);
    return Boolean(safeSpan && cuts.some((c) => c.start < safeSpan.end && c.end > safeSpan.start));
  });

  const retakeCuts = appliedRetakes.map((cut) => ({ ...cut, text: textIn(cut, spoken) }));
  const followingKeptText = (span: Span, wordCount: number): string => {
    const startIdx = spoken.findIndex((w) => (w.start + w.end) / 2 > span.end + 0.02);
    if (startIdx < 0) return "";
    const maxEnd = Math.min(spoken.length, startIdx + Math.max(wordCount + 4, 8));
    const picked: string[] = [];
    for (let idx = startIdx; idx < maxEnd; idx++) {
      picked.push(spoken[idx].word);
      if (picked.length >= wordCount && /(?:[!?]|(?<!\.)\.)$/.test(spoken[idx].word)) break;
    }
    return picked.join(" ");
  };
  // Held-back single-word fillers/stutters (e.g. "um", "that,", "start,") stay quietly in audio instead of cluttering the ear list;
  // only multi-word retakes with a matching kept reading are shown to the person.
  const flaggedCuts: CutDecision[] = [
    ...snappedRetakes.heldBack.flatMap((span): CutDecision[] => {
      const text = textIn(span, spoken);
      const count = normalize(text).split(" ").filter(Boolean).length;
      if (count < 2) return [];
      const keptText = followingKeptText(span, count);
      if (!keptText) return [];
      return [{
        ...span,
        kind: "retake",
        text,
        keptText,
        flagged: true,
        reason: "Cut boundary falls inside speech or would cross a kept word; kept for your ear.",
      }];
    }),
    ...foundRestarts.review.flatMap((span): CutDecision[] => {
      const text = textIn(span, spoken);
      // A repeated number is one word and still worth the person's ear.
      if ((!span.number && normalize(text).split(" ").filter(Boolean).length < 2) || !span.keptText.trim()) return [];
      return [{
        start: span.start,
        end: span.end,
        kind: "retake",
        text,
        keptText: span.keptText,
        flagged: true,
        reason: span.reason,
      }];
    }),
  ].sort((a, b) => a.start - b.start);

  const cutDecisions: CutDecision[] = [
    ...cuts.map((cut): CutDecision => {
      const retake = retakeCuts.find((r) => r.start < cut.end && r.end > cut.start);
      if (retake) return { ...cut, kind: "retake", text: retake.text, reason: "Replaced by a later complete reading." };
      const filler = appliedFillers.find((f) => f.start < cut.end && f.end > cut.start);
      if (filler) return { ...cut, kind: "filler", text: textIn(filler, words), reason: "Removed hesitation inside a pause." };
      return { ...cut, kind: "pause", text: `(${(cut.end - cut.start).toFixed(1)}s pause)`, reason: "Shortened long pause." };
    }),
    ...flaggedCuts,
  ].sort((a, b) => a.start - b.start);
  const keptSegments: KeptSegment[] = [];
  let cursor = 0;
  let output = 0;
  const total = Math.round(duration * RATE);
  for (const cut of [...cuts, { start: duration, end: duration }]) {
    const stop = Math.min(total, Math.round(cut.start * RATE));
    const length = stop - cursor;
    if (length > 0) {
      const prev = keptSegments[keptSegments.length - 1];
      const fade = prev ? Math.min(FADE, Math.floor(length / 2), Math.floor((prev.end - prev.start) * RATE / 2)) : 0;
      output -= fade;
      keptSegments.push({ start: cursor / RATE, end: stop / RATE, outputStart: output / RATE,
        outputEnd: (output + length) / RATE, crossfadeSec: fade / RATE });
      output += length;
    }
    cursor = Math.round(cut.end * RATE);
  }
  if (!keptSegments.length) throw new Error("No audio remains after trimming");
  // Count source samples independently of the crossfade overlaps.
  const removed = (ranges: Span[]) => ranges.reduce((sum, item) =>
    sum + Math.round(item.end * RATE) - Math.round(item.start * RATE), 0);
  return {
    rawDurationSec: duration,
    cleanedDurationSec: output / RATE,
    removedFillers: appliedFillers.length,
    removedRetakes: appliedRetakes.length,
    retakeCuts,
    ...(flaggedCuts.length ? { flaggedCuts } : {}),
    cuts: cutDecisions,
    trimmedSilenceSec: (removed(cuts) - removed(speechCuts)) / RATE,
    keptSegments,
  };
}
