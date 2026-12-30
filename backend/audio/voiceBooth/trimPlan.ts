/**
 * File Description: Plan conservative sample-aligned edits for a spoken recording.
 * Inputs and outputs: Transcript, silence windows and script hints -> source and preview ranges in seconds.
 * Used by: Voice Booth autoTrim and offline tests.
 */
import { z } from "zod";
import { detectFillers } from "../../editContext/detectFillers";
import { likeness } from "../../narrationLines";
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

// Compare adjacent readings first, then check for a paused, unfinished prefix of the next reading.
export function detectRetakes(words: TranscribedWord[], expectedLines: string[] = []): Span[] {
  const script = " " + normalize(expectedLines.join(" ")) + " ";
  const parts = words.map((item) => normalize(item.word));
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
        const phrase = parts.slice(first, next).join(" ");
        if (script.includes(` ${phrase} ${phrase} `)) continue;
        // A shared opening alone is not a second complete sentence.
        if (complete && !/[.!?]$/.test(words[next + size - 1].word) && next + size < words.length) continue;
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
      if (!attempt || script.includes(` ${attempt} ${attempt} `)) continue;
      const restart = parts.slice(next, next + 16).join(" ");
      const prefix = attempt.split(" ");
      let matched = 0;
      const following = restart.split(" ");
      while (matched < prefix.length && following[matched] === prefix[matched]) matched++;
      const guided = expectedLines.length > 0 && script.includes(" " + following.slice(0, matched + 1).join(" ") + " ");
      if (matched < 2 && !(guided && matched === 1 && prefix.length === 1)) continue;
      if (matched < prefix.length && (!guided || prefix.length - matched > 2)) continue;
      if (following.length <= matched && !guided) continue;
      // Preserve complete scripted sentences even when the next sentence shares a lead-in.
      if (/[.!?]$/.test(words[next - 1].word) && (!guided || script.includes(" " + attempt + " "))) continue;
      if (matched < prefix.length && script.includes(" " + attempt + " ")) continue;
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

// Simple stem for matching inflected content words ("push" vs "pushes", "losing" vs "loses").
function stem(word: string): string {
  return word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, "") : word;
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

// Longest common subsequence count allowing exact match, stem match, or high character likeness (for ASR mishears like "if"/"its", "you"/"your").
function lcsMatches(a: readonly string[], b: readonly string[]): number {
  const m = a.length;
  const n = b.length;
  let prev = new Uint16Array(n + 1);
  let cur = new Uint16Array(n + 1);
  const similar = (x: string, y: string) =>
    x === y || stem(x) === stem(y) || (x.length >= 3 && y.length >= 3 && likeness(x, y) >= 0.72);
  for (let i = 1; i <= m; i++) {
    cur.fill(0);
    for (let j = 1; j <= n; j++) {
      if (similar(a[i - 1], b[j - 1])) cur[j] = prev[j - 1] + 1;
      else cur[j] = prev[j] >= cur[j - 1] ? prev[j] : cur[j - 1];
    }
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return prev[n];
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

/** Result of script-free retake detection: clear lossless auto-cuts vs possible retakes kept for human ear (with both texts). */
interface UnscriptedRetakeResult {
  autoCuts: Span[];
  reviewCuts: Array<Span & { keptText: string; reason: string }>;
}

const MAX_WINDOW_CLAUSES = 4;
const MAX_WINDOW_WORDS = 26;
const MAX_WINDOW_SEC = 24;

/**
 * Script-free "LAST complete reading" retake detector for unscripted talking clips:
 * - Compares joined clause windows (1 to 4 clauses, within 24 s) so repeats split by small pauses
 *   and 3-try chains are caught cleanly.
 * - Auto-cuts ONLY when zero content words, numbers, names, months/days, or negations are lost
 *   (pure beginning, broken-off dangling start with all payload repeated, or exact/lossless full retake).
 * - Flags near-identical complete sentences (ASR mishears, changed small words, changed numbers),
 *   pause-split repeats with added detail, and rephrased retries in `reviewCuts` with BOTH texts
 *   so the person hears and decides in one click without ever losing a meant sentence silently.
 */
export function detectUnscriptedRetakes(words: TranscribedWord[], pauses: Span[] = []): UnscriptedRetakeResult {
  const clauses = spokenClauses(words, pauses);
  if (clauses.length < 2) return { autoCuts: [], reviewCuts: [] };
  const autoCuts: Span[] = [];
  const reviewCuts: Array<Span & { keptText: string; reason: string }> = [];

  const rangeItems = (from: number, to: number) =>
    words.slice(from, to).flatMap((w, wordIdx) =>
      w.word.trim().split(/\s+/).filter(Boolean).map((raw, subIdx) => ({
        raw,
        norm: normalize(raw),
        midClauseCap: (wordIdx > 0 || subIdx > 0) && /^[A-Z]/.test(raw),
      })),
    ).filter((item) => item.norm.length > 0);

  const rangeText = (from: number, to: number) => words.slice(from, to).map((w) => w.word).join(" ");

  const isProtectedExact = (item: { norm: string; midClauseCap: boolean }) =>
    NUMBER_WORDS.has(item.norm) || /\d/.test(item.norm) || MONTH_DAY_WORDS.has(item.norm)
    || NEGATION_WORDS.has(item.norm) || item.midClauseCap;

  const isCompleteRange = (to: number, norms: string[]) => {
    const lastWord = words[to - 1].word;
    const lastNorm = norms[norms.length - 1] ?? "";
    return /(?:[!?]|(?<!\.)\.)$/.test(lastWord) && !DANGLING_END.has(lastNorm);
  };

  for (let i = 0; i < clauses.length - 1; i++) {
    let bestAuto: { endClause: number; span: Span; score: number } | null = null;
    let bestReview: { endClause: number; span: Span; keptText: string; reason: string; score: number } | null = null;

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
      const contentA = new Set(itemsA.filter((x) => !FUNCTION_WORDS.has(x.norm)).map((x) => stem(x.norm)));

      // Allow comparing against the immediate next window, or skipping one short <=3-word interjection ("sorry", "wait") for flagging.
      const bStarts = [j + 1];
      if (j + 2 < clauses.length && clauses[j + 1].to - clauses[j + 1].from <= 3) {
        bStarts.push(j + 2);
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
          let lostNumber = false;
          let lostContent = false;
          for (const item of itemsA) {
            if (isProtectedExact(item)) {
              if (!exactB.has(item.norm)) {
                lostProtected = true;
                if (NUMBER_WORDS.has(item.norm) || /\d/.test(item.norm)) lostNumber = true;
              }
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

          // 2. Flagging ("Needs your ear", NEVER auto-removed): catches complete sentences with 1-2 misheard/changed words,
          //    multi-clause pause-split repeats, changed numbers, and rephrased retries.
          const contentB = new Set(itemsB.filter((x) => !FUNCTION_WORDS.has(x.norm)).map((x) => stem(x.norm)));
          let sharedContent = 0;
          for (const c of contentA) if (contentB.has(c)) sharedContent++;

          const lcs = lcsMatches(ta, tb);
          const coverA = lcs / ta.length;
          const coverB = lcs / tb.length;
          const charSim = joinedBigramSim(ta, tb);

          const nearSameSentence =
            ta.length >= 4 && tb.length >= 4 && (
              // Two+ shared content words with strong ordered overlap or joined-word similarity (catches "you or pin" / "your pin", "if own" / "its own", "...in the time" / "...in the sky").
              (sharedContent >= 2 && ((coverA >= 0.62 && coverB >= 0.45) || (charSim >= 0.72 && coverA >= 0.52) || (sharedLead >= 2 && coverA >= 0.6)))
              // Pause-split complete try whose words all appear in a longer following reading ("It shifts | all four together." / "It shifts all four times together until...").
              || (allPayloadInB && sharedContent >= 2 && sharedLead >= 2 && coverA >= 0.75)
              // Short sentence with identical 3+ word opening and a changed number ("It drifts by the sixth." / "It drifts by about 38 millionth.").
              || (lostNumber && sharedLead >= 3 && sharedContent >= 1 && (coverA >= 0.55 || charSim >= 0.6))
            );

          const rephrasedBroken =
            !completeA && !lostProtected && (
              (danglingA && sharedLead >= 2)
              || (sharedLead >= 1 && sharedContent >= 2 && ta.length <= 10)
            );

          if (nearSameSentence || rephrasedBroken) {
            const score = lcs * 3 + sharedContent * 4 + coverB * 6 + (charSim >= 0.75 ? 4 : 0) - (bStart > j + 1 ? 2 : 0) - Math.abs(tb.length - ta.length) * 0.25;
            if (!bestReview || score > bestReview.score) {
              bestReview = {
                endClause: j,
                span: spanA,
                keptText: rangeText(bFrom, bTo),
                reason: nearSameSentence
                  ? "Possible repeated line with word or number differences; both kept for your ear."
                  : "Possible rephrased restart: shares opening with the next line but has different words; kept for your ear.",
                score,
              };
            }
          }
        }
      }
    }

    if (bestAuto) {
      autoCuts.push(bestAuto.span);
      i = bestAuto.endClause;
    } else if (bestReview) {
      reviewCuts.push({
        ...bestReview.span,
        keptText: bestReview.keptText,
        reason: bestReview.reason,
      });
      i = bestReview.endClause;
    }
  }
  return { autoCuts, reviewCuts };
}

// Every restart of a reading: exact repeats, clear unscripted retakes, and with a script also tries that were broken off or said a little differently.
function restarts(words: TranscribedWord[], expectedLines: string[], pauses: Span[] = []): { cuts: Span[]; review: Array<Span & { keptText: string; reason: string }> } {
  const tries = falseStarts(words, expectedLines);
  const left = words.filter((_, i) => !tries.some(({ from, to }) => i >= from && i < to));
  const unscripted = expectedLines.length === 0 ? detectUnscriptedRetakes(left, pauses) : { autoCuts: [], reviewCuts: [] };
  const all = [
    ...tries.map(({ from, to }) => ({ start: words[from].start, end: words[to - 1].end })),
    ...detectRetakes(left, expectedLines),
    ...unscripted.autoCuts,
  ];
  // A try that holds a smaller repeat is one restart; two tries after each other stay two, so each can be restored.
  const out: Span[] = [];
  for (const cut of all.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out[out.length - 1];
    if (last && cut.start < last.end) last.end = Math.max(last.end, cut.end);
    else out.push({ ...cut });
  }
  const review = unscripted.reviewCuts.filter((r) => !out.some((c) => c.start < r.end && c.end > r.start));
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
  const flaggedCuts: CutDecision[] = [
    ...snappedRetakes.heldBack.map((span): CutDecision => ({
      ...span,
      kind: "retake",
      text: textIn(span, spoken),
      flagged: true,
      reason: "Cut boundary falls inside speech or would cross a kept word; kept for your ear.",
    })),
    ...snappedFillers.heldBack.map((span): CutDecision => ({
      ...span,
      kind: "filler",
      text: textIn(span, words),
      flagged: true,
      reason: "Filler sits inside continuous speech with no safe pause; kept for your ear.",
    })),
    ...foundRestarts.review.map((span): CutDecision => ({
      start: span.start,
      end: span.end,
      kind: "retake",
      text: textIn(span, spoken),
      keptText: span.keptText,
      flagged: true,
      reason: span.reason,
    })),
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
