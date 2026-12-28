/**
 * File Description: The TokenStrip block of the Render IR emitter (devices.tsx `TokenStrip`, P2.5b): the refusal for a caption too wide for its column, the layout of the mono chips in a wrapping row with an optional label-style caption below, and the chips' and caption's nodes with the lit chips' entrance.
 * Inputs and outputs: a card's layout context, the block's tokens, lit chips and caption and the box it is laid out in (or the layout, format and stage for the width check) -> the strip's rows, height and entering group of nodes; or the reason the strip is not drawn natively.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport refusals), backend/renderIr/emitTextCards.ts (the block column and the text cards).
 */

import type { Shot } from "../../src/dl/schema";
import type { DLLayout } from "../../src/dl/tokens";
import { MS, frames } from "../../src/dl/motion";
import type { Node } from "./schema";
import { cssColor, hexAlpha, rgbHex } from "./irValues";
import { firstUnsupportedBreakChar } from "./lineBreaks";
import { MONO_ADVANCE_EM, monoId, motionTrack, progressAt, wrapCaption, type LayoutCtx } from "./emitCard";
import { panelColumnBox } from "./emitPanelLayout";
import type { NativeFormat } from "./emitTypes";

/**
 * Why a TokenStrip cannot be laid out natively in its panel, or undefined: its caption must fit on one line in the column (a
 * caption that wraps is not measured). Uses the mono advance, so it runs before any measuring.
 */
export function tokenStripTooWide(block: { caption?: string }, layout: DLLayout, format: NativeFormat, stage: Shot["stage"], captions: boolean): string | undefined {
  if (!block.caption) return undefined;
  // A caption that wraps is drawn line by line when its characters' breaks are measured (printable ASCII); else it is refused.
  if (firstUnsupportedBreakChar(block.caption.toUpperCase()) === undefined) return undefined;
  const available = panelColumnBox(layout, format, stage, captions).w;
  const size = Number(layout.label().fontSize);
  const captionW = block.caption.length * (MONO_ADVANCE_EM + 0.14) * size;
  return captionW > available ? `a TokenStrip caption ${Math.round(captionW)} px wide wraps in its ${Math.round(available)} px column, which is not measured against Remotion yet` : undefined;
}

/**
 * A TokenStrip's layout (devices.tsx `TokenStrip`, P2.5b): mono chips (0.9 of the body size, padding one grid by 1.5 grid,
 * a 1 px border, the chip radius times 0.6) in a wrapping row with a one-grid gap, and an optional label-style caption two
 * grids below. The block is as wide as its widest content up to the column (`fit-content`) and centred in it; chips wrap
 * greedily and sit at the left of each row; the caption sits at the block's left.
 */
export function tokenStripLayout(ctx: LayoutCtx, block: { tokens: string[]; caption?: string }, rect: { x: number; y: number; w: number; h: number }) {
  const g = ctx.layout.grid;
  const size = ctx.layout.type("body").fontSize * 0.9;
  const font = monoId(400);
  // Blink's `line-height: normal` is the rounded ascent plus the rounded descent (JetBrains Mono has no line gap): 28 px at the
  // reel's 21.6 px, where the native line metrics round the sum instead (29).
  const metrics = ctx.metrics(font, size);
  const m = { ...metrics, height: Math.round(metrics.ascent) + Math.round(metrics.descent) };
  const chipH = m.height + 2 * g + 2;
  const chips = block.tokens.map((text) => {
    const textW = ctx.width_({ text, font, size, letterSpacing: 0 });
    return { text, textW, w: textW + 3 * g + 2 };
  });
  const labelSize = Number(ctx.layout.label().fontSize);
  const labelM = ctx.metrics(font, labelSize);
  const caption = block.caption ? block.caption.toUpperCase() : "";
  const captionW = caption ? ctx.width_({ text: caption, font, size: labelSize, letterSpacing: 0.14 * labelSize }) : 0;
  let rowMax = 0;
  let rowX = 0;
  for (const c of chips) {
    rowMax = rowX + c.w;
    rowX += c.w + g;
  }
  const width = Math.min(Math.max(rowMax, captionW), rect.w);
  const placed: Array<{ text: string; textW: number; w: number; x: number; y: number }> = [];
  let x = 0;
  let y = 0;
  for (const chip of chips) {
    if (x > 0 && x + chip.w > width) {
      x = 0;
      y += chipH + g;
    }
    placed.push({ ...chip, x, y });
    x += chip.w + g;
  }
  const rowsH = y + chipH;
  // A caption wider than the block wraps in it, line by line as Chrome breaks it (a caption that fits is one line as before).
  const wrapped = caption ? wrapCaption(ctx, caption, width, font, labelSize) : [];
  const lines = wrapped.length === 1 ? [{ text: caption, width: captionW }] : wrapped;
  const height = rowsH + (caption ? 2 * g + labelM.height * lines.length : 0);
  return { g, size, font, m, chipH, chips: placed, labelSize, labelM, captionLines: lines, rowsH, width, height };
}

/**
 * Lays out a TokenStrip from `top` in `rect`: each chip off (sunken fill, rule border, muted text) until the shot's sweep
 * reaches it (devices.tsx `useSweep`: linear from the entrance's end to a move before the shot's end), then on (an accent
 * fill fading from 0.1 to 0.18 as the sweep crosses it, an accent border at 0.5, ink text); a `lit` chip is on from the
 * start at 0.22. The block enters as one.
 */
export function tokenStripNodes(ctx: LayoutCtx, id: string, block: { tokens: string[]; lit: number[]; caption?: string }, start: number, index: number, top: number, rect: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
  const L = tokenStripLayout(ctx, block, rect);
  const x0 = rect.x + (rect.w - L.width) / 2;
  const radius = ctx.layout.radius.chip * 0.6;
  const sweepFrom = start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, duration - frames(MS.enter + MS.move, ctx.fps));
  const head = (f: number) => Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan)) * block.tokens.length;
  const accent = ctx.accent;
  const children: Node[] = [];
  // One chip in one state: its fill, its border on the 1 px band, and its text.
  const chipNodes = (key: string, chip: (typeof L.chips)[number], fill: string, border: string, ink: string, fillTracks: ReturnType<typeof motionTrack>[] = []): Node[] => {
    const cx = x0 + chip.x;
    const cy = top + chip.y;
    // Blink paints a box's background and border pixel-snapped (each edge rounded to a whole pixel), so the 1 px border is one
    // crisp row; the text inside keeps its fractional position.
    const bx = Math.round(cx);
    const by = Math.round(cy);
    const bw = Math.round(cx + chip.w) - bx;
    const bh = Math.round(cy + L.chipH) - by;
    return [
      { kind: "rect", id: `${key}-fill`, fill, radius, tracks: fillTracks, placement: { [ctx.format]: { x: bx, y: by, w: bw, h: bh } } },
      { kind: "rect", id: `${key}-border`, radius: radius - 0.5, tracks: [], stroke: { color: border, width: 1 }, placement: { [ctx.format]: { x: bx + 0.5, y: by + 0.5, w: bw - 1, h: bh - 1 } } },
      {
        kind: "text", id: `${key}-text`, text: chip.text, font: L.font, color: ink, align: "left", lineHeight: L.m.height / L.size, letterSpacing: 0, tracks: [],
        placement: { [ctx.format]: { x: cx + 1 + 1.5 * L.g, y: cy + 1 + L.g, w: chip.textW + L.size, h: L.m.height, fontSize: L.size } },
      },
    ];
  };
  const onBorder = hexAlpha(accent, 0.5);
  L.chips.forEach((chip, i) => {
    const key = `${id}-c${i}`;
    if (block.lit.includes(i)) {
      children.push(...chipNodes(key, chip, hexAlpha(accent, 0.22), onBorder, rgbHex(ctx.tokens.ink)));
      return;
    }
    let on = span.from;
    while (on < span.to && !(head(on) > i)) on++;
    if (on > span.from) {
      children.push({ kind: "group", id: `${key}-off`, visible: { fromFrame: span.from, toFrame: on }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [],
        children: chipNodes(`${key}-off`, chip, cssColor(ctx.tokens.sunken), cssColor(ctx.tokens.rule()), rgbHex(ctx.tokens.muted)) });
    }
    if (on < span.to) {
      const landing = (f: number) => 0.1 + Math.max(0, Math.min(1, head(f) - i)) * 0.08;
      children.push({ kind: "group", id: `${key}-on`, visible: { fromFrame: on, toFrame: span.to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [],
        children: chipNodes(`${key}-on`, chip, accent, onBorder, rgbHex(ctx.tokens.ink), [motionTrack("opacity", landing, on, Math.min(span.to, Math.ceil(sweepFrom + ((i + 1) / block.tokens.length) * sweepSpan) + 1))]) });
    }
  });
  L.captionLines.forEach((line, k) => {
    children.push({
      kind: "text", id: k === 0 ? `${id}-caption` : `${id}-caption-${k}`, text: line.text, font: L.font, color: rgbHex(ctx.tokens.muted), align: "left", lineHeight: L.labelM.height / L.labelSize, letterSpacing: 0.14, tracks: [],
      placement: { [ctx.format]: { x: x0, y: top + L.rowsH + 2 * L.g + k * L.labelM.height, w: line.width + L.labelSize, h: L.labelM.height, fontSize: L.labelSize } },
    });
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
