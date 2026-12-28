/**
 * File Description: The TextReveal block of the Render IR emitter (a headline whose words enter one by one, the accent word underlined) and the text overlay clips that reuse it: the block's type, measured words and greedy flex-wrapped rows, its per-word text nodes with their entrance, and the content of a text or subtitle overlay (a headline TextReveal or a caption-size label).
 * Inputs and outputs: a card's layout context, the block's text, size and accent word and the box it is laid out in (or an overlay clip, its frame span and the story's length) -> the rows and height of the block and its entering text nodes; an overlay a layout was not measured for is refused as unsupported.
 * Used by: backend/renderIr/emit.ts (the overlay clips), backend/renderIr/emitTextCards.ts (the block column and the text cards).
 */

import type { Film } from "../../src/dl/schema";
import { parseHeadline } from "../../src/dl/headline";
import { MS, frames } from "../../src/dl/motion";
import type { Node } from "./schema";
import { hexAlpha } from "./irValues";
import { blinkPixelSnap, monoId, motionTrack, progressAt, sansId, type LayoutCtx } from "./emitCard";
import { blinkNormalLineHeight } from "./emitSerifFlow";
import { overlayTextBox } from "./emitOverlayClips";
import { NativeUnsupportedError } from "./emitTypes";

/** A TextReveal block's type, measured words and greedy flex-wrapped rows in a box, shared by its nodes and its height in a column. */
export function textRevealLayout(ctx: LayoutCtx, block: { text: string; size?: "display" | "headline" | "subhead"; accentWord?: string }, rect: { x: number; y: number; w: number; h: number }) {
  const type = ctx.layout.type(block.size ?? "headline");
  const fs = type.fontSize;
  const em = parseFloat(type.letterSpacing) || 0;
  const font = sansId(type.fontWeight);
  const lineH = type.lineHeight * fs;
  const colGap = 0.28 * fs;
  const rowGap = 0.06 * fs;
  const measure = (text: string) => ctx.width_({ text, font, size: fs, letterSpacing: em * fs });
  const words = parseHeadline(block.text, block.accentWord).map((t) => {
    const [, core, tail] = t.accent ? (/^(.*?)([^\p{L}\p{N}]*)$/u.exec(t.word) ?? ["", t.word, ""]) : ["", t.word, ""];
    return { ...t, core, tail, width: measure(t.word), coreWidth: t.accent ? measure(core) : 0 };
  });
  // Greedy flex wrap. Rows start at the block's left (TextReveal's `justify-content` is `flex-start`: no panel provides a
  // centred `AlignContext`), and the block, as wide as its widest content up to the stage, is centred in it (the panel's
  // `align-items: center`), so a headline that wraps starts at the stage's left edge.
  const rows: Array<{ items: typeof words; width: number }> = [];
  for (const w of words) {
    const row = rows[rows.length - 1];
    if (row && row.width + colGap + w.width <= rect.w) {
      row.items.push(w);
      row.width += colGap + w.width;
    } else rows.push({ items: [w], width: w.width });
  }
  const blockH = rows.length * lineH + (rows.length - 1) * rowGap;
  return { type, fs, em, font, lineH, colGap, rowGap, rect, words, rows, blockH };
}

/** Lays out a TextReveal block in `box` from `top`: per-word text nodes with their entrance, and the accent word's underline. */
export function textRevealNodes(ctx: LayoutCtx, id: string, block: { text: string; size?: "display" | "headline" | "subhead"; accentWord?: string }, start: number, index: number, top: number, box: { x: number; y: number; w: number; h: number }): Node[] {
  const { type, fs, em, font, lineH, colGap, rowGap, rect, words, rows } = textRevealLayout(ctx, block, box);
  // The block's max-content width: every word on one row, summed exactly as a row's width is.
  const maxContent = words.reduce((sum, w, i) => (i === 0 ? w.width : sum + (colGap + w.width)), 0);
  const blockW = Math.min(maxContent, rect.w);
  // Written as the single-row centring always was, so a headline on one row is placed bit for bit as before.
  const blockX = rect.x + rect.w / 2 - blockW / 2;
  const base = start + frames(MS.stagger * index, ctx.fps);
  const enterFrames = frames(MS.enter, ctx.fps);
  const rise = ctx.layout.px(12);
  const nodes: Node[] = [];
  let wordIndex = 0;
  rows.forEach((row, r) => {
    let x = blockX;
    const y = top + r * (lineH + rowGap);
    for (const w of row.items) {
      const i = wordIndex++;
      const from = base + frames(MS.stagger * i, ctx.fps);
      const enter = (f: number) => progressAt(f, from, enterFrames);
      const tracks = [
        motionTrack("opacity", enter, from, from + enterFrames),
        motionTrack("y", (f) => (1 - enter(f)) * rise, from, from + enterFrames),
      ];
      const text = (suffix: string, s: string, dx: number, color: string): Node => ({
        kind: "text",
        id: `${id}-w${i}${suffix}`,
        text: s,
        font,
        color,
        align: "left",
        lineHeight: type.lineHeight,
        letterSpacing: em,
        tracks,
        placement: { [ctx.format]: { x: x + dx, y, w: ctx.width_({ text: s, font, size: fs, letterSpacing: em * fs }) + fs, h: lineH, fontSize: fs } },
      });
      if (!w.accent) nodes.push(text("", w.word, 0, ctx.tokens.ink));
      else {
        if (w.core) nodes.push(text("-core", w.core, 0, ctx.accent));
        if (w.tail) nodes.push(text("-tail", w.tail, w.coreWidth, ctx.tokens.ink));
        // The underline draws from the left once the word has landed (useProgress at 0.6 of the entrance).
        const drawFrom = base + frames(MS.stagger * i + MS.enter * 0.6, ctx.fps);
        const draw = (f: number) => progressAt(f, drawFrom, enterFrames);
        const h = ctx.layout.px(2);
        // The underline carries a `scaleX` transform, which is not a pure translation, so Blink rounds its paint offset to
        // whole pixels (it drops the subpixel accumulation): its box paints at the rounded layout position, not the
        // fractional one (measured 0.45 px lower than unsnapped at frames 45 and 60 of node-graph-flat). Its size stays exact.
        nodes.push({
          kind: "rect",
          id: `${id}-w${i}-underline`,
          fill: ctx.accent,
          radius: 0,
          tracks: [
            ...tracks,
            motionTrack("scaleX", draw, drawFrom, drawFrom + enterFrames),
            motionTrack("x", (f) => ((draw(f) - 1) * w.coreWidth) / 2, drawFrom, drawFrom + enterFrames),
          ],
          placement: { [ctx.format]: { x: blinkPixelSnap(x), y: blinkPixelSnap(y + lineH + 0.1 * fs - h), w: w.coreWidth, h } },
        });
      }
      x += w.width + colGap;
    }
  });
  return nodes;
}

/**
 * A text overlay's content (Film.tsx `OverlayText`, in the overlay's flex box): a headline TextReveal entering from the overlay's
 * first frame, or a caption-size label (`layout.label()` in `inkAt(0.8)`; a standalone subtitle cue is drawn as one), centred in
 * the box, centred on the overlay's point or sitting on the box's bottom at 90% of the height. A layout that was not measured
 * against Remotion (a caption that would wrap, a headline word wider than its box, a headline still entering when the end card
 * freezes the story) is refused.
 */
export function overlayTextNodes(ctx: LayoutCtx, clip: Extract<NonNullable<Film["overlayClips"]>[number], { kind: "text" | "subtitle" }>, id: string, span: { from: number; to: number }, storyFrames: number): Node[] {
  const box = overlayTextBox(clip, ctx.width, ctx.height);
  const refuse = (why: string) => new NativeUnsupportedError([`overlay clip ${clip.id}: ${why}`]);
  if (!(box.w > 0)) throw refuse("its point leaves no room for its text inside the frame");
  if (clip.kind === "subtitle" || clip.payload.size === "caption") {
    const size = Number(ctx.layout.label().fontSize);
    const font = monoId(400);
    const text = clip.payload.text.toUpperCase();
    const w = ctx.width_({ text, font, size, letterSpacing: 0.14 * size });
    if (w > box.w) throw refuse(`a caption overlay about ${Math.round(w)} px wide would wrap in its ${Math.round(box.w)} px box, which is not measured against Remotion yet`);
    const lineH = blinkNormalLineHeight(ctx.metrics(font, size));
    const y = box.centred ? box.anchorY - lineH / 2 : box.anchorY - lineH;
    return [{
      kind: "text", id: `${id}-text`, text, font, color: hexAlpha(ctx.tokens.ink, 0.8), align: "left", lineHeight: lineH / size, letterSpacing: 0.14, tracks: [],
      placement: { [ctx.format]: { x: box.x + box.w / 2 - w / 2, y, w: w + size, h: lineH, fontSize: size } },
    }];
  }
  const block = { text: clip.payload.text, size: "headline" as const, accentWord: clip.payload.accentWord };
  const laid = textRevealLayout(ctx, block, { x: box.x, y: 0, w: box.w, h: 0 });
  if (laid.words.some((w) => w.width > box.w)) throw refuse("a headline word wider than its overlay box is not measured against Remotion yet");
  // Under the end card the story's last frame holds, entrance and all: an overlay still entering then is not drawn natively.
  const settled = span.from + frames(MS.stagger * (laid.words.length - 1) + MS.enter * 0.6, ctx.fps) + frames(MS.enter, ctx.fps);
  if (span.to > storyFrames && settled > storyFrames - 1) throw refuse("a headline overlay still entering when the end card freezes the story is not measured against Remotion yet");
  const top = box.centred ? box.anchorY - laid.blockH / 2 : box.anchorY - laid.blockH;
  return textRevealNodes(ctx, id, block, span.from, 0, top, { x: box.x, y: top, w: box.w, h: laid.blockH });
}
