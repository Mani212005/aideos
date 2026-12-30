/**
 * File Description: Splits what a script says into the lines the Voice Booth shows for reading, for the film and for a Short of it. Drawing notes, on-screen words and stage directions are never among them, and unclear lines are returned separately so none are lost silently.
 * Inputs and outputs: Raw or tagged screenplay text (and optional film-specific Short lines) -> Long and Short single-breath teleprompter decks, unclear lines and timing summary.
 * Used by: editor/src/components/VoiceBoothModal.tsx, backend/preview/voiceBoothRoutes.ts, and backend/voiceBoothRoutes.test.ts.
 */

import { extractSpokenWithSkipped, type SkippedSpokenLine } from "../../scriptIntake";

/** Single-breath line inside a Voice Booth teleprompter deck. */
export interface TeleprompterLine {
  id: string;
  text: string;
  wordCount: number;
  estimatedSec: number;
}

/** Complete Long + Short teleprompter decks, unclear lines and timing summary. */
export interface VoiceBoothDecks {
  longDeck: TeleprompterLine[];
  shortDeck: TeleprompterLine[];
  /** Indices into longDeck chosen automatically for the Short (empty when the Short uses its own script). */
  shortIndices: number[];
  /** Lines omitted because it was unclear whether they should be read aloud. */
  notReadAloud: SkippedSpokenLine[];
  /** Spoken blocks in document order, used to restore an unclear line at its original place. */
  spokenBlocks: string[];
  stats: {
    longWordCount: number;
    shortWordCount: number;
    longLineCount: number;
    shortLineCount: number;
    estimatedLongSec: number;
    estimatedShortSec: number;
  };
}

const SPEAKING_WPM = 165;
const MAX_WORDS_PER_BREATH = 16;

// Breaks a spoken paragraph into natural single-breath chunks of up to MAX_WORDS_PER_BREATH words.
function splitIntoBreathChunks(paragraph: string): string[] {
  const sentences = paragraph
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const sentence of sentences) {
    const words = sentence.split(/\s+/).filter(Boolean);
    if (words.length <= MAX_WORDS_PER_BREATH) {
      chunks.push(sentence);
      continue;
    }
    // Split long sentences at commas/colons/semicolons first, then fall back to balanced halves.
    const clauses = sentence.split(/(?<=[,;:])\s+/).filter(Boolean);
    let current = "";
    for (const clause of clauses) {
      const candidate = current ? `${current} ${clause}` : clause;
      if (candidate.split(/\s+/).length <= MAX_WORDS_PER_BREATH) {
        current = candidate;
      } else {
        if (current) chunks.push(current);
        const clauseWords = clause.split(/\s+/);
        if (clauseWords.length <= MAX_WORDS_PER_BREATH) {
          current = clause;
        } else {
          for (let i = 0; i < clauseWords.length; i += MAX_WORDS_PER_BREATH) {
            chunks.push(clauseWords.slice(i, i + MAX_WORDS_PER_BREATH).join(" "));
          }
          current = "";
        }
      }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}

/** Converts spoken paragraphs or lines into timed single-breath TeleprompterLine records. */
function buildDeck(paragraphs: readonly string[], prefix: "long" | "short"): TeleprompterLine[] {
  const chunks = paragraphs.flatMap(splitIntoBreathChunks);
  return chunks.map((text, index) => {
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    const estimatedSec = Number(((wordCount / SPEAKING_WPM) * 60).toFixed(1));
    return {
      id: `${prefix}-${index + 1}`,
      text,
      wordCount,
      estimatedSec,
    };
  });
}

/** Computes word count, line count and estimated reading time for a deck. */
export function deckTiming(deck: readonly TeleprompterLine[]): { wordCount: number; lineCount: number; estimatedSec: number } {
  const wordCount = deck.reduce((sum, l) => sum + l.wordCount, 0);
  return {
    wordCount,
    lineCount: deck.length,
    estimatedSec: Number(((wordCount / SPEAKING_WPM) * 60).toFixed(1)),
  };
}

/** Selects the indices of a tight, high-impact Short deck (~45-60s target) preserving hook, key beats, and closing line. */
function condenseShortIndices(longChunks: readonly string[]): number[] {
  const maxShortWords = 140;
  const totalWords = longChunks.reduce((sum, line) => sum + line.split(/\s+/).filter(Boolean).length, 0);
  if (totalWords <= maxShortWords || longChunks.length <= 6) {
    return longChunks.map((_, idx) => idx);
  }

  const pickedIndices = new Set<number>([0, longChunks.length - 1]);
  let budget =
    longChunks[0].split(/\s+/).filter(Boolean).length +
    longChunks[longChunks.length - 1].split(/\s+/).filter(Boolean).length;

  // Score middle lines by hook/contrast/number density so the short reel stays self-contained.
  const scored = longChunks
    .slice(1, -1)
    .map((line, offset) => {
      const idx = offset + 1;
      let score = 0;
      if (line.endsWith("?") || line.endsWith("!")) score += 3;
      if (/\d/.test(line)) score += 2;
      if (/\b(but|instead|prove|secret|actually|wrong|right|not what|because)\b/i.test(line)) score += 2;
      return { idx, words: line.split(/\s+/).filter(Boolean).length, score };
    })
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  for (const item of scored) {
    if (budget + item.words <= maxShortWords) {
      pickedIndices.add(item.idx);
      budget += item.words;
    }
  }

  return [...pickedIndices].sort((a, b) => a - b);
}

/** Builds VoiceBoothDecks from already-extracted spoken blocks (plus optional film Short lines and unclear lines). */
export function decksFromSpokenBlocks(
  spokenBlocks: readonly string[],
  options: { notReadAloud?: SkippedSpokenLine[]; shortScriptLines?: readonly string[] } = {},
): VoiceBoothDecks {
  const longDeck = buildDeck(spokenBlocks, "long");
  const hasOwnShort = Boolean(options.shortScriptLines && options.shortScriptLines.length > 0);
  const shortIndices = hasOwnShort ? [] : condenseShortIndices(longDeck.map((line) => line.text));
  const shortDeck = hasOwnShort
    ? buildDeck(options.shortScriptLines!, "short")
    : shortIndices.map((idx, pos) => ({ ...longDeck[idx], id: `short-${pos + 1}` }));

  const longStats = deckTiming(longDeck);
  const shortStats = deckTiming(shortDeck);

  return {
    longDeck,
    shortDeck,
    shortIndices,
    notReadAloud: options.notReadAloud ?? [],
    spokenBlocks: [...spokenBlocks],
    stats: {
      longWordCount: longStats.wordCount,
      shortWordCount: shortStats.wordCount,
      longLineCount: longStats.lineCount,
      shortLineCount: shortStats.lineCount,
      estimatedLongSec: longStats.estimatedSec,
      estimatedShortSec: shortStats.estimatedSec,
    },
  };
}

/** Splits what a raw or tagged screenplay says, never its drawing notes, on-screen words or stage directions, into Long and Short single-breath teleprompter decks. */
export function splitScriptIntoDecks(
  rawScript: string,
  options: { shortScriptLines?: readonly string[] } = {},
): VoiceBoothDecks {
  const { spoken, skipped } = extractSpokenWithSkipped(rawScript);
  return decksFromSpokenBlocks(spoken, { notReadAloud: skipped, shortScriptLines: options.shortScriptLines });
}
