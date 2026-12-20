/**
 * File Description: Pure script-to-teleprompter deck splitter for the Guided Long-to-Short Voice Booth.
 * Inputs and outputs: Raw or tagged screenplay text -> Long and Short single-breath teleprompter decks with plain-English delivery cues.
 * Used by: editor/src/components/VoiceBoothModal.tsx, editor/server/voiceBoothRoutes.ts, and backend/voiceBoothRoutes.test.ts.
 */

/** Plain-English delivery cue displayed above each teleprompter line. */
export type DeliveryCue =
  | "CURIOUS - LEAN IN"
  | "CONVERSATIONAL"
  | "SHORT PAUSE"
  | "EMPHASIZE"
  | "PUNCHLINE";

/** Single-breath line inside a Voice Booth teleprompter deck. */
export interface TeleprompterLine {
  id: string;
  text: string;
  cue: DeliveryCue;
  wordCount: number;
  estimatedSec: number;
}

/** Complete Long + Short teleprompter decks and timing summary. */
export interface VoiceBoothDecks {
  longDeck: TeleprompterLine[];
  shortDeck: TeleprompterLine[];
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

// Strips screenplay bracket tags and non-spoken visual/heading lines so only narration remains.
function extractSpokenLines(rawScript: string): string[] {
  const out: string[] = [];
  for (const rawLine of rawScript.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) continue;
    if (/^\[(VISUAL|ON SCREEN|SFX|MUSIC|SHOT|CAMERA|NOTE)\b/i.test(trimmed)) continue;
    const cleaned = trimmed
      .replace(/^\[NARRATION\]\s*/i, "")
      .replace(/^\[VOICEOVER\]\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length > 0) out.push(cleaned);
  }
  return out;
}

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

// Assigns a plain-English delivery cue based on line position, punctuation, and rhetorical contrast.
function pickDeliveryCue(text: string, index: number, total: number): DeliveryCue {
  if (index === 0) return "CURIOUS - LEAN IN";
  if (index === total - 1) return "PUNCHLINE";
  if (text.endsWith("?")) return "CURIOUS - LEAN IN";
  if (text.endsWith("!") || /\b(never|actually|not what|secret|impossible|wrong|twist|instead)\b/i.test(text)) {
    return "EMPHASIZE";
  }
  if (/^(but|so|now|then|yet|wait)\b/i.test(text) || text.split(/\s+/).length <= 6) {
    return "SHORT PAUSE";
  }
  return "CONVERSATIONAL";
}

// Converts raw text chunks into timed TeleprompterLine records with cues.
function buildDeck(chunks: string[], prefix: "long" | "short"): TeleprompterLine[] {
  return chunks.map((text, index) => {
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    const estimatedSec = Number(((wordCount / SPEAKING_WPM) * 60).toFixed(1));
    return {
      id: `${prefix}-${index + 1}`,
      text,
      cue: pickDeliveryCue(text, index, chunks.length),
      wordCount,
      estimatedSec,
    };
  });
}

// Selects a tight, high-impact Short Reel deck (~45-60s target) preserving hook, key beats, and punchline.
function condenseToShortDeck(longChunks: string[]): string[] {
  const maxShortWords = 140;
  const totalWords = longChunks.reduce((sum, line) => sum + line.split(/\s+/).filter(Boolean).length, 0);
  if (totalWords <= maxShortWords || longChunks.length <= 6) {
    return [...longChunks];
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
      return { idx, line, words: line.split(/\s+/).filter(Boolean).length, score };
    })
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  for (const item of scored) {
    if (budget + item.words <= maxShortWords) {
      pickedIndices.add(item.idx);
      budget += item.words;
    }
  }

  return [...pickedIndices].sort((a, b) => a - b).map((idx) => longChunks[idx]);
}

// Splits a raw or tagged screenplay into Long and Short cue-tagged single-breath teleprompter decks.
export function splitScriptIntoDecks(rawScript: string): VoiceBoothDecks {
  const spokenParagraphs = extractSpokenLines(rawScript);
  const longChunks = spokenParagraphs.flatMap(splitIntoBreathChunks);
  const shortChunks = condenseToShortDeck(longChunks);

  const longDeck = buildDeck(longChunks, "long");
  const shortDeck = buildDeck(shortChunks, "short");

  const longWordCount = longDeck.reduce((sum, l) => sum + l.wordCount, 0);
  const shortWordCount = shortDeck.reduce((sum, l) => sum + l.wordCount, 0);

  return {
    longDeck,
    shortDeck,
    stats: {
      longWordCount,
      shortWordCount,
      longLineCount: longDeck.length,
      shortLineCount: shortDeck.length,
      estimatedLongSec: Number(((longWordCount / SPEAKING_WPM) * 60).toFixed(1)),
      estimatedShortSec: Number(((shortWordCount / SPEAKING_WPM) * 60).toFixed(1)),
    },
  };
}
