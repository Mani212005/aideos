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
import { pauseCuts } from "./speechPauses";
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

// Every restart of a reading: exact repeats, and with the script also tries that were broken off or said a little differently.
function restarts(words: TranscribedWord[], expectedLines: string[]): Span[] {
  const tries = falseStarts(words, expectedLines);
  const left = words.filter((_, i) => !tries.some(({ from, to }) => i >= from && i < to));
  const all = [...tries.map(({ from, to }) => ({ start: words[from].start, end: words[to - 1].end })), ...detectRetakes(left, expectedLines)];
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
export function planTrim(
  duration: number, words: TranscribedWord[], silence: Span[], expectedLines: string[] = [], phrasePauses?: Span[], restoredStarts: readonly number[] = [],
): TrimReport {
  // Normalize drawn-out vocal hesitations without changing the shared detector's vocabulary.
  const fillers = detectFillers(words.map((item) =>
    /^(?:u+h+|u+m+|h+m+|m{2,}|a+h+|e+r+|e+h+|erm+)$/i.test(normalize(item.word))
      ? { ...item, word: "um" } : item));
  const excluded = new Set(fillers.flatMap((item) => [item.startIndex, item.endIndex]));
  const spoken = words.filter((_, index) => !excluded.has(index));
  const restored = new Set(restoredStarts);
  const retakes = restarts(spoken, expectedLines).filter((cut) => !restored.has(cut.start));
  let cursorWord = 0;
  const retakeCuts = retakes.map((cut) => {
    while (cursorWord < spoken.length && spoken[cursorWord].start < cut.start) cursorWord++;
    const first = cursorWord;
    while (cursorWord < spoken.length && spoken[cursorWord].end <= cut.end) cursorWord++;
    return { ...cut, text: spoken.slice(first, cursorWord).map((w) => w.word).join(" ") };
  });
  const speechCuts = union([...fillers, ...retakes]);
  const cuts = phrasePauses ? pauseCuts(phrasePauses, speechCuts, words, duration, FADE / RATE) : compressPauses(speechCuts, silence);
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
  return { rawDurationSec: duration, cleanedDurationSec: output / RATE, removedFillers: fillers.length,
    removedRetakes: retakes.length, retakeCuts, trimmedSilenceSec: (removed(cuts) - removed(speechCuts)) / RATE, keptSegments };
}
