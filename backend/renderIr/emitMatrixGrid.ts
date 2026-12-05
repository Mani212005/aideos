/**
 * File Description: Lays out the MatrixGrid device (src/dl/devices.tsx `MatrixGrid`, native serif slice) for the Render IR overlay: an italic-serif "A", a grid of mono value cells between two rule borders (a cell is unlit, then lit as the shot's sweep reaches it, hot above 0.4), and the row, column and value labels in a column to its right, all centred as one flex row. Chrome pixel-snaps every box, so each cell is drawn at its snapped box in its unlit and lit state, shown for the frames that state lasts. Pure geometry from the injected measurer: no I/O.
 * Inputs and outputs: a MatrixGrid block, the frame context and the room the column gives it -> the block's size and its entering group of rects and text nodes.
 * Used by: backend/renderIr/emit.ts (nativeSupport refusals, columnTops, textCards).
 */

import { EXPO, MS, frames } from "../../src/dl/motion";
import { cssColor, hexAlpha, linearKeyframes } from "./irValues";
import { blinkNormalLineHeight, SERIF_FONT_ID, type FlowCtx } from "./emitSerifFlow";
import type { Node } from "./schema";

/** A MatrixGrid block as the film schema holds it. */
export interface MatrixGridBlock {
  values: number[][];
  rowLabel?: string;
  colLabel?: string;
  valueLabel?: string;
  sweep: "row" | "cell";
}

const MONO = "mono-400";

/** Why a MatrixGrid is not drawn natively, or undefined when it is: ragged rows, or label text outside printable ASCII. */
export function matrixGridProblem(block: MatrixGridBlock): string | undefined {
  if (block.values.some((row) => row.length !== block.values[0].length)) return "MatrixGrid rows of different lengths are not measured against Chrome";
  const label = [block.rowLabel, block.colLabel, block.valueLabel].find((t) => t !== undefined && !/^[\x20-\x7e]*$/.test(t));
  return label === undefined ? undefined : `MatrixGrid label ${JSON.stringify(label)} holds a character outside printable ASCII, which is not measured against Chrome`;
}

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

/** The geometry of one MatrixGrid: its items' sizes, the row's total width and height. */
export function matrixGridLayout(ctx: FlowCtx, block: MatrixGridBlock) {
  const g = ctx.layout.grid;
  const px = ctx.layout.px;
  const rows = block.values.length;
  const cols = block.values[0]?.length ?? 0;
  const aSize = ctx.layout.type("subhead").fontSize * 0.7;
  const aN = blinkNormalLineHeight(ctx.metrics(SERIF_FONT_ID, aSize));
  const aW = ctx.width_({ text: "A", font: SERIF_FONT_ID, size: aSize, letterSpacing: 0 });
  const cellSize = ctx.layout.type("caption").fontSize * 0.95;
  const cellN = blinkNormalLineHeight(ctx.metrics(MONO, cellSize));
  const cellW = px(104);
  const cellH = cellN + 2 * px(7);
  const gridW = 2 + 2 * px(10) + cols * cellW + (cols - 1) * px(4);
  const gridH = 2 * px(6) + rows * cellH + (rows - 1) * px(4);
  const labelSize = Number(ctx.layout.label().fontSize);
  const labelN = blinkNormalLineHeight(ctx.metrics(MONO, labelSize));
  const labels = [block.rowLabel, block.colLabel, block.valueLabel].filter((t): t is string => !!t).map((text) => ({ text: text.toUpperCase(), width: ctx.width_({ text: text.toUpperCase(), font: MONO, size: labelSize, letterSpacing: 0.14 * labelSize }) }));
  const labelsW = labels.length ? Math.max(...labels.map((l) => l.width)) : 0;
  const labelsH = labels.length ? labels.length * labelN + (labels.length - 1) * g : 0;
  const gap = g * 2.5;
  const width = aW + gap + gridW + gap + labelsW;
  const height = Math.max(aN, gridH, labelsH);
  return { g, px, rows, cols, aSize, aN, aW, cellSize, cellN, cellW, cellH, gridW, gridH, labelSize, labelN, labels, labelsW, labelsH, gap, width, height };
}

/** The timing a MatrixGrid's nodes need from the emitter. */
export interface MatrixGridTiming {
  start: number;
  index: number;
  duration: number;
  span: { from: number; to: number };
}

/** A node-level motion track over `[from, to]` of a value per frame. */
function track(property: "opacity" | "y", value: (f: number) => number, from: number, to: number) {
  return { property, keyframes: linearKeyframes(value, Math.max(0, Math.floor(from)), Math.max(0, Math.ceil(to))) };
}

/**
 * The MatrixGrid's entering group centred in `rect` with its top at `top`. Each cell lights when the sweep head passes its
 * order (one row at a time, or one cell at a time), `head = sweep * (rows | rows * cols)` over the shot's sweep window.
 */
export function matrixGridNode(ctx: FlowCtx, id: string, block: MatrixGridBlock, timing: MatrixGridTiming, rect: { x: number; w: number }, top: number): Node {
  const L = matrixGridLayout(ctx, block);
  const { px } = L;
  const fmt = ctx.format;
  const accent = ctx.accent;
  const x0 = rect.x + (rect.w - L.width) / 2;
  const children: Node[] = [{
    kind: "text", id: `${id}-a`, text: "A", font: SERIF_FONT_ID, color: ctx.tokens.muted, align: "left",
    lineHeight: L.aN / L.aSize, letterSpacing: 0, tracks: [],
    placement: { [fmt]: { x: x0, y: top + (L.height - L.aN) / 2, w: L.aW + L.aSize, h: L.aN, fontSize: L.aSize } },
  }];
  const gridX = x0 + L.aW + L.gap;
  const gridY = top + (L.height - L.gridH) / 2;
  const border = cssColor(ctx.tokens.rule(2));
  const left = snap(gridX, gridY, 1, L.gridH);
  const right = snap(gridX + L.gridW - 1, gridY, 1, L.gridH);
  children.push({ kind: "rect", id: `${id}-border-l`, fill: border, radius: 0, tracks: [], placement: { [fmt]: left } });
  children.push({ kind: "rect", id: `${id}-border-r`, fill: border, radius: 0, tracks: [], placement: { [fmt]: right } });
  const sweepFrom = timing.start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, timing.duration - frames(MS.enter + MS.move, ctx.fps));
  const total = block.sweep === "row" ? L.rows : L.rows * L.cols;
  const head = (f: number) => Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan)) * total;
  block.values.forEach((row, r) => {
    row.forEach((v, c) => {
      const key = `${id}-c${r}-${c}`;
      const order = block.sweep === "row" ? r : r * L.cols + c;
      const cx = gridX + 1 + px(10) + c * (L.cellW + px(4));
      const cy = gridY + px(6) + r * (L.cellH + px(4));
      const box = snap(cx, cy, L.cellW, L.cellH);
      const text = v.toFixed(2);
      const textW = ctx.width_({ text, font: MONO, size: L.cellSize, letterSpacing: 0 });
      const hot = v > 0.4;
      const state = (name: string, fill: string, ink: string, from: number, to: number) => {
        if (to <= from) return;
        children.push({
          kind: "group", id: `${key}-${name}`, visible: { fromFrame: from, toFrame: to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [],
          children: [
            { kind: "rect", id: `${key}-${name}-fill`, fill, radius: px(3), tracks: [], placement: { [fmt]: box } },
            {
              kind: "text", id: `${key}-${name}-text`, text, font: MONO, color: ink, align: "left",
              lineHeight: L.cellN / L.cellSize, letterSpacing: 0, tracks: [],
              placement: { [fmt]: { x: cx + (L.cellW - textW) / 2, y: cy + px(7), w: textW + L.cellSize, h: L.cellN, fontSize: L.cellSize } },
            },
          ],
        });
      };
      let on = timing.span.from;
      while (on < timing.span.to && !(head(on) > order)) on++;
      state("off", cssColor(ctx.tokens.inkAt(0.02)), cssColor(ctx.tokens.rule(3)), timing.span.from, on);
      state("on", hot ? hexAlpha(accent, 0.1 + v * 0.28) : cssColor(ctx.tokens.inkAt(0.02 + v * 0.1)), hot ? accent : cssColor(ctx.tokens.faint), on, timing.span.to);
    });
  });
  // The labels column: row label in the accent, the others muted, each a label-style line, the column centred against the grid.
  let ly = top + (L.height - L.labelsH) / 2;
  const labelX = gridX + L.gridW + L.gap;
  const present = [block.rowLabel, block.colLabel, block.valueLabel];
  let seen = 0;
  present.forEach((text, i) => {
    if (!text) return;
    const entry = L.labels[seen++];
    children.push({
      kind: "text", id: `${id}-label-${i}`, text: entry.text, font: MONO, color: i === 0 ? accent : ctx.tokens.muted, align: "left",
      lineHeight: L.labelN / L.labelSize, letterSpacing: 0.14, tracks: [],
      placement: { [fmt]: { x: labelX, y: ly, w: entry.width + L.labelSize, h: L.labelN, fontSize: L.labelSize } },
    });
    ly += L.labelN + L.g;
  });
  const from = timing.start + frames(MS.stagger * timing.index, ctx.fps);
  const enterFrames = frames(MS.enter, ctx.fps);
  const enter = (f: number) => EXPO(Math.max(0, Math.min(1, (f - from) / enterFrames)));
  return {
    kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [track("opacity", enter, from, from + enterFrames), track("y", (f) => (1 - enter(f)) * px(12), from, from + enterFrames)],
    children,
  };
}
