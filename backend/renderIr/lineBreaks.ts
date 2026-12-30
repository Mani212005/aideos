/**
 * File Description: Where a line may break inside text with `white-space: normal`, `line-break: auto` and `word-break: normal` (Blink/UAX 14 break opportunities): for each pair of neighbouring characters, whether a line may end between them. Handles Unicode letters, combining marks, digits, currency symbols, hyphens, slashes and openers so measuring and drawing wrap at the exact same break points. Pure: no I/O.
 * Inputs and outputs: a string of single-space separated words -> break opportunities and pieces between them (with UTF-16 start offsets).
 * Used by: backend/renderIr/emitBody.ts (bodyLayout), backend/renderIr/emitSerifFlow.ts (serifFlow), backend/renderIr/labelWrap.ts (wrapLabel).
 */

/** The characters a line may end before once it has passed a mark of BREAK_BEFORE_OPENER; letters, digits, `/`, quotes and `$` never start a line there. */
const OPENERS = "([{<";
/** After one of these a line may end before an opener (`(`, `[`, `{`, `<`) and nowhere else (Blink breaks `"a." "(b)"` but not `"a.b"`). */
const BREAK_BEFORE_OPENER = ".,;:!\")]}&%#+=>*~|\\";
/** After `?` a line may end before any character but a closing or terminal mark, a quote or `/`. */
const NO_BREAK_AFTER_QUESTION = ".,;:!?')\"]}/";
/** After `-` a line may end before any character but a terminal or closing mark, `/`, `$` or (see `breaksBetween`) a digit. */
const NO_BREAK_AFTER_HYPHEN = ".,;:!?)]}/$";
/** After `/` a line may end before non-digit text (e.g. `x/y` -> `x/`, `y`), never before closing/terminal marks or `/`. */
const NO_BREAK_AFTER_SLASH = ".,;:!?)]}/";

const LETTER_MARK_OR_DIGIT = /^[\p{L}\p{M}\p{N}]$/u;
const CURRENCY_PREFIX = /^\p{Sc}$/u;
const DIGIT = /^[0-9]$/;

/** Whether a character is a Unicode letter, combining mark or digit. */
function alphanumeric(ch: string): boolean {
  return LETTER_MARK_OR_DIGIT.test(ch);
}

/** Whether a line may end between the non-space characters `a` and `b`, with `x` the character before `a` (a hyphen before a digit breaks only after a letter or digit; a slash breaks after a non-space prefix unless followed by a digit or closing mark). */
function breaksBetween(x: string | undefined, a: string, b: string): boolean {
  if (alphanumeric(a) || CURRENCY_PREFIX.test(a)) return false;
  if (a === "?") return !NO_BREAK_AFTER_QUESTION.includes(b);
  if (a === "-") return DIGIT.test(b) ? x !== undefined && alphanumeric(x) : !NO_BREAK_AFTER_HYPHEN.includes(b);
  if (a === "/") return x !== undefined && x !== " " && !DIGIT.test(b) && !NO_BREAK_AFTER_SLASH.includes(b);
  return OPENERS.includes(b) && BREAK_BEFORE_OPENER.includes(a);
}

/**
 * Splits `text` (single-spaced words) into its Unicode characters with their UTF-16 start and end indices so surrogate pairs
 * are never split.
 */
function codePointOffsets(text: string): Array<{ ch: string; start: number; end: number }> {
  const out: Array<{ ch: string; start: number; end: number }> = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const len = cp > 0xffff ? 2 : 1;
    out.push({ ch: text.slice(i, i + len), start: i, end: i + len });
    i += len;
  }
  return out;
}

/**
 * Whether a line may end between each character of `text` and the next (index i is the pair i, i + 1; its white space must be
 * single spaces): never before a space, always after one, and between two other characters where UAX 14 / Blink allows
 * (including after `-` and `/`).
 */
export function breakOpportunities(text: string): boolean[] {
  const chars = codePointOffsets(text);
  const allowed: boolean[] = [];
  for (let i = 0; i + 1 < chars.length; i++) {
    const a = chars[i].ch;
    const b = chars[i + 1].ch;
    allowed.push(b === " " ? false : a === " " ? true : breaksBetween(chars[i - 1]?.ch, a, b));
  }
  return allowed;
}

/**
 * Splits text (single-spaced words) into the pieces between its break opportunities, each without its trailing space, with the
 * UTF-16 offset it starts at: a line may end after any piece. A word with no opportunity inside (no hyphen, slash or bracket
 * after punctuation) is one piece, so plain prose splits at its spaces exactly as before.
 */
export function breakPieces(text: string): Array<{ text: string; start: number }> {
  const chars = codePointOffsets(text);
  const allowed = breakOpportunities(text);
  const pieces: Array<{ text: string; start: number }> = [];
  let start = 0;
  for (let i = 0; i < chars.length; i++) {
    if (i === chars.length - 1 || allowed[i]) {
      const piece = text.slice(start, chars[i].end).trimEnd();
      if (piece !== "") pieces.push({ text: piece, start });
      start = chars[i].end;
    }
  }
  return pieces;
}
