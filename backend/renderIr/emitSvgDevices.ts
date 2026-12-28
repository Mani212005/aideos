/**
 * File Description: The devices of the Render IR emitter that are drawn as their own generated SVG (Plot, AttentionArcs, VectorSpace and ScaleBar, devices.tsx and primitives.tsx): the meet fit of a device's units in its box, the group that places the generated asset in a card with the block's entrance, and each device's layout (its asset's colours, the draw-on or sweep progress and, for AttentionArcs, its note under the picture).
 * Inputs and outputs: a card's layout context, the block, its box, start and index, the shot's duration and frame span -> the block's entering group holding the svg node, and the asset and package file it registers in the context.
 * Used by: backend/renderIr/emitTextCards.ts (the block column and the text cards).
 */

import { SERIF } from "../../src/dl/tokens";
import { MS, frames } from "../../src/dl/motion";
import type { Keyframe, Node } from "./schema";
import { motionTrack, rgbHex, snapBox } from "./irValues";
import { monoId, progressAt, wrapCaption, type LayoutCtx } from "./emitCard";
import { plotAsset, PLOT_HEIGHT, PLOT_WIDTH, type PlotBlock } from "./emitPlot";
import { scaleBarAsset, SCALE_BAR_HEIGHT, SCALE_BAR_WIDTH, type ScaleBarBlock } from "./emitScaleBar";
import { attentionArcsAsset, ATTENTION_ARCS_HEIGHT, ATTENTION_ARCS_WIDTH, type AttentionArcsBlock } from "./emitAttentionArcs";
import { vectorSpaceAsset, VECTOR_SPACE_HEIGHT, VECTOR_SPACE_WIDTH, type VectorSpaceBlock } from "./emitVectorSpace";
import { blinkNormalLineHeight } from "./emitSerifFlow";

/** The meet fit of a device's own units (`w` x `h`) in a box: its scale and its centred top left, as `preserveAspectRatio` meet places an svg's viewBox. */
function meetFit(laid: { x: number; y: number; w: number; h: number }, w: number, h: number) {
  // Blink paints a replaced element (the svg) at its pixel-snapped box, each edge rounded to a whole pixel.
  const box = snapBox(laid.x, laid.y, laid.w, laid.h);
  const scale = Math.min(box.w / w, box.h / h);
  const x = box.x + (box.w - w * scale) / 2;
  const y = box.y + (box.h - h * scale) / 2;
  // The svg element's own box, in the device's units: Chrome clips the device's content to it.
  return { scale, x, y, viewport: { x: (box.x - x) / scale, y: (box.y - y) / scale, w: box.w / scale, h: box.h / scale } };
}

/**
 * Places a device drawn as its own generated SVG in a card: registers the asset and its package file and returns the block's
 * group (entering as one, from `from`) holding the svg node at the fitted scale and offset, with the device's element tracks.
 */
function svgDeviceNode(ctx: LayoutCtx, id: string, from: number, fit: { scale: number; x: number; y: number }, asset: { svg: string; elementIds: string[]; tracks: Array<{ target: string; property: string; keyframes: Keyframe[] }> }): Node {
  const assetId = `svg-${id}`;
  const path = `visuals/${id}.svg`;
  ctx.extras.assets.push({ kind: "svg", id: assetId, path, elementIds: asset.elementIds });
  ctx.extras.files.push({ path, text: asset.svg });
  const enterFrames = frames(MS.enter, ctx.fps);
  const rise = ctx.layout.px(12);
  const enter = (f: number) => progressAt(f, from, enterFrames);
  return {
    kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [motionTrack("opacity", enter, from, from + enterFrames), motionTrack("y", (f) => (1 - enter(f)) * rise, from, from + enterFrames)],
    children: [{ kind: "svg", id: `${id}-svg`, asset: assetId, x: fit.x, y: fit.y, scale: fit.scale, rotation: 0, layer: 0, tracks: [], elementTracks: asset.tracks as Extract<Node, { kind: "svg" }>["elementTracks"] }],
  };
}

/**
 * Lays out a Plot (primitives.tsx `Plot`, P2.8a) in `box`, the height its column leaves it (`flex: 1`): its SVG (520 x 300
 * units) fills the box as `preserveAspectRatio` meet does, scaled to the smaller fit and centred, drawn on by its own progress
 * (ease-out-expo over 2600 ms from its start, staggered by its index). The plot's asset is generated here
 * (backend/renderIr/emitPlot.ts) and placed as an svg node in the card; the block enters as one.
 */
export function plotNodes(ctx: LayoutCtx, id: string, block: PlotBlock, start: number, index: number, box: { x: number; y: number; w: number; h: number }, span: { from: number; to: number }): Node {
  const fit = meetFit(box, PLOT_WIDTH, PLOT_HEIGHT);
  const from = start + frames(MS.stagger * index, ctx.fps);
  const progress = (f: number) => progressAt(f, from, frames(2600, ctx.fps));
  const colours = { grid: ctx.tokens.rule(0.6), axes: ctx.tokens.rule(2), accent: ctx.accent, label: ctx.tokens.faint, font: "JetBrains Mono" };
  return svgDeviceNode(ctx, id, from, fit, plotAsset(block, colours, progress, span.from, span.to, fit.viewport));
}

/**
 * Lays out an AttentionArcs (devices.tsx `AttentionArcs`, P2.8c) in `box`, the height its column leaves it (`flex: 1`): a
 * column of its SVG (560 x 240 units, `flex: 1`, fitted as `preserveAspectRatio` meet) and, a grid below, its optional note in
 * the label style. Its arcs draw on with the shot's sweep (devices.tsx `useSweep`). The asset is generated here
 * (backend/renderIr/emitAttentionArcs.ts); the block enters as one.
 */
export function attentionArcsNodes(ctx: LayoutCtx, id: string, block: AttentionArcsBlock, start: number, index: number, box: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
  const g = ctx.layout.grid;
  const labelSize = Number(ctx.layout.label().fontSize);
  const font = monoId(400);
  const labelLineH = blinkNormalLineHeight(ctx.metrics(font, labelSize));
  // The note is a label-style block under the SVG, as wide as the column: one that does not fit wraps to more lines.
  const noteText = block.note ? block.note.toUpperCase() : "";
  const noteLines = noteText ? wrapCaption(ctx, noteText, box.w, font, labelSize) : [];
  const svgH = box.h - (noteText ? g + labelLineH * noteLines.length : 0);
  const fit = meetFit({ x: box.x, y: box.y, w: box.w, h: svgH }, ATTENTION_ARCS_WIDTH, ATTENTION_ARCS_HEIGHT);
  const from = start + frames(MS.stagger * index, ctx.fps);
  const sweepFrom = start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, duration - frames(MS.enter + MS.move, ctx.fps));
  const sweep = (f: number) => Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan));
  const colours = { rule: ctx.tokens.rule(), ruleStrong: ctx.tokens.rule(2.2), accent: ctx.accent, muted: rgbHex(ctx.tokens.muted) };
  const node = svgDeviceNode(ctx, id, from, fit, attentionArcsAsset(block, colours, sweep, span.from, span.to, fit.viewport));
  if (noteText && node.kind === "group") {
    noteLines.forEach((line, k) => {
      node.children.push({
        kind: "text", id: k === 0 ? `${id}-note` : `${id}-note-${k}`, text: line.text, font, color: rgbHex(ctx.tokens.muted), align: "left", lineHeight: labelLineH / labelSize, letterSpacing: 0.14, tracks: [],
        placement: { [ctx.format]: { x: box.x, y: box.y + svgH + g + k * labelLineH, w: (noteLines.length === 1 ? ctx.width_({ text: noteText, font, size: labelSize, letterSpacing: 0.14 * labelSize }) : line.width) + labelSize, h: labelLineH, fontSize: labelSize } },
      });
    });
  }
  return node;
}

/**
 * Lays out a VectorSpace (devices.tsx `VectorSpace`, native serif slice) in `box`, the height its column leaves it (`flex: 1`):
 * its SVG (520 x 320 units) fits the box as `preserveAspectRatio` meet does and its arrow draws on with the shot's sweep
 * (backend/renderIr/emitVectorSpace.ts); the block enters as one.
 */
export function vectorSpaceNodes(ctx: LayoutCtx, id: string, block: VectorSpaceBlock, start: number, index: number, box: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
  const fit = meetFit(box, VECTOR_SPACE_WIDTH, VECTOR_SPACE_HEIGHT);
  const from = start + frames(MS.stagger * index, ctx.fps);
  const sweepFrom = start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, duration - frames(MS.enter + MS.move, ctx.fps));
  const sweep = (f: number) => Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan));
  const colours = { axes: ctx.tokens.rule(2), point: ctx.tokens.rule(2.8), muted: rgbHex(ctx.tokens.muted), faint: ctx.tokens.faint, accent: ctx.accent, mono: "JetBrains Mono", serif: SERIF };
  return svgDeviceNode(ctx, id, from, fit, vectorSpaceAsset(block, colours, sweep, span.from, span.to, fit.viewport));
}

/**
 * Lays out a ScaleBar (devices.tsx `ScaleBar`, P2.8b) in `box` (the column's width, its capped height): its SVG (520 x 150
 * units) fits the box as `preserveAspectRatio` meet does; its bar grows with the shot's sweep (devices.tsx `useSweep`: linear
 * from the entrance's end to a camera move before the shot's end) times its value. The asset is generated here
 * (backend/renderIr/emitScaleBar.ts); the block enters as one.
 */
export function scaleBarNodes(ctx: LayoutCtx, id: string, block: ScaleBarBlock, start: number, index: number, box: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
  const fit = meetFit(box, SCALE_BAR_WIDTH, SCALE_BAR_HEIGHT);
  const from = start + frames(MS.stagger * index, ctx.fps);
  const sweepFrom = start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, duration - frames(MS.enter + MS.move, ctx.fps));
  const grow = (f: number) => Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan)) * block.value;
  const colours = { rule: ctx.tokens.rule(2), accent: ctx.accent, tick: ctx.tokens.faint, font: "JetBrains Mono" };
  return svgDeviceNode(ctx, id, from, fit, scaleBarAsset(block, colours, grow, span.from, span.to, fit.viewport));
}
