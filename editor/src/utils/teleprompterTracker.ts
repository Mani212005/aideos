/**
 * File Description: Pure forward-only speech-to-script word tracker for the Hands-Free Live Karaoke Teleprompter in Voice Booth.
 * Inputs and outputs: TeleprompterLine decks and interim/final spoken transcripts -> tokenized script words and smoothly advancing active word/line indices.
 * Used by: editor/src/components/VoiceBoothModal.tsx and backend/voiceBoothRoutes.test.ts.
 */

import type { TeleprompterLine } from "./voiceBoothSplitter";

/** One displayable word token inside a continuous teleprompter script. */
export interface TeleprompterToken {
  globalIndex: number;
  lineIndex: number;
  wordIndexInLine: number;
  display: string;
  normalized: string;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from",
  "has", "he", "in", "is", "it", "its", "of", "on", "or", "so", "that",
  "the", "to", "was", "we", "with",
]);

// Normalizes a spoken or script word to lowercase alphanumeric text for punctuation-insensitive matching.
export function normalizeSpokenWord(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

// Flattens a teleprompter deck into an ordered list of word tokens preserving line and word positions.
export function tokenizeDeck(lines: readonly TeleprompterLine[]): TeleprompterToken[] {
  const tokens: TeleprompterToken[] = [];
  let globalIndex = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const rawWords = lines[lineIndex].text.split(/\s+/).filter(Boolean);
    for (let wordIndexInLine = 0; wordIndexInLine < rawWords.length; wordIndexInLine++) {
      const display = rawWords[wordIndexInLine];
      tokens.push({
        globalIndex,
        lineIndex,
        wordIndexInLine,
        display,
        normalized: normalizeSpokenWord(display),
      });
      globalIndex++;
    }
  }
  return tokens;
}

// Computes Levenshtein edit distance bounded early for short fuzzy speech-recognition tolerance.
function editDistanceAtMostOne(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < la || j < lb) edits++;
  return edits <= 1;
}

// Checks whether a recognized spoken word matches a script token (exact, prefix for >=4 chars, or 1-edit fuzzy for >=5 chars).
export function wordsMatchFuzzy(spoken: string, target: string): boolean {
  if (!spoken || !target) return false;
  if (spoken === target) return true;
  if (spoken.length >= 4 && target.length >= 4) {
    if (spoken.startsWith(target) || target.startsWith(spoken)) return true;
  }
  if (spoken.length >= 5 && target.length >= 5) {
    return editDistanceAtMostOne(spoken, target);
  }
  return false;
}

// Advances the active word cursor forward-only within a lookahead window against the latest spoken transcript.
export function advanceWordCursor(
  tokens: readonly TeleprompterToken[],
  currentIndex: number,
  spokenTranscript: string,
  lookahead = 14,
): number {
  if (tokens.length === 0) return 0;
  const clamped = Math.max(0, Math.min(tokens.length - 1, currentIndex));
  const spokenWords = spokenTranscript
    .split(/\s+/)
    .map(normalizeSpokenWord)
    .filter(Boolean);
  if (spokenWords.length === 0) return clamped;

  const tail = spokenWords.slice(-8);
  const windowEnd = Math.min(tokens.length - 1, clamped + Math.max(2, lookahead));
  let bestIndex = clamped;

  // Prefer consecutive 2-word bigram matches so common words ("the", "a") never jump ahead prematurely.
  for (let s = 0; s < tail.length - 1; s++) {
    const w0 = tail[s];
    const w1 = tail[s + 1];
    for (let t = clamped; t < windowEnd; t++) {
      if (wordsMatchFuzzy(w0, tokens[t].normalized) && wordsMatchFuzzy(w1, tokens[t + 1].normalized)) {
        if (t + 1 > bestIndex) bestIndex = t + 1;
      }
    }
  }
  if (bestIndex > clamped) return bestIndex;

  // Otherwise match the latest spoken word: stop words only advance on the immediate next token,
  // while distinctive words can advance within the lookahead window.
  const latest = tail[tail.length - 1];
  const isStop = STOP_WORDS.has(latest) || latest.length < 4;
  const maxStep = isStop ? Math.min(windowEnd, clamped + 1) : windowEnd;
  for (let t = clamped; t <= maxStep; t++) {
    if (wordsMatchFuzzy(latest, tokens[t].normalized)) {
      return t;
    }
  }

  return clamped;
}
