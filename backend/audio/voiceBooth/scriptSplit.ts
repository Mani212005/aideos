/**
 * File Description: Turn spoken screenplay or Markdown prose into full and short reading decks.
 * Inputs and outputs: Script text -> ordered breath lines with delivery cues and estimated seconds.
 * Used by: Voice Booth teleprompter and voice-clean.
 */
import { splitIntoSentences } from "../../narrationFlow";
import { extractSpokenBlocks } from "../../scriptIntake";

export interface ReadingLine {
  text: string;
  cue: "CURIOUS - LEAN IN" | "CONVERSATIONAL" | "SHORT PAUSE" | "PUNCHLINE" | "HOOK - LEAN IN";
  estimatedDurationSec: number;
}

export interface ReadingDecks {
  longDeck: ReadingLine[];
  shortDeck: ReadingLine[];
}

// Keep spoken link labels and discard Markdown layout, images and fenced code.
function spokenText(script: string): string[] {
  const prose = script.replace(/^```[^\n]*\n[\s\S]*?^```.*$/gm, "")
    .replace(/^\s*#{1,6}\s+.*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-+*>]|\d+[.)])\s+/gm, "");
  return extractSpokenBlocks(prose).map((block) => block.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
}

// Prefer clause breaks, keeping even unpunctuated lines within one breath.
function breaths(sentence: string): string[] {
  const words = sentence.split(/\s+/);
  const result: string[] = [];
  for (let i = 0; i < words.length;) {
    let count = Math.min(13, words.length - i);
    if (words.length - i > 13) {
      const clause = words.slice(i + 4, i + 13).reverse().findIndex((word) => /[,;:]$/.test(word));
      count = clause >= 0 ? 13 - clause : Math.min(12, words.length - i - 4);
    }
    result.push(words.slice(i, i + count).join(" "));
    i += count;
  }
  return result;
}

// Select complete sentences in source order, reserving the opening and closing first.
function reelSentences(sentences: string[]): string[] {
  // Very long run-ons need breath boundaries before sentence selection.
  sentences = sentences.flatMap((line) => line.split(/\s+/).length > 24 ? breaths(line) : [line]);
  const sizes = sentences.map((sentence) => sentence.split(/\s+/).length);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (total <= 135 && total * 0.4 + sentences.length * 0.15 <= 60) return sentences;
  const last = sentences.length - 1;
  const keep = new Set([0, last]);
  let budget = 132 - sizes[0] - sizes[last];
  let seconds = 60 - (sizes[0] + sizes[last]) * 0.4 - 0.3;
  // Give turns and questions priority over supporting detail.
  for (const priority of [true, false]) {
    for (let i = 1; i < last; i++) {
      const turn = /^(but|so|instead|because|then|until)\b|\?$/i.test(sentences[i]);
      const cost = sizes[i] * 0.4 + breaths(sentences[i]).length * 0.15;
      if (turn === priority && sizes[i] <= budget && cost <= seconds) {
        seconds -= cost;
        keep.add(i);
        budget -= sizes[i];
      }
    }
  }
  return sentences.filter((_, i) => keep.has(i));
}

// Estimate speech at 150 words per minute plus a short breath at each line ending.
function deck(sentences: string[], short: boolean): ReadingLine[] {
  const lines = sentences.flatMap(breaths);
  return lines.map((text, i) => ({
    text,
    cue: short && i === 0 ? "HOOK - LEAN IN" : i === lines.length - 1 ? "PUNCHLINE"
      : /\?$/.test(text) ? "CURIOUS - LEAN IN" : /[,;:]$/.test(text) ? "SHORT PAUSE" : "CONVERSATIONAL",
    estimatedDurationSec: Number((text.split(/\s+/).length * 0.4 + 0.15).toFixed(2)),
  }));
}

// Keep short scripts intact rather than padding them with invented narration.
export function scriptSplit(script: string): ReadingDecks {
  const sentences = spokenText(script).flatMap(splitIntoSentences);
  return { longDeck: deck(sentences, false), shortDeck: deck(reelSentences(sentences), true) };
}
