/**
 * File Description: The StatCounter block of the Render IR emitter (primitives.tsx `StatCounter`): how a counter value is formatted, the block's height (a number line, a one-grid gap and its label line) and its nodes, one group per displayed value (number, suffix, label) inside the block's entrance.
 * Inputs and outputs: a card's layout context, the block's target value, label, format and suffix and the box it is laid out in -> the block's height and its entering group of value groups visible over the frames each value is on screen.
 * Used by: backend/renderIr/emit.ts (the block column, the text cards and the counter text of the cards).
 */

import { MS, frames } from "../../src/dl/motion";
import { compactNumber } from "../../src/dl/numberFormat";
import type { Node } from "./schema";
import { monoId, motionTrack, progressAt, type LayoutCtx } from "./emitCard";

/** Formats a counter value as StatCounter does. */
function counterText(value: number, to: number, format: "plain" | "compact"): string {
  if (format === "compact") return compactNumber(value);
  return (to >= 1900 && to <= 2100) || format === "plain" ? String(value) : value.toLocaleString("en-US");
}

/** The height of a StatCounter (a number line, a one-grid gap and its label line), which depends on the format only. */
export function statCounterHeight(ctx: LayoutCtx): number {
  const numSize = ctx.layout.type("headline").fontSize * 0.9;
  const labelSize = 16 * (ctx.format === "long" ? 1.4 : 1) * ctx.layout.k * 0.75;
  return ctx.metrics(monoId(700), numSize).height + ctx.layout.grid + ctx.metrics(monoId(400), labelSize).height;
}

/** Lays out a StatCounter block: one group per displayed value (number, suffix, label) inside the block's entrance. */
export function statCounterNodes(ctx: LayoutCtx, id: string, block: { to: number; label: string; format: "plain" | "compact"; suffix?: string }, start: number, index: number, span: { from: number; to: number }, rect: { x: number; y: number; w: number; h: number }, top: number): Node {
  const numSize = ctx.layout.type("headline").fontSize * 0.9;
  const numFont = monoId(700);
  const numLs = -0.03 * numSize;
  const suffixSize = 0.42 * numSize;
  const labelSize = 16 * (ctx.format === "long" ? 1.4 : 1) * ctx.layout.k * 0.75;
  const labelFont = monoId(400);
  const labelLs = 0.14 * labelSize;
  const numM = ctx.metrics(numFont, numSize);
  const sufM = ctx.metrics(numFont, suffixSize);
  const labM = ctx.metrics(labelFont, labelSize);
  const gap = ctx.layout.grid;
  const label = block.label.toUpperCase();
  const labelW = ctx.width_({ text: label, font: labelFont, size: labelSize, letterSpacing: labelLs });
  const suffix = block.suffix ?? "";
  const suffixW = suffix ? ctx.width_({ text: suffix, font: numFont, size: suffixSize, letterSpacing: numLs }) : 0;
  const suffixTrim = suffix.replace(/^\s+/, "");
  const suffixLead = suffix ? suffixW - ctx.width_({ text: suffixTrim || suffix, font: numFont, size: suffixSize, letterSpacing: numLs }) : 0;
  const from = start + frames(MS.stagger * index, ctx.fps);
  const countFrames = frames(900, ctx.fps);
  const value = (f: number) => Math.round(block.to * progressAt(f, from, countFrames));
  // One group per value shown, visible over the frames that value is on screen.
  const groups: Node[] = [];
  let f = span.from;
  while (f < span.to) {
    const v = value(f);
    let end = f + 1;
    while (end < span.to && value(end) === v) end++;
    const numText = counterText(v, block.to, block.format);
    const numW = ctx.width_({ text: numText, font: numFont, size: numSize, letterSpacing: numLs });
    const lineW = numW + suffixW;
    const blockW = Math.max(lineW, labelW);
    const x = rect.x + rect.w / 2 - blockW / 2;
    const children: Node[] = [
      {
        kind: "text", id: `${id}-v${v}-number`, text: numText, font: numFont, color: ctx.accent, align: "left",
        lineHeight: numM.height / numSize, letterSpacing: -0.03, tracks: [],
        placement: { [ctx.format]: { x, y: top, w: numW + numSize, h: numM.height, fontSize: numSize } },
      },
      {
        kind: "text", id: `${id}-v${v}-label`, text: label, font: labelFont, color: ctx.tokens.muted, align: "left",
        lineHeight: labM.height / labelSize, letterSpacing: 0.14, tracks: [],
        placement: { [ctx.format]: { x, y: top + numM.height + gap, w: labelW + labelSize, h: labM.height, fontSize: labelSize } },
      },
    ];
    if (suffixTrim) {
      children.push({
        kind: "text", id: `${id}-v${v}-suffix`, text: suffixTrim, font: numFont, color: ctx.tokens.muted, align: "left",
        // Baseline-aligned with the number; the suffix inherits the number's letter spacing in pixels.
        lineHeight: sufM.height / suffixSize, letterSpacing: numLs / suffixSize, tracks: [],
        placement: { [ctx.format]: { x: x + numW + suffixLead, y: top + numM.baseline - sufM.baseline, w: suffixW + suffixSize, h: sufM.height, fontSize: suffixSize } },
      });
    }
    groups.push({ kind: "group", id: `${id}-v${v}`, visible: { fromFrame: f, toFrame: end }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [], children });
    f = end;
  }
  const enterFrames = frames(MS.enter, ctx.fps);
  const rise = ctx.layout.px(12);
  const enter = (fr: number) => progressAt(fr, from, enterFrames);
  return {
    kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [motionTrack("opacity", enter, from, from + enterFrames), motionTrack("y", (fr) => (1 - enter(fr)) * rise, from, from + enterFrames)],
    children: groups,
  };
}
