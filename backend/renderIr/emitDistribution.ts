/**
 * File Description: Lays out the Distribution device (src/dl/devices.tsx `Distribution`, native serif slice) for the Render IR overlay: an optional italic-serif prompt (the blank `___` in ink), one bar row per item sorted by probability (mono label right-aligned in a 90 px column, a sunken track with its fill growing with the entrance, mono value), the "sampled" chip that lands after the bars (the label chip and the winner in the italic serif) and an optional label-style note. Chrome pixel-snaps every box, so each growing fill is one snapped rect per distinct width, shown for the frames that width lasts. Pure geometry from the injected measurer: no I/O.
 * Inputs and outputs: a Distribution block, the frame context and the room the column gives it -> the block's height and its entering group of rects and text nodes.
 * Used by: backend/renderIr/emit.ts (nativeSupport refusals, columnTops, textCards).
 */

import { EXPO, MS, frames } from "../../src/dl/motion";
import { cssColor, hexAlpha, linearKeyframes } from "./irValues";
import { blinkNormalLineHeight, flowNodes, SERIF_FONT_ID, serifFlow, serifTextProblem, type FlowCtx } from "./emitSerifFlow";
import { chromeMonoAdvanceSize } from "./emitCards";
import { wrapLabel } from "./labelWrap";
import type { Node } from "./schema";

/** A Distribution block as the film schema holds it. */
export interface DistributionBlock {
  prompt?: string;
  items: Array<{ label: string; p: number }>;
  note?: string;
}

/** The label column width and the value column width of a bar row, in authored pixels. */
const LABEL_COLUMN = 90;
const VALUE_COLUMN = 48;
const TRACK_HEIGHT = 18;
const MONO = "mono-400";

/** A box in render pixels. */
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Rounds a box's edges to whole pixels as Blink paints a background. */
function snap(x: number, y: number, w: number, h: number): Box {
  const sx = Math.round(x);
  const sy = Math.round(y);
  return { x: sx, y: sy, w: Math.round(x + w) - sx, h: Math.round(y + h) - sy };
}

/**
 * Why a Distribution is not drawn natively, or undefined when it is: text outside printable ASCII (the mono and serif faces are
 * the vendored latin subsets), a label wider than its 90 px column (it would wrap or overflow into the track), and a prompt that
 * holds a word Chrome may break inside.
 */
export function distributionProblem(block: DistributionBlock, captionSize: number): string | undefined {
  const texts = [block.prompt, block.note, ...block.items.map((item) => item.label)].filter((t): t is string => t !== undefined);
  const ascii = texts.find((t) => !/^[\x20-\x7e]*$/.test(t));
  if (ascii !== undefined) return `Distribution text ${JSON.stringify(ascii)} holds a character outside printable ASCII, which is not measured against Chrome`;
  const wide = block.items.find((item) => item.label.length * 0.6 * captionSize > LABEL_COLUMN);
  if (wide) return `Distribution label ${JSON.stringify(wide.label)} is wider than its ${LABEL_COLUMN} px column (Chrome wraps or overflows it), which is not measured against Chrome`;
  return block.prompt === undefined ? undefined : serifTextProblem("Distribution prompt", block.prompt);
}

/** The geometry of one Distribution at a given column width. */
export function distributionLayout(ctx: FlowCtx, block: DistributionBlock, width: number) {
  const g = ctx.layout.grid;
  const px = ctx.layout.px;
  const caption = ctx.layout.type("caption").fontSize;
  const labelSize = Number(ctx.layout.label().fontSize);
  const sorted = [...block.items].sort((a, b) => b.p - a.p);
  const promptSize = ctx.layout.type("body").fontSize;
  const serifN = blinkNormalLineHeight(ctx.metrics(SERIF_FONT_ID, promptSize));
  const prompt = block.prompt === undefined ? undefined : block.prompt.trim().replace(/\s+/g, " ");
  const altAt: boolean[] = [];
  if (prompt !== undefined) {
    // The blank `___` is set in ink, the rest of the prompt muted.
    const parts = prompt.split("___");
    parts.forEach((part, i) => {
      for (let c = 0; c < part.length; c++) altAt.push(false);
      if (i < parts.length - 1) for (let c = 0; c < 3; c++) altAt.push(true);
    });
  }
  const flow = prompt === undefined || prompt === "" ? undefined : serifFlow(ctx, prompt, altAt, promptSize, width);
  const promptH = flow ? flow.lines.length * serifN : 0;
  const labelN = blinkNormalLineHeight(ctx.metrics(MONO, caption));
  const valueSize = caption * 0.9;
  const valueN = blinkNormalLineHeight(ctx.metrics(MONO, valueSize));
  const rowH = Math.max(labelN, px(TRACK_HEIGHT), valueN);
  // The chip: its "sampled" label and the winner baseline-aligned, 1.5 grid above and below, 2 grid either side, a 1 px border.
  const chipLabelM = ctx.metrics(MONO, labelSize);
  const chipLabelAscent = Math.round(chipLabelM.ascent);
  const winnerSize = ctx.layout.type("subhead").fontSize * 0.8;
  const winnerM = ctx.metrics(SERIF_FONT_ID, winnerSize);
  const winnerAscent = Math.round(winnerM.ascent);
  const baseline = Math.max(chipLabelAscent, winnerAscent);
  const innerH = baseline + Math.max(blinkNormalLineHeight(chipLabelM) - chipLabelAscent, blinkNormalLineHeight(winnerM) - winnerAscent);
  const chipH = innerH + 2 * 1.5 * g + 2;
  // The note is a label-style block as wide as the column: one that does not fit wraps to more lines (a text with a character
  // whose breaks are not known is `noteRefusal`, which the caller refuses).
  const noteText = block.note ? block.note.toUpperCase() : "";
  const noteMeasure = (t: string) => ctx.width_({ text: t, font: MONO, size: chromeMonoAdvanceSize(labelSize), letterSpacing: 0.14 * labelSize });
  const wrappedNote = noteText ? wrapLabel(noteText, width, (n) => noteMeasure(noteText.slice(0, n)), noteMeasure) : [];
  const noteLines = wrappedNote ?? [{ text: noteText, width: noteMeasure(noteText) }];
  const noteRefusal = wrappedNote ? undefined : `the Distribution note ${JSON.stringify(noteText)} is wider than its ${Math.round(width)} px column and has a character whose line breaks are not measured`;
  const noteLineH = block.note ? blinkNormalLineHeight(chipLabelM) : 0;
  const noteN = noteLineH * noteLines.length;
  const gap = 1.5 * g;
  let y = 0;
  const promptTop = y;
  if (flow) y += promptH + g + gap;
  const rowTops = sorted.map(() => {
    const top = y;
    y += rowH + gap;
    return top;
  });
  const chipTop = y + g;
  y = chipTop + chipH;
  const noteTop = y + gap;
  if (block.note) y = noteTop + noteN;
  return { g, px, caption, labelSize, sorted, promptSize, serifN, flow, promptH, promptTop, labelN, valueSize, valueN, rowH, rowTops, chipTop, chipH, chipBaseline: baseline, chipLabelM, winnerSize, winnerM, noteN, noteLineH, noteLines, noteRefusal, noteTop, height: y };
}

/** The result of laying a Distribution out: its height, and a builder for its nodes at a top. */
/** Why a Distribution's note cannot be wrapped natively in a column `width` wide, or undefined. */
export function distributionNoteRefusal(ctx: FlowCtx, block: DistributionBlock, width: number): string | undefined {
  return distributionLayout(ctx, block, width).noteRefusal;
}

export function distributionHeight(ctx: FlowCtx, block: DistributionBlock, width: number): number {
  return distributionLayout(ctx, block, width).height;
}

/** The timing a Distribution's nodes need from the emitter. */
export interface DistributionTiming {
  /** The block's first frame (the shot's content start) and its entrance stagger index. */
  start: number;
  index: number;
  /** The shot's frames, for the sweep window, and the span the card is visible over. */
  duration: number;
  span: { from: number; to: number };
}

/** A node-level motion track over `[from, to]` of a value per frame. */
function track(property: "opacity" | "y", value: (f: number) => number, from: number, to: number) {
  return { property, keyframes: linearKeyframes(value, Math.max(0, Math.floor(from)), Math.max(0, Math.ceil(to))) };
}

/**
 * The Distribution's entering group with its box (`width` wide, `x`) and its top at `top`. The bars grow from the block's start
 * (devices.tsx: `useProgress(start, 900, stagger * index + enter)`, each bar's own fraction `(grow - 0.08 i) / 0.6` of its
 * probability), and the chip lands once the sweep passes 5% (`useSweep(start, duration, 600)`), rising by `px(12)` while the
 * sweep's first sixth passes.
 */
export function distributionNode(ctx: FlowCtx, id: string, block: DistributionBlock, timing: DistributionTiming, box: { x: number; w: number }, top: number): Node {
  const L = distributionLayout(ctx, block, box.w);
  const { g, px } = L;
  const children: Node[] = [];
  const fmt = ctx.format;
  const accent = ctx.accent;
  const place = (b: Box) => ({ [fmt]: b });
  if (L.flow && block.prompt !== undefined) {
    children.push(...flowNodes(ctx, `${id}-prompt`, L.flow, L.promptSize, L.serifN, box.x, top + L.promptTop, { base: ctx.tokens.muted, alt: ctx.tokens.ink }));
  }
  const trackX = box.x + px(LABEL_COLUMN) + gapOf(g);
  const trackW = box.w - px(LABEL_COLUMN) - px(VALUE_COLUMN) - 2 * gapOf(g);
  const valueX = trackX + trackW + gapOf(g);
  const growFrom = timing.start + frames(MS.stagger * timing.index + MS.enter, ctx.fps);
  const growFrames = frames(900, ctx.fps);
  const grow = (f: number) => EXPO(Math.max(0, Math.min(1, (f - growFrom) / growFrames)));
  L.sorted.forEach((item, i) => {
    const rowTop = top + L.rowTops[i];
    const winner = i === 0;
    const labelY = rowTop + (L.rowH - L.labelN) / 2;
    const valueY = rowTop + (L.rowH - L.valueN) / 2;
    const label = item.label;
    const labelW = ctx.width_({ text: label, font: MONO, size: L.caption, letterSpacing: 0 });
    children.push({
      kind: "text", id: `${id}-r${i}-label`, text: label, font: MONO, color: winner ? accent : cssColor(ctx.tokens.faint), align: "left",
      lineHeight: L.labelN / L.caption, letterSpacing: 0, tracks: [],
      placement: { [fmt]: { x: box.x + px(LABEL_COLUMN) - labelW, y: labelY, w: labelW + L.caption, h: L.labelN, fontSize: L.caption } },
    });
    const valueText = item.p.toFixed(2);
    children.push({
      kind: "text", id: `${id}-r${i}-value`, text: valueText, font: MONO, color: winner ? accent : cssColor(ctx.tokens.faint), align: "left",
      lineHeight: L.valueN / L.valueSize, letterSpacing: 0, tracks: [],
      placement: { [fmt]: { x: valueX, y: valueY, w: ctx.width_({ text: valueText, font: MONO, size: L.valueSize, letterSpacing: 0 }) + L.valueSize, h: L.valueN, fontSize: L.valueSize } },
    });
    const trackBox = snap(trackX, rowTop + (L.rowH - px(TRACK_HEIGHT)) / 2, trackW, px(TRACK_HEIGHT));
    children.push({ kind: "rect", id: `${id}-r${i}-track`, fill: cssColor(ctx.tokens.inkAt(0.05)), radius: px(2), tracks: [], placement: place(trackBox) });
    // The fill's width is a percentage of the track: Blink snaps its right edge each frame, so one rect per distinct snapped width.
    const fraction = (f: number) => Math.max(0, Math.min(1, (grow(f) - i * 0.08) / 0.6)) * item.p;
    const fillColour = winner ? accent : cssColor(ctx.tokens.rule(2.2));
    const rawTop = rowTop + (L.rowH - px(TRACK_HEIGHT)) / 2;
    let runStart = timing.span.from;
    let runKey = "";
    let runBox: Box | undefined;
    const flush = (to: number) => {
      if (runBox && to > runStart && runBox.w > 0) {
        children.push({
          kind: "group", id: `${id}-r${i}-fill-${runStart}`, visible: { fromFrame: runStart, toFrame: to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [],
          children: [{ kind: "rect", id: `${id}-r${i}-fill-${runStart}-rect`, fill: fillColour, radius: px(2), tracks: [], placement: place(runBox) }],
        });
      }
    };
    for (let f = timing.span.from; f < timing.span.to; f++) {
      const b = snap(trackX, rawTop, trackW * fraction(f), px(TRACK_HEIGHT));
      const key = `${b.x},${b.y},${b.w},${b.h}`;
      if (key !== runKey) {
        flush(f);
        runStart = f;
        runKey = key;
        runBox = b;
      }
    }
    flush(timing.span.to);
  });
  children.push(...chipNodes(ctx, id, L, timing, box, top));
  if (block.note) {
    L.noteLines.forEach((line, k) => {
      const noteW = L.noteLines.length === 1 ? ctx.width_({ text: line.text, font: MONO, size: L.labelSize, letterSpacing: 0.14 * L.labelSize }) : line.width;
      children.push({
        kind: "text", id: k === 0 ? `${id}-note` : `${id}-note-${k}`, text: line.text, font: MONO, color: ctx.tokens.muted, align: "left",
        lineHeight: L.noteLineH / L.labelSize, letterSpacing: 0.14, tracks: [],
        placement: { [fmt]: { x: box.x, y: top + L.noteTop + k * L.noteLineH, w: noteW + L.labelSize, h: L.noteLineH, fontSize: L.labelSize } },
      });
    });
  }
  const from = timing.start + frames(MS.stagger * timing.index, ctx.fps);
  const enterFrames = frames(MS.enter, ctx.fps);
  const enter = (f: number) => EXPO(Math.max(0, Math.min(1, (f - from) / enterFrames)));
  return {
    kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [track("opacity", enter, from, from + enterFrames), track("y", (f) => (1 - enter(f)) * px(12), from, from + enterFrames)],
    children,
  };
}

/** The gap between a row's items and the column's children: 1.5 grid. */
function gapOf(g: number): number {
  return 1.5 * g;
}

/** The sampled chip: its fill and border from the frame the sweep passes 5%, rising as the sweep's first sixth passes. */
function chipNodes(ctx: FlowCtx, id: string, L: ReturnType<typeof distributionLayout>, timing: DistributionTiming, box: { x: number; w: number }, top: number): Node[] {
  const { g, px } = L;
  const fmt = ctx.format;
  const enterFrames = frames(MS.enter, ctx.fps);
  const sweepFrom = timing.start + enterFrames + frames(600, ctx.fps);
  const sweepEnd = timing.start + enterFrames + Math.max(1, timing.duration - frames(MS.enter + MS.move, ctx.fps));
  const sample = (f: number) => Math.max(0, Math.min(1, (f - sweepFrom) / (sweepEnd - sweepFrom)));
  // The chip shows from the first frame the sweep is past 5%.
  let on = timing.span.from;
  while (on < timing.span.to && !(sample(on) > 0.05)) on++;
  if (on >= timing.span.to) return [];
  const riseEnd = Math.min(timing.span.to, Math.ceil(sweepFrom + (sweepEnd - sweepFrom) / 6) + 1);
  const x = box.x;
  const y = top + L.chipTop;
  const b = snap(x, y, box.w, L.chipH);
  const winner = L.sorted[0]?.label ?? "";
  const winnerW = ctx.width_({ text: winner, font: SERIF_FONT_ID, size: L.winnerSize, letterSpacing: 0 });
  const innerX = x + 1 + 2 * g;
  const innerTop = y + 1 + 1.5 * g;
  const labelH = blinkNormalLineHeight(L.chipLabelM);
  const winnerH = blinkNormalLineHeight(L.winnerM);
  const sampled = "SAMPLED";
  const sampledW = ctx.width_({ text: sampled, font: MONO, size: L.labelSize, letterSpacing: 0.14 * L.labelSize });
  const children: Node[] = [
    { kind: "rect", id: `${id}-chip-fill`, fill: hexAlpha(ctx.accent, 0.1), radius: ctx.layout.radius.chip, tracks: [], placement: { [fmt]: b } },
    { kind: "rect", id: `${id}-chip-border`, radius: ctx.layout.radius.chip - 0.5, tracks: [], stroke: { color: ctx.accent, width: 1 }, placement: { [fmt]: { x: b.x + 0.5, y: b.y + 0.5, w: b.w - 1, h: b.h - 1 } } },
    {
      kind: "text", id: `${id}-chip-label`, text: sampled, font: MONO, color: ctx.accent, align: "left",
      lineHeight: labelH / L.labelSize, letterSpacing: 0.14, tracks: [],
      placement: { [fmt]: { x: innerX, y: innerTop + (L.chipBaseline - Math.round(L.chipLabelM.ascent)), w: sampledW + L.labelSize, h: labelH, fontSize: L.labelSize } },
    },
    {
      kind: "text", id: `${id}-chip-winner`, text: winner, font: SERIF_FONT_ID, color: ctx.tokens.ink, align: "left",
      lineHeight: winnerH / L.winnerSize, letterSpacing: 0, tracks: [],
      placement: { [fmt]: { x: x + box.w - 1 - 2 * g - winnerW, y: innerTop + (L.chipBaseline - Math.round(L.winnerM.ascent)), w: winnerW + L.winnerSize, h: winnerH, fontSize: L.winnerSize } },
    },
  ];
  return [{
    kind: "group", id: `${id}-chip`, visible: { fromFrame: on, toFrame: timing.span.to }, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [track("y", (f) => (1 - Math.min(1, sample(f) * 6)) * px(12), on, riseEnd)],
    children,
  }];
}
