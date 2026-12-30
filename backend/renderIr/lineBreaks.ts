/**
 * File Description: Where a line may break inside text with `white-space: normal`, `line-break: auto` and `word-break: normal` (Blink's break table over ICU's UAX 14 rules): for each pair of neighbouring characters, whether a line may end between them. Keeps Chrome's measured ASCII break table identical so existing films wrap identically (including keeping `"and/or"` unbroken when it fits on a line), while handling Unicode letters, combining marks, digits and currency prefixes; `expandOversizedSlashPieces` allows a break after `/` only when a single piece alone is wider than the line. Pure: no I/O.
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
/** After `/` when splitting an oversized piece: never break before closing/terminal marks or `/`. */
const NO_BREAK_AFTER_SLASH = ".,;:!?)]}/";

const LETTER_MARK_OR_DIGIT = /^[\p{L}\p{M}\p{N}]$/u;
const CURRENCY_PREFIX = /^\p{Sc}$/u;
const DIGIT = /^[0-9]$/;

/** Whether a character is a Unicode letter, combining mark or digit. */
function alphanumeric(ch: string): boolean {
  return LETTER_MARK_OR_DIGIT.test(ch);
}

/**
 * Whether a line may end between the non-space characters `a` and `b`, with `x` the character before `a`.
 * Matches Chrome's measured ASCII break table identically (a hyphen before a digit breaks only after a letter or digit;
 * `/` does NOT break in the normal table so `"and/or"` stays on one piece when it fits).
 */
function breaksBetween(x: string | undefined, a: string, b: string): boolean {
  if (alphanumeric(a) || CURRENCY_PREFIX.test(a)) return false;
  if (a === "?") return !NO_BREAK_AFTER_QUESTION.includes(b);
  if (a === "-") return DIGIT.test(b) ? x !== undefined && alphanumeric(x) : !NO_BREAK_AFTER_HYPHEN.includes(b);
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
 * single spaces): never before a space, always after one, and between two other characters where Chrome's table allows.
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

/** One breakable piece of text with its UTF-16 offset in the source string. */
export interface BreakPiece {
  text: string;
  start: number;
}

/**
 * Splits text (single-spaced words) into the pieces between its break opportunities, each without its trailing space, with the
 * UTF-16 offset it starts at: a line may end after any piece. A word with no opportunity inside (no hyphen or bracket after
 * punctuation) is one piece, so plain prose and slash words split identically to Chrome's table.
 */
export function breakPieces(text: string): BreakPiece[] {
  const chars = codePointOffsets(text);
  const allowed = breakOpportunities(text);
  const pieces: BreakPiece[] = [];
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

/** Splits a single piece after `/` (except leading `/` or `/` before digits or closing marks). */
function splitPieceAtSlashes(piece: BreakPiece): BreakPiece[] {
  const chars = codePointOffsets(piece.text);
  const out: BreakPiece[] = [];
  let start = 0;
  for (let i = 0; i < chars.length; i++) {
    const a = chars[i].ch;
    const b = chars[i + 1]?.ch;
    const prev = chars[i - 1]?.ch;
    const canBreak = b !== undefined && a === "/" && prev !== undefined && !DIGIT.test(b) && !NO_BREAK_AFTER_SLASH.includes(b);
    if (i === chars.length - 1 || canBreak) {
      const text = piece.text.slice(start, chars[i].end);
      if (text !== "") out.push({ text, start: piece.start + start });
      start = chars[i].end;
    }
  }
  return out;
}

/**
 * Splits any piece containing `/` ONLY when that single piece alone is wider than `available`.
 * Keeps existing lines (such as `"and/or"` at a line end) completely unchanged when the piece itself fits on one line.
 * When `premeasure` is provided, every candidate slash sub-piece is visited in Pass 1 so the two-pass emitter
 * already has their measured widths if Pass 2 splits the piece.
 */
export function expandOversizedSlashPieces(
  pieces: BreakPiece[],
  measureWidth: (text: string) => number,
  available: number,
  premeasure?: (sub: BreakPiece) => void,
): BreakPiece[] {
  const out: BreakPiece[] = [];
  for (const piece of pieces) {
    if (piece.text.includes("/")) {
      const subPieces = splitPieceAtSlashes(piece);
      if (subPieces.length > 1) {
        for (const sub of subPieces) {
          measureWidth(sub.text);
          premeasure?.(sub);
        }
        if (measureWidth(piece.text) > available) {
          out.push(...subPieces);
          continue;
        }
      }
    }
    out.push(piece);
  }
  return out;
}
