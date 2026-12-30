/**
 * File Description: Plan conservative sample-aligned edits for a spoken recording.
 * Inputs and outputs: Transcript, silence windows and script hints -> source and preview ranges in seconds.
 * Used by: Voice Booth autoTrim and offline tests.
 */
import { z } from "zod";
import { detectFillers } from "../../editContext/detectFillers";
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
  /** True when the cut boundary sat inside voiced speech with no quiet valley and was held back for human review. */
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

// Common stop words ignored when checking whether two unscripted tries share content words.
const FUNCTION_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "so", "if", "of", "to", "in", "on", "at", "by", "for", "from", "with",
  "is", "are", "was", "were", "be", "been", "being", "it", "its", "this", "that", "these", "those",
  "i", "you", "we", "they", "he", "she", "my", "your", "our", "their", "as", "not", "no", "just", "very",
]);

// Words that cannot end a complete English sentence on their own (signal a broken-off false start).
const DANGLING_END = new Set([
  "a", "an", "the", "and", "or", "but", "so", "if", "because", "when", "while", "that", "which", "who",
  "to", "of", "in", "on", "at", "by", "for", "from", "with", "into", "about", "like", "is", "are", "was", "were",
]);

// Simple stem for matching rephrased retries ("push" vs "pushes", "losing" vs "loses").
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

/**
 * Script-free "LAST complete reading" retake detector for unscripted talking clips:
 * - Drops broken-off sentence starts followed by a restart sharing >= 2 opening words (or same opening word + >= 2 shared stemmed content words).
 * - Drops earlier near-identical complete readings (>= 80% token overlap) when the speaker records a full sentence again.
 * - Preserves distinct complete sentences ("We go north." / "We go south.", "We are." / "We are ready").
 */
export function detectUnscriptedRetakes(words: TranscribedWord[], pauses: Span[] = []): Span[] {
  const clauses = spokenClauses(words, pauses);
  if (clauses.length < 2) return [];
  const cuts: Span[] = [];
  const normTokens = (c: { from: number; to: number }) =>
    words.slice(c.from, c.to).flatMap((w) => normalize(w.word).split(" ").filter(Boolean));
  const isCompleteSentence = (c: { from: number; to: number }, tokens: string[]) => {
    const lastWord = words[c.to - 1].word;
    const lastNorm = tokens[tokens.length - 1] ?? "";
    return /(?:[!?]|(?<!\.)\.)$/.test(lastWord) && !DANGLING_END.has(lastNorm);
  };

  for (let i = 0; i < clauses.length - 1; i++) {
    const a = clauses[i];
    const b = clauses[i + 1];
    const ta = normTokens(a);
    const tb = normTokens(b);
    if (ta.length < 2 || tb.length < 2) continue;

    // Count shared opening words.
    let sharedLead = 0;
    while (sharedLead < ta.length && sharedLead < tb.length && ta[sharedLead] === tb[sharedLead]) sharedLead++;

    // Count shared stemmed content words between A and B.
    const contentA = new Set(ta.filter((w) => !FUNCTION_WORDS.has(w)).map(stem));
    const contentB = new Set(tb.filter((w) => !FUNCTION_WORDS.has(w)).map(stem));
    let sharedContent = 0;
    for (const c of contentA) if (contentB.has(c)) sharedContent++;

    const completeA = isCompleteSentence(a, ta);
    const lastNormA = ta[ta.length - 1] ?? "";
    const danglingA = DANGLING_END.has(lastNormA);

    // Case 1: Full sentence spoken twice (exact or near-exact retake >= 80% token match, >= 4 words).
    if (completeA) {
      if (ta.length >= 4 && tb.length >= 4 && sharedLead >= 2) {
        const setB = new Set(tb.map(stem));
        const matched = ta.filter((w) => setB.has(stem(w))).length;
        if (matched / Math.max(ta.length, tb.length) >= 0.8) {
          cuts.push({ start: words[a.from].start, end: words[a.to - 1].end });
        }
      }
      continue;
    }

    // Case 2: Incomplete / broken-off clause restarted in B (or chained through B into C).
    // Check B directly, and if B is itself an incomplete retry, also compare against the following clause C.
    const nextCompleteB = isCompleteSentence(b, tb);
    const rephrasedRestart = sharedLead >= 2 && (tb.length >= ta.length || danglingA || !nextCompleteB);
    const thematicRestart = sharedLead >= 1 && sharedContent >= 2 && ta.length <= 10 && (tb.length >= ta.length || !nextCompleteB);
    if (rephrasedRestart || thematicRestart) {
      cuts.push({ start: words[a.from].start, end: words[a.to - 1].end });
    }
  }
  return cuts;
}

// Every restart of a reading: exact repeats, unscripted broken-off/full retakes, and with a script also tries that were broken off or said a little differently.
function restarts(words: TranscribedWord[], expectedLines: string[], pauses: Span[] = []): Span[] {
  const tries = falseStarts(words, expectedLines);
  const left = words.filter((_, i) => !tries.some(({ from, to }) => i >= from && i < to));
  const unscripted = expectedLines.length === 0 ? detectUnscriptedRetakes(left, pauses) : [];
  const all = [
    ...tries.map(({ from, to }) => ({ start: words[from].start, end: words[to - 1].end })),
    ...detectRetakes(left, expectedLines),
    ...unscripted,
  ];
  // A try that holds a smaller repeat is one restart; two tries after each other stay two, so each can be restored.
  const out: Span[] = [];
  for (const cut of all.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out[out.length - 1];
    if (last && cut.start < last.end) last.end = Math.max(last.end, cut.end);
    else out.push({ ...cut });
  }
  return out;
}

/**
 * Merges words heard in independent utterance islands (-mc 0) back into a whole-file transcript when
 * the whole-file recognizer smoothed away a repeated word or false start.
 */
export function mergeVerbatimIslands(first: TranscribedWord[], islands: TranscribedWord[], pauses: Span[] = []): TranscribedWord[] {
  if (!islands.length) return first;
  const known = restarts(first, [], pauses);
  const islandRetakes = restarts(islands, [], pauses);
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
  const known = restarts(first, expectedLines);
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
  const retakes = restarts(spoken, expectedLines, phrasePauses ?? []).filter((cut) => !restored.has(cut.start));
  const textIn = (span: Span): string =>
    words.filter((w) => (w.start + w.end) / 2 >= span.start - 0.02 && (w.start + w.end) / 2 <= span.end + 0.02).map((w) => w.word).join(" ");
  let cursorWord = 0;
  const retakeCuts = retakes.map((cut) => {
    while (cursorWord < spoken.length && spoken[cursorWord].start < cut.start) cursorWord++;
    const first = cursorWord;
    while (cursorWord < spoken.length && spoken[cursorWord].end <= cut.end) cursorWord++;
    return { ...cut, text: spoken.slice(first, cursorWord).map((w) => w.word).join(" ") };
  });
  const rawSpeechCuts = union([...fillers, ...retakes]);
  const snapped = valleys
    ? snapSpeechCutsToPauses(rawSpeechCuts, phrasePauses ?? [], valleys, duration)
    : { safe: rawSpeechCuts, heldBack: [] };
  const speechCuts = snapped.safe;
  const flaggedCuts: CutDecision[] = snapped.heldBack.map((span) => ({
    ...span,
    kind: retakes.some((r) => r.start < span.end && r.end > span.start) ? "retake" : "filler",
    text: textIn(span),
    flagged: true,
    reason: "Cut boundary falls inside spoken audio with no measured pause; kept for human review.",
  }));
  const cuts = phrasePauses ? pauseCuts(phrasePauses, speechCuts, words, duration, FADE / RATE) : compressPauses(speechCuts, silence);
  const cutDecisions: CutDecision[] = [
    ...cuts.map((cut): CutDecision => {
      const retake = retakeCuts.find((r) => r.start < cut.end && r.end > cut.start);
      if (retake) return { ...cut, kind: "retake", text: retake.text, reason: "Replaced by a later complete reading." };
      const filler = fillers.find((f) => f.start < cut.end && f.end > cut.start);
      if (filler) return { ...cut, kind: "filler", text: textIn(filler), reason: "Removed hesitation inside a pause." };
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
    removedFillers: fillers.length,
    removedRetakes: retakes.length,
    retakeCuts,
    ...(flaggedCuts.length ? { flaggedCuts } : {}),
    cuts: cutDecisions,
    trimmedSilenceSec: (removed(cuts) - removed(speechCuts)) / RATE,
    keptSegments,
  };
}
