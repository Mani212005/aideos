/**
 * File Description: Breaks a label-style line (an uppercase mono caption or note, the text a TokenStrip, an AttentionArcs or a Distribution prints under its device) into the lines Chrome wraps it to in a column: Blink's greedy line breaker (the one `text-wrap: wrap` uses) over the break opportunities of Chrome's table (lineBreaks.ts), each line left-aligned. Pure: no I/O.
 * Inputs and outputs: the text, the column width and a function giving the width of any prefix of the text -> the lines (each with its text), or undefined when the text has a character whose breaks are not known and it does not fit one line.
 * Used by: backend/renderIr/emitCard.ts (wrapCaption, for the TokenStrip caption and the AttentionArcs note), backend/renderIr/emitDistribution.ts (the Distribution note).
 */

import { greedyLines, type WordPosition } from "./bodyWrap";
import { breakPieces, expandOversizedSlashPieces } from "./lineBreaks";

/** One wrapped line of a label. */
export interface LabelLine {
  text: string;
  /** The line's width as the measurer gives it for the line alone. */
  width: number;
}

/**
 * The lines of `text` (single-spaced) in a column `available` wide. `prefixWidth(n)` is the shaped width of the first `n`
 * characters (the pieces' ends and starts are read off the whole text, as Chrome shapes a paragraph, and kerning across a
 * break stays); `pieceWidth(text)` is one piece's own width. A line's width is read off those same prefixes, so every width asked
 * is the same whatever the answers (the emitter measures in two passes and the second must ask nothing new).
 */
export function wrapLabel(text: string, available: number, prefixWidth: (n: number) => number, pieceWidth: (text: string) => number): LabelLine[] {
  const nfc = text.normalize("NFC");
  const whole = prefixWidth(nfc.length);
  if (nfc.length === 0) return [{ text: nfc, width: whole }];
  const pieces = expandOversizedSlashPieces(
    breakPieces(nfc),
    pieceWidth,
    available,
    (sub) => prefixWidth(sub.start + sub.text.length),
  );
  if (pieces.length === 0) return [{ text: nfc, width: whole }];
  const ends = pieces.map((piece) => prefixWidth(piece.start + piece.text.length));
  const own = pieces.map((piece) => pieceWidth(piece.text));
  const positions: WordPosition[] = ends.map((end, i) => ({ end, next: i + 1 < pieces.length ? ends[i + 1] - own[i + 1] : end }));
  const starts = greedyLines(positions, available);
  return starts.map((first, line) => {
    const last = line + 1 < starts.length ? starts[line + 1] : pieces.length;
    const lineText = nfc.slice(pieces[first].start, pieces[last - 1].start + pieces[last - 1].text.length);
    return { text: lineText, width: ends[last - 1] - (first === 0 ? 0 : positions[first - 1].next) };
  });
}
