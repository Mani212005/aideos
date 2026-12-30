/**
 * File Description: Lays out the Distribution device (src/dl/devices.tsx `Distribution`, native serif slice) for the Render IR overlay: an optional italic-serif prompt (the blank `___` in ink), one bar row per item sorted by probability (mono label right-aligned in a 90 px column, a sunken track with its fill growing with the entrance, mono value), the "sampled" chip that lands after the bars (the label chip and the winner in the italic serif) and an optional label-style note. Chrome pixel-snaps every box, so each growing fill is one snapped rect per distinct width, shown for the frames that width lasts. Pure geometry from the injected measurer: no I/O.
 * Inputs and outputs: a Distribution block, the frame context and the room the column gives it -> the block's height and its entering group of rects and text nodes.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport refusals), backend/renderIr/emitTextCards.ts (the block column and the text cards).
 */

import { EXPO, MS, frames } from "../../src/dl/motion";
import { cssColor, hexAlpha, motionTrack, snapBox, type Box } from "./irValues";
import { blinkNormalLineHeight, flowNodes, SERIF_FONT_ID, serifFlow, serifTextProblem, type FlowCtx } from "./emitSerifFlow";
import { chromeMonoAdvanceSize, entering, line } from "./emitCards";
import { unsupportedTextMessage } from "./fontCoverage";
import { wrapLabel } from "./labelWrap";
import type { Node } from "./schema";
import type { Block } from "../../src/dl/schema";

/** A Distribution block as the film schema holds it. */
export type DistributionBlock = Extract<Block, { c: "Distribution" }>;

/** The label column width and the value column width of a bar row, in authored pixels. */
const LABEL_COLUMN = 90;
const VALUE_COLUMN = 48;
const TRACK_HEIGHT = 18;
const MONO = "mono-400";

/**
 * Why a Distribution is not drawn natively, or undefined when it is: any character no shipped font can draw.
 */
export function distributionProblem(block: DistributionBlock): string | undefined {
  if (block.prompt !== undefined) {
    const promptProblem = serifTextProblem("Distribution prompt", block.prompt);
    if (promptProblem) return promptProblem;
  }
  if (block.note !== undefined) {
    const noteProblem = unsupportedTextMessage("Distribution note", block.note, "mono", { uppercase: true });
    if (noteProblem) return noteProblem;
  }
  for (const item of block.items) {
    const monoProblem = unsupportedTextMessage("Distribution label", item.label, "mono");
    if (monoProblem) return monoProblem;
    const serifProblem = unsupportedTextMessage("Distribution label", item.label, "serif");
    if (serifProblem) return serifProblem;
  }
  return undefined;
}

/** The geometry of one Distribution at a given column width. */
export function distributionLayout(ctx: FlowCtx, block: DistributionBlock, width: number) {
  const g = ctx.layout.grid;
  const px = ctx.layout.px;
  const caption = ctx.layout.type("caption").fontSize;
  const labelSize = ctx.layout.label();
  const sorted = [...block.items].sort((a, b) => b.p - a.p);
  const promptSize = ctx.layout.type("body").fontSize;
  const serifN = blinkNormalLineHeight(ctx.metrics(SERIF_FONT_ID, promptSize));
  const prompt = block.prompt === undefined ? undefined : block.prompt.normalize("NFC").trim().replace(/\s+/g, " ");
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
  // The chip: its "sampled" label and the winner baseline-aligned, 1.5 grid above and below, 2 grid either side, a 1 px border.
  const chipLabelM = ctx.metrics(MONO, labelSize);
  const chipLabelAscent = Math.round(chipLabelM.ascent);
  const winnerSize = ctx.layout.type("subhead").fontSize * 0.8;
  const winnerM = ctx.metrics(SERIF_FONT_ID, winnerSize);
  const winnerAscent = Math.round(winnerM.ascent);
  const baseline = Math.max(chipLabelAscent, winnerAscent);
  const innerH = baseline + Math.max(blinkNormalLineHeight(chipLabelM) - chipLabelAscent, blinkNormalLineHeight(winnerM) - winnerAscent);
  const chipH = innerH + 2 * 1.5 * g + 2;
  const labelMeasure = (t: string) => ctx.width_({ text: t, font: MONO, size: caption, letterSpacing: 0 });
  const minLabelCol = px(LABEL_COLUMN);
  const maxLabelCol = Math.max(minLabelCol, Math.floor(width * 0.45));
  const itemLines = sorted.map((item) => {
    const text = item.label.normalize("NFC");
    const singleW = labelMeasure(text);
    const wrapped = wrapLabel(text, maxLabelCol, (n) => labelMeasure(text.slice(0, n)), labelMeasure);
    return singleW <= maxLabelCol ? [{ text, width: singleW }] : wrapped;
  });
  let labelRefusal: string | undefined;
  let maxLineW = 0;
  itemLines.forEach((lines, i) => {
    for (const l of lines) {
      if (l.width > maxLineW) maxLineW = l.width;
      if (!labelRefusal && l.width > maxLabelCol) {
        labelRefusal = `Distribution label ${JSON.stringify(sorted[i].label)} (${Math.round(l.width)} px) does not fit its ${maxLabelCol} px column`;
      }
    }
  });
  const labelCol = Math.min(maxLabelCol, Math.max(minLabelCol, Math.ceil(maxLineW)));
  const rowHeights = itemLines.map((lines) => Math.max(lines.length * labelN, px(TRACK_HEIGHT), valueN));
  // The note is a label-style block as wide as the column: one that does not fit wraps to more lines.
  const noteText = block.note ? block.note.normalize("NFC").toUpperCase() : "";
  const noteMeasure = (t: string) => ctx.width_({ text: t, font: MONO, size: chromeMonoAdvanceSize(labelSize), letterSpacing: 0.14 * labelSize });
  const noteLines = noteText ? wrapLabel(noteText, width, (n) => noteMeasure(noteText.slice(0, n)), noteMeasure) : [];
  const noteLineH = block.note ? blinkNormalLineHeight(chipLabelM) : 0;
  const noteN = noteLineH * noteLines.length;
  const gap = 1.5 * g;
  let y = 0;
  if (flow) y += promptH + g + gap;
  const rowTops = sorted.map((_, i) => {
    const top = y;
    y += rowHeights[i] + gap;
    return top;
  });
  const chipTop = y + g;
  y = chipTop + chipH;
  const noteTop = y + gap;
  if (block.note) y = noteTop + noteN;
  return { g, gap, px, caption, labelSize, sorted, labelCol, itemLines, labelRefusal, promptSize, serifN, flow, labelN, valueSize, valueN, rowHeights, rowTops, chipTop, chipH, chipBaseline: baseline, chipLabelM, winnerSize, winnerM, noteLineH, noteLines, noteTop, height: y };
}

/** Why a Distribution's label cannot fit in a column `width` wide even after wrapping, or undefined. */
export function distributionLabelRefusal(ctx: FlowCtx, block: DistributionBlock, width: number): string | undefined {
  return distributionLayout(ctx, block, width).labelRefusal;
}

/** A Distribution's height in a column `width` wide. */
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

/**
 * The Distribution's entering group with its box (`width` wide, `x`) and its top at `top`. The bars grow from the block's start
 * (devices.tsx: `useProgress(start, 900, stagger * index + enter)`, each bar's own fraction `(grow - 0.08 i) / 0.6` of its
 * probability), and the chip lands once the sweep passes 5% (`useSweep(start, duration, 600)`), rising by `px(12)` while the
 * sweep's first sixth passes.
 */
export function distributionNode(ctx: FlowCtx, id: string, block: DistributionBlock, timing: DistributionTiming, box: { x: number; w: number }, top: number): Node {
  const L = distributionLayout(ctx, block, box.w);
  const { px } = L;
  const children: Node[] = [];
  const fmt = ctx.format;
  const accent = ctx.accent;
  const place = (b: Box) => ({ [fmt]: b });
  if (L.flow && block.prompt !== undefined) {
    children.push(...flowNodes(ctx, `${id}-prompt`, L.flow, L.promptSize, L.serifN, box.x, top, { base: ctx.tokens.muted, alt: ctx.tokens.ink }));
  }
  const trackX = box.x + L.labelCol + L.gap;
  const trackW = box.w - L.labelCol - px(VALUE_COLUMN) - 2 * L.gap;
  const valueX = trackX + trackW + L.gap;
  const growFrom = timing.start + frames(MS.stagger * timing.index + MS.enter, ctx.fps);
  const growFrames = frames(900, ctx.fps);
  const grow = (f: number) => EXPO(Math.max(0, Math.min(1, (f - growFrom) / growFrames)));
  L.sorted.forEach((item, i) => {
    const rowTop = top + L.rowTops[i];
    const rowH = L.rowHeights[i];
    const winner = i === 0;
    const lines = L.itemLines[i];
    const labelY = rowTop + (rowH - lines.length * L.labelN) / 2;
    const valueY = rowTop + (rowH - L.valueN) / 2;
    const labelColor = winner ? accent : cssColor(ctx.tokens.faint);
    lines.forEach((seg, k) => {
      children.push(line(ctx, k === 0 ? `${id}-r${i}-label` : `${id}-r${i}-label-${k}`, seg.text, MONO, L.caption, labelColor, box.x + L.labelCol - seg.width, labelY + k * L.labelN, L.labelN, seg.width));
    });
    const valueText = item.p.toFixed(2);
    const valueW = ctx.width_({ text: valueText, font: MONO, size: L.valueSize, letterSpacing: 0 });
    children.push(line(ctx, `${id}-r${i}-value`, valueText, MONO, L.valueSize, labelColor, valueX, valueY, L.valueN, valueW));
    const trackBox = snapBox(trackX, rowTop + (rowH - px(TRACK_HEIGHT)) / 2, trackW, px(TRACK_HEIGHT));
    children.push({ kind: "rect", id: `${id}-r${i}-track`, fill: cssColor(ctx.tokens.inkAt(0.05)), radius: px(2), tracks: [], placement: place(trackBox) });
    // The fill's width is a percentage of the track: Blink snaps its right edge each frame, so one rect per distinct snapped width.
    const fraction = (f: number) => Math.max(0, Math.min(1, (grow(f) - i * 0.08) / 0.6)) * item.p;
    const fillColour = winner ? accent : cssColor(ctx.tokens.rule(2.2));
    const rawTop = rowTop + (rowH - px(TRACK_HEIGHT)) / 2;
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
      const b = snapBox(trackX, rawTop, trackW * fraction(f), px(TRACK_HEIGHT));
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
    L.noteLines.forEach((note, k) => {
      const noteW = L.noteLines.length === 1 ? ctx.width_({ text: note.text, font: MONO, size: L.labelSize, letterSpacing: 0.14 * L.labelSize }) : note.width;
      children.push(line(ctx, k === 0 ? `${id}-note` : `${id}-note-${k}`, note.text, MONO, L.labelSize, ctx.tokens.muted, box.x, top + L.noteTop + k * L.noteLineH, L.noteLineH, noteW, 0.14));
    });
  }
  return entering(ctx, id, timing, children);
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
  const b = snapBox(x, y, box.w, L.chipH);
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
    line(ctx, `${id}-chip-label`, sampled, MONO, L.labelSize, ctx.accent, innerX, innerTop + (L.chipBaseline - Math.round(L.chipLabelM.ascent)), labelH, sampledW, 0.14),
    line(ctx, `${id}-chip-winner`, winner, SERIF_FONT_ID, L.winnerSize, ctx.tokens.ink, x + box.w - 1 - 2 * g - winnerW, innerTop + (L.chipBaseline - Math.round(L.winnerM.ascent)), winnerH, winnerW),
  ];
  return [{
    kind: "group", id: `${id}-chip`, visible: { fromFrame: on, toFrame: timing.span.to }, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [motionTrack("y", (f) => (1 - Math.min(1, sample(f) * 6)) * px(12), on, riseEnd)],
    children,
  }];
}
