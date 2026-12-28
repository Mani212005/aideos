/**
 * File Description: The Body block of the Render IR emitter (primitives.tsx `Body`, P2.5a): the body size of a format and the size Chrome's advances are measured at, the paragraph's white space collapsing and its first character whose line breaks are not measured, its layout (Chrome's `text-wrap: pretty` line breaking on Chrome's advances, words placed one by one) and its text nodes with the block's entrance.
 * Inputs and outputs: a card's layout context, the block's text and the box it is laid out in -> the paragraph's lines, its height and one text node per word inside the entering group; the first unmeasured character of a text.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport), backend/renderIr/emitTextCards.ts (the block column and the text cards).
 */

import type { DLLayout } from "../../src/dl/tokens";
import { MS, frames } from "../../src/dl/motion";
import type { Node } from "./schema";
import { prettyLines, type WordPosition } from "./bodyWrap";
import { breakPieces, firstUnsupportedBreakChar } from "./lineBreaks";
import { progressAt, sansId, type LayoutCtx } from "./emitCard";
import { motionTrack } from "./irValues";

/** Body copy with CSS white space (space, tab, newline) collapsed to single spaces and trimmed; other Unicode spaces stay inside their word. */
function collapseCssSpace(text: string): string {
  return text.replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, "");
}

/** The first character of Body copy whose line breaks are not known (anything but printable ASCII, see lineBreaks.ts), or undefined when all are. */
export function firstUnmeasuredBodyChar(text: string): string | undefined {
  return firstUnsupportedBreakChar(collapseCssSpace(text));
}

/**
 * The font size whose shaped advances equal Chrome's for Geist 400 at each body size a film uses (Remotion's Chrome, with its
 * `--font-render-hinting=none`, measured over every word prefix of 400 sentences): 24 px advances as 24 px, but 33.6 px
 * advances as 33.585 px (all 2402 prefixes within 1/64 px; at 33.6 px only 37 are). Line breaking needs Chrome's widths.
 */
const CHROME_BODY_ADVANCE_SIZE = new Map<number, number>([[24, 24], [33.599999999999994, 33.585]]);

/** The body size of a format, and the size Chrome's advances at that size are measured at (nativeSupport refuses any other). */
export function bodySizes(layout: DLLayout): { fs: number; advance: number | undefined } {
  const fs = layout.type("body").fontSize;
  return { fs, advance: CHROME_BODY_ADVANCE_SIZE.get(fs) };
}

/**
 * A Body block's layout (primitives.tsx `Body`, P2.5a): Geist at the body size in the muted colour, left-aligned (no panel
 * gives a centred `AlignContext`) in a box as wide as its text up to its measure (680 px on the long frame, its panel on the
 * reel) and centred in its panel (the stage card for a frame shot), broken into lines as Chrome breaks `text-wrap: pretty` (backend/renderIr/bodyWrap.ts) on
 * Chrome's advances, each line `line-height` 1.5 (in 1/64 px). Words are placed one by one at Chrome's positions.
 */
export function bodyLayout(ctx: LayoutCtx, block: { text: string }, rect: { x: number; y: number; w: number; h: number }) {
  const type = ctx.layout.type("body");
  const { fs, advance } = bodySizes(ctx.layout);
  const em = parseFloat(type.letterSpacing) || 0;
  const font = sansId(type.fontWeight);
  const measure = ctx.format === "long" ? ctx.layout.px(680) : rect.w;
  // CSS collapses runs of white space into one space between words. A line may end after a word, or inside one after a hyphen
  // or before a bracket (Chrome's break table, lineBreaks.ts): the paragraph is laid out in the pieces between those breaks.
  const paragraph = collapseCssSpace(block.text);
  // (A paragraph with a character outside printable ASCII is refused by nativeSupport; here it is split at its spaces only.)
  const pieces = firstUnsupportedBreakChar(paragraph) === undefined ? breakPieces(paragraph) : paragraph.split(" ").map((w, i, all) => ({ text: w, start: all.slice(0, i).reduce((n, v) => n + v.length + 1, 0) }));
  const words = pieces.map((piece) => piece.text);
  const width = (text: string) => ctx.width_({ text, font, size: advance ?? fs, letterSpacing: em * fs });
  // Each piece's end is the paragraph's width up to it; the next piece starts where its own width ends the next prefix.
  const ends = pieces.map((piece) => width(paragraph.slice(0, piece.start + piece.text.length)));
  const own = words.map((w) => width(w));
  const positions: WordPosition[] = ends.map((end, i) => ({ end, next: i + 1 < words.length ? ends[i + 1] - own[i + 1] : end }));
  const maxContent = ends.length ? ends[ends.length - 1] : 0;
  const boxW = Math.min(maxContent, measure, rect.w);
  const starts = prettyLines(positions, boxW, fs);
  const lineH = Math.floor(type.lineHeight * fs * 64) / 64;
  return { fs, em, font, words, own, positions, boxW, starts, lineH, height: starts.length * lineH };
}

/** Lays out a Body block from `top`: one text node per word at Chrome's positions, the block entering as one (rise and fade). */
export function bodyNodes(ctx: LayoutCtx, id: string, block: { text: string }, start: number, index: number, top: number, rect: { x: number; y: number; w: number; h: number }): Node {
  const { fs, em, font, words, own, positions, boxW, starts, lineH } = bodyLayout(ctx, block, rect);
  const boxX = rect.x + (rect.w - boxW) / 2;
  const children: Node[] = [];
  starts.forEach((first, line) => {
    const last = line + 1 < starts.length ? starts[line + 1] : words.length;
    const lineStart = first === 0 ? 0 : positions[first - 1].next;
    for (let i = first; i < last; i++) {
      const wordStart = i === 0 ? 0 : positions[i - 1].next;
      children.push({
        kind: "text", id: `${id}-w${i}`, text: words[i], font, color: ctx.tokens.muted, align: "left",
        lineHeight: lineH / fs, letterSpacing: em, tracks: [],
        placement: { [ctx.format]: { x: boxX + wordStart - lineStart, y: top + line * lineH, w: own[i] + fs, h: lineH, fontSize: fs } },
      });
    }
  });
  const from = start + frames(MS.stagger * index, ctx.fps);
  const enterFrames = frames(MS.enter, ctx.fps);
  const rise = ctx.layout.px(12);
  const enter = (f: number) => progressAt(f, from, enterFrames);
  return {
    kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [motionTrack("opacity", enter, from, from + enterFrames), motionTrack("y", (f) => (1 - enter(f)) * rise, from, from + enterFrames)],
    children,
  };
}
