/**
 * File Description: Lays out the Math primitive (src/dl/primitives.tsx `MathLine`, native serif slice) for the Render IR: a flex row that baseline-aligns the mono "math" label with the italic serif equation, the equation wrapped greedily where it overruns the column and its `*accent*` tokens drawn in the accent colour. Pure geometry from the injected measurer: no I/O.
 * Inputs and outputs: a Math block, the frame layout and measured widths and font metrics -> the row's size, its wrapped lines and the text nodes placed at Chrome's positions, and the block's entering group (rise and fade) around them.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport refusals), backend/renderIr/emitTextCards.ts (the block column and the text cards).
 */

import { MS, frames } from "../../src/dl/motion";
import { line } from "./emitCards";
import type { Node } from "./schema";
import { progressAt, type LayoutCtx } from "./emitCard";
import { motionTrack } from "./irValues";
import { blinkNormalLineHeight, flowNodes, SERIF_FONT_ID, serifFlow, serifTextProblem, type Flow, type FlowCtx } from "./emitSerifFlow";

/** `MathLine`'s CSS `line-height` for the equation. */
const MATH_LINE_HEIGHT = 1.3;

/** One coloured piece of the equation: its text and whether it is an `*accent*` token. */
export interface MathSegment {
  text: string;
  accent: boolean;
}

/** Why a Math line is not drawn natively, or undefined when it is. */
export function mathTextProblem(text: string): string | undefined {
  return serifTextProblem("Math text", text);
}

/** Splits the equation into plain and accent pieces exactly as `MathLine` does (`*token*` accents a symbol, a lone or empty pair stays literal). */
export function mathSegments(text: string): MathSegment[] {
  return text.split(/(\*[^*]+\*)/g).filter((part) => part !== "").map((part) => (part.startsWith("*") && part.endsWith("*") && part.length > 2 ? { text: part.slice(1, -1), accent: true } : { text: part, accent: false }));
}

/** The geometry of one Math row. */
export interface MathLayout {
  /** The serif size and its line height (CSS `line-height: 1.3`, in 1/64 px). */
  fs: number;
  lineH: number;
  /** The label's size, its width (four letters and their letter spacing) and the gap to the equation. */
  labelSize: number;
  labelW: number;
  gap: number;
  /** The row's height. */
  height: number;
  /** The row's width: its content, or the whole column when the equation wraps. */
  width: number;
  flow: Flow;
  /** Where each item's line box top sits inside the row. */
  labelTop: number;
  textTop: number;
}

/**
 * Lays out the Math row in a stage rectangle: the label and the equation baseline-aligned in a flex row as wide as its content, up
 * to the column. The equation is shaped as one run and broken greedily at the spaces where a line would overrun the room the
 * label leaves.
 */
export function mathLayout(ctx: FlowCtx, block: { text: string }, rect: { w: number }): MathLayout {
  const gap = ctx.layout.grid * 2;
  const fs = ctx.layout.type("subhead").fontSize * 0.85;
  const labelSize = Number(ctx.layout.label().fontSize);
  const labelM = ctx.metrics("mono-400", labelSize);
  const labelAscent = Math.round(labelM.ascent);
  // JetBrains Mono advances 0.6 em per glyph and the label sets 0.14 em of letter spacing after each of its four letters.
  const labelW = 4 * (0.6 * labelSize + 0.14 * labelSize);
  const segments = mathSegments(block.text.trim().replace(/\s+/g, " "));
  const plain = segments.map((seg) => seg.text).join("");
  const accentAt: boolean[] = [];
  for (const seg of segments) for (let i = 0; i < seg.text.length; i++) accentAt.push(seg.accent);
  const flow = serifFlow(ctx, plain, accentAt, fs, rect.w - labelW - gap);
  const lineH = Math.floor(MATH_LINE_HEIGHT * fs * 64) / 64;
  const serifM = ctx.metrics(SERIF_FONT_ID, fs);
  const ascent = Math.round(serifM.ascent);
  const descent = Math.round(serifM.descent);
  // Blink floors the half leading above a line to a whole pixel (`CalculateLeadingSpace`) and gives the rest to below.
  const textBaseline = Math.floor((lineH - (ascent + descent)) / 2) + ascent;
  const baseline = Math.max(labelAscent, textBaseline);
  const below = Math.max(blinkNormalLineHeight(labelM) - labelAscent, flow.lines.length * lineH - textBaseline);
  const rowW = flow.lines.length > 1 ? rect.w : labelW + gap + flow.widest;
  return { fs, lineH, labelSize, labelW, gap, height: baseline + below, width: rowW, flow, labelTop: baseline - labelAscent, textTop: baseline - textBaseline };
}

/** The Math row's text nodes with the row centred in `rect` and its top at `top`: the mono label, then the equation's words. */
function mathChildren(ctx: FlowCtx, id: string, block: { text: string }, rect: { x: number; w: number }, top: number): Node[] {
  const L = mathLayout(ctx, block, rect);
  const x0 = rect.x + (rect.w - L.width) / 2;
  const labelH = blinkNormalLineHeight(ctx.metrics("mono-400", L.labelSize));
  return [line(ctx, `${id}-label`, "MATH", "mono-400", L.labelSize, ctx.tokens.muted, x0, top + L.labelTop, labelH, L.labelW, 0.14), ...flowNodes(ctx, id, L.flow, L.fs, L.lineH, x0 + L.labelW + L.gap, top + L.textTop, { base: ctx.tokens.ink, alt: ctx.accent })];
}

/** Lays out a Math block (primitives.tsx `MathLine`) from `top`, the row entering as one (rise and fade). */
export function mathNodes(ctx: LayoutCtx, id: string, block: { text: string }, start: number, index: number, top: number, rect: { x: number; w: number }): Node {
  const from = start + frames(MS.stagger * index, ctx.fps);
  const enterFrames = frames(MS.enter, ctx.fps);
  const rise = ctx.layout.px(12);
  const enter = (f: number) => progressAt(f, from, enterFrames);
  return {
    kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [motionTrack("opacity", enter, from, from + enterFrames), motionTrack("y", (f) => (1 - enter(f)) * rise, from, from + enterFrames)],
    children: mathChildren(ctx, id, block, rect, top),
  };
}
