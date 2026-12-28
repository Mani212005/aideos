/**
 * File Description: Where Chrome may break a line inside plain Latin text with `white-space: normal`, `line-break: auto` and `word-break: normal` (Blink's break table over ICU's UAX 14 rules): for each pair of neighbouring characters, whether a line may end between them. Covers the printable ASCII characters; any other character is reported as unsupported so the caller refuses the text rather than guess. The table was read off Chrome's own layout, a 1 px wide box in which every break opportunity ends a line, over every ASCII pair and triple and 40000 longer strings, and agrees with it on all of them. Pure: no I/O.
 * Inputs and outputs: a string of single-space separated words -> for each index i, whether a line may break between character i and i + 1, or the first character not supported.
 * Used by: backend/renderIr/emitBody.ts (the Body block's measured line breaking, bodyLayout), backend/renderIr/emitTokenStrip.ts (the caption check), backend/renderIr/emitSupport.ts (nativeSupport).
 */

/** The characters a line may end before once it has passed a mark of BREAK_BEFORE_OPENER; letters, digits, `/`, quotes and `$` never start a line there. */
const OPENERS = "([{<";
/** After one of these a line may end before an opener (`(`, `[`, `{`, `<`) and nowhere else (Blink breaks `"a." "(b)"` but not `"a.b"`). */
const BREAK_BEFORE_OPENER = ".,;:!\")]}&%#+=>*~|\\";
/** After `?` a line may end before any character but a closing or terminal mark, a quote or `/`. */
const NO_BREAK_AFTER_QUESTION = ".,;:!?')\"]}/";
/** After `-` a line may end before any character but a terminal or closing mark, `/`, `$` or (see `hyphenBeforeDigit`) a digit. */
const NO_BREAK_AFTER_HYPHEN = ".,;:!?)]}/$";

/** Whether a character is one of the printable ASCII characters this module knows. */
function known(ch: string): boolean {
  return ch.length === 1 && ch >= " " && ch <= "~";
}

/** The first character of `text` whose line breaks are not known, or undefined when every one is. */
export function firstUnsupportedBreakChar(text: string): string | undefined {
  for (const ch of text) if (!known(ch)) return ch;
  return undefined;
}

/** Whether a character is a letter or a digit. */
function alphanumeric(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9");
}

/** Whether a line may end between the non-space characters `a` and `b`, with `x` the character before `a` (a hyphen before a digit breaks only after a letter or digit). */
function breaksBetween(x: string | undefined, a: string, b: string): boolean {
  if (alphanumeric(a)) return false;
  if (a === "?") return !NO_BREAK_AFTER_QUESTION.includes(b);
  if (a === "-") return b >= "0" && b <= "9" ? x !== undefined && alphanumeric(x) : !NO_BREAK_AFTER_HYPHEN.includes(b);
  return OPENERS.includes(b) && BREAK_BEFORE_OPENER.includes(a);
}

/**
 * Whether a line may end between each character of `text` and the next (index i is the pair i, i + 1; the text must be all
 * known characters and its white space single spaces): never before a space, always after one, and between two other
 * characters where Chrome's table allows.
 */
export function breakOpportunities(text: string): boolean[] {
  const allowed: boolean[] = [];
  for (let i = 0; i + 1 < text.length; i++) {
    const a = text[i];
    const b = text[i + 1];
    allowed.push(b === " " ? false : a === " " ? true : breaksBetween(text[i - 1], a, b));
  }
  return allowed;
}

/**
 * Splits text (single-spaced words) into the pieces between its break opportunities, each without its trailing space, with the
 * offset it starts at: a line may end after any piece. A word with no opportunity inside (no hyphen or bracket after
 * punctuation) is one piece, so plain prose splits at its spaces exactly as before.
 */
export function breakPieces(text: string): Array<{ text: string; start: number }> {
  const allowed = breakOpportunities(text);
  const pieces: Array<{ text: string; start: number }> = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (i === text.length - 1 || allowed[i]) {
      const piece = text.slice(start, i + 1).trimEnd();
      if (piece !== "") pieces.push({ text: piece, start });
      start = i + 1;
    }
  }
  return pieces;
}
