/**
 * File Description: Shared pieces of the native italic serif devices (Math, Distribution, MatrixGrid, VectorSpace): the vendored face's asset id, the structural subset of the emitter's frame context they lay out in, Blink's normal line height, and a flow of serif words (one run shaped on a line, broken greedily at spaces, each colour piece placed at Chrome's position). Pure geometry from the injected measurer: no I/O.
 * Inputs and outputs: text with a per-character colour class, a font size and the room available -> words, lines and the text nodes of each line.
 * Used by: backend/renderIr/emitMath.ts, backend/renderIr/emitDistribution.ts, backend/renderIr/emitMatrixGrid.ts, backend/renderIr/emitTextReveal.ts, backend/renderIr/emitLayerStack.ts, backend/renderIr/emitSvgDevices.ts, backend/renderIr/emitTextCards.ts, backend/renderIr/emit.ts.
 */

import type { DLLayout } from "../../src/dl/tokens";
import type { LineMetrics, MeasureRun } from "./emitTypes";
import { unsupportedTextMessage } from "./fontCoverage";
import { breakPieces, expandOversizedSlashPieces } from "./lineBreaks";
import type { Node } from "./schema";

/** The font asset id of the vendored italic serif (one variable face, set at weight 400 by every serif block). */
export const SERIF_FONT_ID = "serif-400";

/** What the serif devices need of the emitter's frame context (a structural subset of its `LayoutCtx`). */
export interface FlowCtx {
  format: "long" | "reel";
  layout: DLLayout;
  tokens: { ink: string; muted: string; faint: string; canvas: string; sunken: string; inkAt: (alpha: number) => string; rule: (weight?: number) => string };
  accent: string;
  fps: number;
  width_: (run: MeasureRun) => number;
  metrics: (font: string, size: number) => LineMetrics;
}

/** Blink's `line-height: normal` for a face: the rounded ascent plus the rounded descent (the vendored fonts have no line gap). */
export function blinkNormalLineHeight(m: { ascent: number; descent: number }): number {
  return Math.round(m.ascent) + Math.round(m.descent);
}

/**
 * Why a serif text is not drawn natively, or undefined when it is: refuses only characters that no shipped font can draw.
 */
export function serifTextProblem(what: string, text: string): string | undefined {
  return unsupportedTextMessage(what, text, "serif");
}

/** One coloured part of a word: its text, whether it takes the alternate colour, its left edge from its word's left edge and its width. */
export interface FlowPiece {
  text: string;
  alt: boolean;
  offset: number;
  width: number;
}

/** One word: its pieces, its width and where it sits in the paragraph shaped as one run. */
export interface FlowWord {
  pieces: FlowPiece[];
  width: number;
  start: number;
  end: number;
}

/** A flow of serif words: the words, the lines as `[from, to)` word ranges, and the widest line's width. */
export interface Flow {
  words: FlowWord[];
  lines: Array<{ from: number; to: number }>;
  widest: number;
}

/**
 * Shapes `plain` (single spaces, no edge spaces) as one run and breaks it greedily at real break opportunities (spaces,
 * hyphens, slashes and openers) where a line would overrun `available`. `altAt[i]` marks character i as the alternate colour.
 * The prefix widths of the whole run give every piece's position, kerning across them included, whatever the line breaks turn out to be.
 */
export function serifFlow(ctx: FlowCtx, plain: string, altAt: boolean[], fs: number, available: number): Flow {
  const width = (run: string) => ctx.width_({ text: run, font: SERIF_FONT_ID, size: fs, letterSpacing: 0 });
  const rawPieces = expandOversizedSlashPieces(
    breakPieces(plain),
    width,
    available,
    (sub) => {
      const s = sub.start;
      const e = s + sub.text.length;
      width(plain.slice(0, e));
      let from = s;
      while (from < e) {
        let to = from;
        while (to < e && altAt[to] === altAt[from]) to++;
        if (from !== s || to !== e) width(plain.slice(from, to));
        if (to !== e) width(plain.slice(0, to));
        from = to;
      }
    },
  );
  if (rawPieces.length === 0) return { words: [], lines: [], widest: 0 };
  const words: FlowWord[] = [];
  for (const bp of rawPieces) {
    const s = bp.start;
    const e = s + bp.text.length;
    const word = bp.text;
    const own = width(word);
    const end = width(plain.slice(0, e));
    const pieces: FlowPiece[] = [];
    let from = s;
    while (from < e) {
      let to = from;
      while (to < e && altAt[to] === altAt[from]) to++;
      const pieceWidth = from === s && to === e ? own : width(plain.slice(from, to));
      const pieceEnd = to === e ? end : width(plain.slice(0, to));
      pieces.push({ text: plain.slice(from, to), alt: altAt[from], offset: pieceEnd - pieceWidth - (end - own), width: pieceWidth });
      from = to;
    }
    words.push({ pieces, width: own, start: end - own, end });
  }
  const lines: Array<{ from: number; to: number }> = [];
  let from = 0;
  for (let i = 1; i < words.length; i++) {
    if (words[i].end - words[from].start > available) {
      lines.push({ from, to: i });
      from = i;
    }
  }
  lines.push({ from, to: words.length });
  return { words, lines, widest: Math.max(...lines.map((l) => words[l.to - 1].end - words[l.from].start)) };
}

/**
 * The text nodes of a flow with its first line's top left at (`x`, `top`), each line `lineH` below the last: one node per word
 * piece, its x the word's place in the line plus the piece's place in the word.
 */
export function flowNodes(ctx: FlowCtx, id: string, flow: Flow, fs: number, lineH: number, x: number, top: number, colours: { base: string; alt: string }, lineHeight: number | undefined = undefined): Node[] {
  const nodes: Node[] = [];
  flow.lines.forEach((line, row) => {
    const lineStart = flow.words[line.from].start;
    for (let i = line.from; i < line.to; i++) {
      flow.words[i].pieces.forEach((piece, p) => {
        nodes.push({
          kind: "text", id: `${id}-l${row}-w${i}-${p}`, text: piece.text, font: SERIF_FONT_ID, color: piece.alt ? colours.alt : colours.base, align: "left",
          lineHeight: lineHeight ?? lineH / fs, letterSpacing: 0, tracks: [],
          placement: { [ctx.format]: { x: x + flow.words[i].start - lineStart + piece.offset, y: top + row * lineH, w: piece.width + fs, h: lineH, fontSize: fs } },
        });
      });
    }
  });
  return nodes;
}
