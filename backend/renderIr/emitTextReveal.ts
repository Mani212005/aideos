/**
 * File Description: The TextReveal block of the Render IR emitter (a headline whose words enter one by one, the accent word underlined) and the text overlay clips that reuse it: the block's type, measured words and greedy flex-wrapped rows, its per-word text nodes with their entrance, and the content of a text or subtitle overlay (a headline TextReveal or a caption-size label).
 * Inputs and outputs: a card's layout context, the block's text, size and accent word and the box it is laid out in (or an overlay clip, its frame span and the story's length) -> the rows and height of the block and its entering text nodes; an overlay a layout was not measured for is refused as unsupported.
 * Used by: backend/renderIr/emit.ts (the overlay clips), backend/renderIr/emitTextCards.ts (the block column and the text cards).
 */

import type { Film } from "../../src/dl/schema";
import { parseHeadline } from "../../src/dl/headline";
import { MS, frames } from "../../src/dl/motion";
import type { Node } from "./schema";
import { cssColor, hexAlpha, motionTrack } from "./irValues";
import { blinkPixelSnap, monoId, progressAt, sansId, type LayoutCtx } from "./emitCard";
import { enteringGroup } from "./emitCards";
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

type WrappedWord = { word: string; core: string; tail: string; accent: boolean; width: number; coreWidth: number };
type WrappedRow = { items: WrappedWord[]; width: number };

/** Greedily wraps `text` into rows that fit `maxW`, measuring each word with the native measurer. */
function wrapOverlayWords(
  ctx: LayoutCtx,
  text: string,
  font: string,
  fs: number,
  em: number,
  maxW: number,
  accentWord?: string,
  colGapRatio = 0.28,
): { rows: WrappedRow[]; colGap: number; maxRowW: number } {
  const colGap = colGapRatio * fs;
  const measure = (s: string) => ctx.width_({ text: s, font, size: fs, letterSpacing: em * fs });
  const words: WrappedWord[] = parseHeadline(text, accentWord).map((t) => {
    const [, core, tail] = t.accent ? (/^(.*?)([^\p{L}\p{N}]*)$/u.exec(t.word) ?? ["", t.word, ""]) : ["", t.word, ""];
    return { ...t, core, tail, width: measure(t.word), coreWidth: t.accent ? measure(core) : 0 };
  });
  const rows: WrappedRow[] = [];
  for (const w of words) {
    const row = rows[rows.length - 1];
    if (row && row.width + colGap + w.width <= maxW) {
      row.items.push(w);
      row.width += colGap + w.width;
    } else rows.push({ items: [w], width: w.width });
  }
  const maxRowW = rows.reduce((best, r) => Math.max(best, r.width), 0);
  return { rows, colGap, maxRowW };
}

/** Emits word text nodes for wrapped rows, highlighting any accent word in `ctx.accent`. */
function wrappedRowNodes(
  ctx: LayoutCtx,
  idPrefix: string,
  rows: WrappedRow[],
  colGap: number,
  font: string,
  fs: number,
  em: number,
  lineH: number,
  rowGap: number,
  baseColor: string,
  rowX: (row: WrappedRow) => number,
  top: number,
): Node[] {
  const out: Node[] = [];
  let wordIndex = 0;
  rows.forEach((row, r) => {
    let x = rowX(row);
    const y = top + r * (lineH + rowGap);
    for (const w of row.items) {
      const i = wordIndex++;
      const make = (suffix: string, s: string, dx: number, color: string): Node => ({
        kind: "text",
        id: `${idPrefix}-w${i}${suffix}`,
        text: s,
        font,
        color,
        align: "left",
        lineHeight: lineH / fs,
        letterSpacing: em,
        tracks: [],
        placement: { [ctx.format]: { x: x + dx, y, w: ctx.width_({ text: s, font, size: fs, letterSpacing: em * fs }) + fs, h: lineH, fontSize: fs } },
      });
      if (!w.accent) out.push(make("", w.word, 0, baseColor));
      else {
        if (w.core) out.push(make("-core", w.core, 0, ctx.accent));
        if (w.tail) out.push(make("-tail", w.tail, w.coreWidth, baseColor));
      }
      x += w.width + colGap;
    }
  });
  return out;
}

/** Wraps overlay nodes in a rise-and-fade entrance when it finishes before the end-card freeze. */
function maybeEnteringOverlay(ctx: LayoutCtx, id: string, span: { from: number; to: number }, storyFrames: number, children: Node[]): Node[] {
  const enterFrames = frames(MS.enter, ctx.fps);
  if (span.to > storyFrames && span.from + enterFrames > storyFrames - 1) return children;
  return [enteringGroup(ctx, `${id}-enter`, span.from, children)];
}

/** Emits a broadcast lower-third card (surface fill, hairline border, left accent bar, title and optional subtitle). */
function lowerThirdOverlayNodes(
  ctx: LayoutCtx,
  clip: Extract<NonNullable<Film["overlayClips"]>[number], { kind: "text" }>,
  id: string,
  span: { from: number; to: number },
  storyFrames: number,
): Node[] {
  const g = ctx.layout.grid;
  const px = ctx.layout.px;
  const padX = g * 3.5;
  const padY = g * 2.5;
  const barW = px(6);
  const barGap = g * 2.5;
  const subGap = g;
  const maxCardW = Math.min(px(920), ctx.width - ctx.layout.margin.left - ctx.layout.margin.right);
  const maxTextW = Math.max(px(160), maxCardW - padX * 2 - barW - barGap);

  // 56 px at 1080p (40 px on 9:16 reel), readable on a phone screen.
  const titleFont = sansId(600);
  const titleFs = ctx.layout.type("subhead").fontSize;
  const titleEm = -0.015;
  const titleLineH = 1.18 * titleFs;
  const titleRowGap = 0.08 * titleFs;
  const titleWrapped = wrapOverlayWords(ctx, clip.payload.text.trim(), titleFont, titleFs, titleEm, maxTextW, clip.payload.accentWord);
  const titleH = titleWrapped.rows.length * titleLineH + Math.max(0, titleWrapped.rows.length - 1) * titleRowGap;

  // 33.6 px at 1080p (24 px on 9:16 reel), readable on a phone screen.
  const subText = clip.payload.subtitle?.trim() ?? "";
  const subFont = sansId(400);
  const subFs = ctx.layout.type("body").fontSize;
  const subLineH = 1.35 * subFs;
  const subRowGap = 0.06 * subFs;
  const subWrapped = subText ? wrapOverlayWords(ctx, subText, subFont, subFs, 0, maxTextW) : null;
  const subH = subWrapped ? subWrapped.rows.length * subLineH + Math.max(0, subWrapped.rows.length - 1) * subRowGap : 0;

  const contentW = Math.max(titleWrapped.maxRowW, subWrapped?.maxRowW ?? 0);
  const contentH = titleH + (subWrapped ? subGap + subH : 0);
  const cardW = contentW + padX * 2 + barW + barGap;
  const cardH = contentH + padY * 2;

  const minX = ctx.layout.margin.left;
  const maxX = Math.max(minX, ctx.width - ctx.layout.margin.right - cardW);
  const minY = ctx.layout.margin.top;
  // Keep the lower-third card clear of the chapter rail's bottom scrim (emit.ts: margin.bottom * 0.5 + px(120)).
  const railScrimH = ctx.film.production?.chapterRail === "off" ? 0 : ctx.layout.margin.bottom * 0.5 + px(120);
  const bottomClearance = Math.max(ctx.layout.margin.bottom, railScrimH);
  const maxY = Math.max(minY, ctx.height - bottomClearance - cardH);
  const cardX = clip.payload.x !== undefined
    ? Math.max(minX, Math.min(maxX, clip.payload.x * ctx.width - cardW / 2))
    : minX;
  const cardY = clip.payload.y !== undefined
    ? Math.max(minY, Math.min(maxY, clip.payload.y * ctx.height - cardH / 2))
    : Math.max(minY, ctx.height - bottomClearance - g * 2 - cardH);

  const textX = cardX + padX + barW + barGap;
  const children: Node[] = [
    {
      kind: "rect",
      id: `${id}-bg`,
      fill: hexAlpha(ctx.tokens.surface, 0.94),
      stroke: { color: cssColor(ctx.tokens.hairline), width: 1 },
      radius: ctx.layout.radius.inner,
      tracks: [],
      placement: { [ctx.format]: { x: cardX, y: cardY, w: cardW, h: cardH } },
    },
    {
      kind: "rect",
      id: `${id}-bar`,
      fill: ctx.accent,
      radius: px(2),
      tracks: [],
      placement: { [ctx.format]: { x: cardX + padX, y: cardY + padY, w: barW, h: contentH } },
    },
    ...wrappedRowNodes(ctx, `${id}-title`, titleWrapped.rows, titleWrapped.colGap, titleFont, titleFs, titleEm, titleLineH, titleRowGap, ctx.tokens.ink, () => textX, cardY + padY),
    ...(subWrapped ? wrappedRowNodes(ctx, `${id}-sub`, subWrapped.rows, subWrapped.colGap, subFont, subFs, 0, subLineH, subRowGap, ctx.tokens.muted, () => textX, cardY + padY + titleH + subGap) : []),
  ];
  return maybeEnteringOverlay(ctx, id, span, storyFrames, children);
}

/** Emits a kicker-size uppercase mono eyebrow overlay with the design language's accent square mark. */
function kickerOverlayNodes(
  ctx: LayoutCtx,
  clip: Extract<NonNullable<Film["overlayClips"]>[number], { kind: "text" }>,
  id: string,
  box: { x: number; w: number; anchorY: number; centred: boolean },
  span: { from: number; to: number },
  storyFrames: number,
): Node[] {
  // 33.6 px at 1080p (24 px on 9:16 reel), readable on a phone screen.
  const font = monoId(700);
  const fs = ctx.layout.type("body").fontSize;
  const em = 0.12;
  const lineH = blinkNormalLineHeight(ctx.metrics(font, fs));
  const rowGap = 0.15 * fs;
  const mark = ctx.layout.px(14);
  const markGap = ctx.layout.grid * 1.5;
  const maxTextW = Math.max(fs * 2, box.w - mark - markGap);
  const upper = clip.payload.text.trim().toUpperCase();
  const upperAccent = clip.payload.accentWord?.toUpperCase();
  const wrapped = wrapOverlayWords(ctx, upper, font, fs, em, maxTextW, upperAccent, 0.5);
  const textH = wrapped.rows.length * lineH + Math.max(0, wrapped.rows.length - 1) * rowGap;
  const totalW = mark + markGap + wrapped.maxRowW;
  const totalH = Math.max(mark, textH);
  const startX = box.x + (box.w - totalW) / 2;
  const top = box.centred ? box.anchorY - totalH / 2 : box.anchorY - totalH;
  const markY = top + (lineH - mark) / 2;
  const children: Node[] = [
    {
      kind: "rect",
      id: `${id}-mark`,
      fill: ctx.accent,
      radius: ctx.layout.px(3),
      tracks: [],
      placement: { [ctx.format]: { x: startX, y: markY, w: mark, h: mark } },
    },
    ...wrappedRowNodes(ctx, `${id}-kicker`, wrapped.rows, wrapped.colGap, font, fs, em, lineH, rowGap, ctx.tokens.ink, () => startX + mark + markGap, top),
  ];
  return maybeEnteringOverlay(ctx, id, span, storyFrames, children);
}

/** Emits a body-size readable text overlay, wrapped cleanly and centred inside its box. */
function bodyOverlayNodes(
  ctx: LayoutCtx,
  clip: Extract<NonNullable<Film["overlayClips"]>[number], { kind: "text" }>,
  id: string,
  box: { x: number; w: number; anchorY: number; centred: boolean },
  span: { from: number; to: number },
  storyFrames: number,
): Node[] {
  // 38.6 px at 1080p (27.6 px on 9:16 reel), readable on a phone screen.
  const type = ctx.layout.type("body");
  const fs = type.fontSize * 1.15;
  const em = parseFloat(type.letterSpacing) || 0;
  const font = sansId(type.fontWeight);
  const lineH = type.lineHeight * fs;
  const rowGap = 0.06 * fs;
  const maxW = Math.min(box.w, ctx.format === "long" ? ctx.layout.px(1100) : box.w);
  const wrapped = wrapOverlayWords(ctx, clip.payload.text.trim(), font, fs, em, maxW, clip.payload.accentWord);
  const totalH = wrapped.rows.length * lineH + Math.max(0, wrapped.rows.length - 1) * rowGap;
  const top = box.centred ? box.anchorY - totalH / 2 : box.anchorY - totalH;
  const children = wrappedRowNodes(
    ctx,
    `${id}-body`,
    wrapped.rows,
    wrapped.colGap,
    font,
    fs,
    em,
    lineH,
    rowGap,
    ctx.tokens.ink,
    (row) => box.x + (box.w - row.width) / 2,
    top,
  );
  return maybeEnteringOverlay(ctx, id, span, storyFrames, children);
}

/**
 * A text overlay's content: a lower-third card, a kicker eyebrow, body copy, a headline TextReveal entering from the overlay's
 * first frame, or a caption-size label (`layout.label()` in `inkAt(0.8)`; a standalone subtitle cue is drawn as one), centred in
 * the box, centred on the overlay's point or sitting on the box's bottom at 90% of the height.
 */
export function overlayTextNodes(ctx: LayoutCtx, clip: Extract<NonNullable<Film["overlayClips"]>[number], { kind: "text" | "subtitle" }>, id: string, span: { from: number; to: number }, storyFrames: number): Node[] {
  if (clip.kind === "text" && (clip.payload.lowerThird || clip.payload.subtitle)) {
    return lowerThirdOverlayNodes(ctx, clip, id, span, storyFrames);
  }
  const box = overlayTextBox(clip, ctx.width, ctx.height);
  const refuse = (why: string) => new NativeUnsupportedError([`overlay clip ${clip.id}: ${why}`]);
  if (!(box.w > 0)) throw refuse("its point leaves no room for its text inside the frame");
  if (clip.kind === "subtitle" || clip.payload.size === "caption") {
    const size = ctx.layout.label();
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
  if (clip.payload.size === "kicker") return kickerOverlayNodes(ctx, clip, id, box, span, storyFrames);
  if (clip.payload.size === "body") return bodyOverlayNodes(ctx, clip, id, box, span, storyFrames);
  const block = { text: clip.payload.text, size: "headline" as const, accentWord: clip.payload.accentWord };
  const laid = textRevealLayout(ctx, block, { x: box.x, y: 0, w: box.w, h: 0 });
  if (laid.words.some((w) => w.width > box.w)) throw refuse("a headline word wider than its overlay box is not measured against Remotion yet");
  // Under the end card the story's last frame holds, entrance and all: an overlay still entering then is not drawn natively.
  const settled = span.from + frames(MS.stagger * (laid.words.length - 1) + MS.enter * 0.6, ctx.fps) + frames(MS.enter, ctx.fps);
  if (span.to > storyFrames && settled > storyFrames - 1) throw refuse("a headline overlay still entering when the end card freezes the story is not measured against Remotion yet");
  const top = box.centred ? box.anchorY - laid.blockH / 2 : box.anchorY - laid.blockH;
  return textRevealNodes(ctx, id, block, span.from, 0, top, { x: box.x, y: top, w: box.w, h: laid.blockH });
}
