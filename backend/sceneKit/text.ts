/**
 * File Description: Shared text manipulation helpers for the scene-film kit.
 * Inputs and outputs: text strings and format options -> formatted, sanitized text strings.
 * Used by: backend/sceneKit/canvas.ts, backend/sceneKit/timing.ts, backend/review/criteria.ts.
 */

// Lowercases a word and strips everything but letters and digits, for matching spoken to scripted.
export function norm(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// The matchable words of a cue phrase: split on spaces, normalised, empty ones dropped.
export function phraseWords(phrase: string): string[] {
  return phrase.split(/\s+/).map(norm).filter(Boolean);
}

// The index of every place in the timed words where the wanted words (from phraseWords) are spoken in a row.
export function phraseStarts(words: ReadonlyArray<{ word: string }>, wanted: readonly string[]): number[] {
  const starts: number[] = [];
  for (let i = 0; i + wanted.length <= words.length; i++) {
    if (wanted.every((w, k) => norm(words[i + k].word) === w)) starts.push(i);
  }
  return starts;
}

// Strips the spoken-span `{n}` suffix off a display token.
export function bare(token: string): string {
  return token.replace(/\{\d+\}$/, "");
}

// Strips all display markup (accent stars and `{n}` spoken-span suffixes) so a token is measured as drawn.
export function shape(token: string): string {
  return bare(token).replace(/\*/g, "");
}
