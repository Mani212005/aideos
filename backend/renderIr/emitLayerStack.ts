/**
 * File Description: The LayerStack block of the Render IR emitter (devices.tsx `LayerStack`, P2.5c): the refusals for a stack too wide or too tall for its panel, and the layout of its bars with their label column, the sweep that lights one bar at a time and its nodes.
 * Inputs and outputs: a card's layout context, the block's layers, labels and count and the box it is laid out in (or the layout, format and stage for the width and height checks) -> the stack's entering group of nodes; or the reason the stack is not drawn natively.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport refusals), backend/renderIr/emitTextCards.ts (the text cards).
 */

import type { Shot } from "../../src/dl/schema";
import type { DLLayout } from "../../src/dl/tokens";
import { MS, frames } from "../../src/dl/motion";
import type { Node } from "./schema";
import { cssColor, hexAlpha, rgbHex } from "./irValues";
import { MONO_ADVANCE_EM, monoId, motionTrack, progressAt, snapBox, wrapCaption, type LayoutCtx } from "./emitCard";
import { chromeMonoAdvanceSize } from "./emitCards";
import { panelColumnBox } from "./emitPanelLayout";
import { blinkNormalLineHeight } from "./emitSerifFlow";
import { NativeUnsupportedError, type NativeFormat } from "./emitTypes";

/**
 * Why a LayerStack cannot be laid out natively in its panel, or undefined: the stack plus the 2.5-grid gap and its label column
 * must fit the column (else Remotion shrinks the stack), and a named bar's label and dimension must fit one line in the bar
 * (else the text overflows or wraps). Neither is measured, so both are refused. Uses the mono advance, so it runs before any measuring.
 */
export function layerStackTooWide(block: { count?: number; bottomLabel?: string; topLabel?: string; layers?: Array<string | { label: string; dim?: string }> }, layout: DLLayout, format: NativeFormat, stage: Shot["stage"], captions: boolean): string | undefined {
  const available = panelColumnBox(layout, format, stage, captions).w;
  const named = block.layers ?? [];
  const rows = named.length > 0 ? named.length : block.count ?? 32;
  const stackW = Math.min(layout.px(named.length > 0 ? 640 : 460), (named.length > 0 ? 0.8 : 0.6) * available);
  const labelSize = Number(layout.label().fontSize);
  const labelEm = MONO_ADVANCE_EM + 0.14;
  const labelColW = Math.max((block.topLabel ?? "").length, (block.bottomLabel ?? "").length, `${rows} / ${rows}`.length) * labelEm * labelSize;
  const needed = stackW + layout.grid * 2.5 + labelColW;
  if (needed > available) return `a LayerStack ${Math.round(needed)} px wide (stack, gap and label column) does not fit its ${Math.round(available)} px column, so Remotion shrinks it, which is not measured against Remotion yet`;
  const barSize = layout.type("body").fontSize * 0.85;
  const barContentW = stackW - 2 - 3 * layout.grid;
  for (const layer of named) {
    const label = typeof layer === "string" ? layer : layer.label;
    const dim = typeof layer === "string" ? undefined : layer.dim;
    const textW = (label.length + (dim ? dim.length : 0)) * MONO_ADVANCE_EM * barSize + (dim ? layout.grid : 0);
    if (textW > barContentW) return `a LayerStack bar ${JSON.stringify(label)} has text ${Math.round(textW)} px wide in a ${Math.round(barContentW)} px bar, which overflows or wraps and is not measured against Remotion yet`;
  }
  return undefined;
}

/**
 * Why a named LayerStack cannot be laid out natively by its height, or undefined: its bars' minimum heights (28 px with a 6 px
 * gap) must fit the panel's content height (else the panel clips the overflow). This is the bound for a stack that has the
 * panel to itself; any stack (named or anonymous, whose bars are 3 px with 3 px gaps) is also checked against its own share
 * when the column is laid out.
 */
export function layerStackTooTall(block: { layers?: Array<string | { label: string; dim?: string }> }, layout: DLLayout, format: NativeFormat, stage: Shot["stage"], captions: boolean): string | undefined {
  const rows = (block.layers ?? []).length;
  if (rows === 0) return undefined;
  const available = panelColumnBox(layout, format, stage, captions).h;
  const needed = rows * layout.px(28) + (rows - 1) * layout.px(6);
  return needed > available ? `a LayerStack of ${rows} named bars needs ${Math.round(needed)} px of height but its panel leaves ${Math.round(available)} px, so Remotion clips the overflow, which is not measured against Remotion yet` : undefined;
}

/**
 * Lays out a LayerStack (devices.tsx `LayerStack`, P2.5c) in `box`, the height its column leaves it (`flex: 1`): a stack of
 * equal bars (`flex: 1`, a 6 px gap and a 28 px minimum for named layers, 3 px and 3 px otherwise) as wide as 640 px (named) or
 * 460 px, at most 80% or 60% of the box, beside a label column (the top label, the lit step as "k / n" in the accent, the bottom
 * label) spread top to bottom, the two centred together with a 2.5-grid gap. A linear sweep over the shot (devices.tsx
 * `useSweep`) lights one bar at a time (from the bottom for named layers, from the top otherwise), marked by a small accent tab
 * to its left. Named bars carry their label and dimension in mono. Each bar is drawn unlit outside its lit step, lit within it.
 */
export function layerStackNodes(ctx: LayoutCtx, id: string, block: { count?: number; bottomLabel?: string; topLabel?: string; prompt?: string; layers?: Array<string | { label: string; dim?: string }> }, start: number, index: number, outer: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
  const px = ctx.layout.px;
  const g = ctx.layout.grid;
  // An optional prompt is a label-style block above the stack (the root column's first item, a grid above the stack row); one too wide for the column wraps.
  const promptSize = Number(ctx.layout.label().fontSize);
  const promptLineH = blinkNormalLineHeight(ctx.metrics(monoId(400), promptSize));
  const promptText = block.prompt ? block.prompt.toUpperCase() : "";
  const promptLines = promptText ? wrapCaption(ctx, promptText, outer.w, monoId(400), promptSize) : [];
  const promptH = promptLines.length * promptLineH;
  const box = promptText ? { x: outer.x, y: outer.y + promptH + g, w: outer.w, h: outer.h - promptH - g } : outer;
  // Bars have a minimum height (28 px named, 3 px anonymous) and a gap (6 px named, 3 px anonymous): a stack whose share of the column is smaller overflows it, which Chrome draws and this does not.
  const named = (block.layers ?? []).map((e) => (typeof e === "string" ? { label: e, dim: undefined as string | undefined } : { label: e.label, dim: e.dim }));
  const rows = named.length > 0 ? named.length : block.count ?? 32;
  const gapPx = px(named.length > 0 ? 6 : 3);
  const minH = px(named.length > 0 ? 28 : 3);
  const needed = rows * minH + Math.max(0, rows - 1) * gapPx;
  if (needed > box.h) throw new NativeUnsupportedError([`a LayerStack of ${rows} ${named.length > 0 ? "named" : "anonymous"} bars needs ${Math.round(needed)} px of height but its share of the column is ${Math.round(box.h)} px, so its bars overflow it (not drawn natively)`]);
  const shown = [...named].reverse();
  // The label column: label-style mono, as wide as its widest line; empty labels take no height.
  const labelSize = Number(ctx.layout.label().fontSize);
  const font = monoId(400);
  const labelLineH = blinkNormalLineHeight(ctx.metrics(font, labelSize));
  // Chrome's label advance (letter spacing stays 0.14 em of the real size): the column's width sets where the stack snaps.
  const labelW = (text: string) => (text ? ctx.width_({ text, font, size: chromeMonoAdvanceSize(labelSize), letterSpacing: 0.14 * labelSize }) : 0);
  const top = (block.topLabel ?? "").toUpperCase();
  const bottom = (block.bottomLabel ?? "").toUpperCase();
  const counterText = (k: number) => `${k} / ${rows}`;
  const stackW = Math.min(px(named.length > 0 ? 640 : 460), (named.length > 0 ? 0.8 : 0.6) * box.w);
  const rowGap = g * 2.5;
  const rowH = Math.max(minH, (box.h - gapPx * (rows - 1)) / rows);
  const stackH = box.h;
  const barY = (i: number) => box.y + i * (rowH + gapPx);
  // The sweep: the lit step, its displayed bar, and the frames each step holds.
  const sweepFrom = start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, duration - frames(MS.enter + MS.move, ctx.fps));
  const stepAt = (f: number) => Math.min(rows - 1, Math.floor(Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan)) * rows));
  const litBar = (step: number) => (named.length > 0 ? rows - 1 - step : step);
  const steps: Array<{ step: number; from: number; to: number }> = [];
  for (let f = span.from; f < span.to; f++) {
    const step = stepAt(f);
    const last = steps[steps.length - 1];
    if (last && last.step === step) last.to = f + 1;
    else steps.push({ step, from: f, to: f + 1 });
  }
  // The label column is as wide as its widest line at each step (`flex: none`), so a counter that gains a digit at 10 widens
  // it and moves the centred stack (P2.5d): the stack is drawn once per column width, each over the frames that width holds.
  const colW = (step: number) => Math.max(labelW(top), labelW(bottom), labelW(counterText(step + 1)));
  const variants: Array<{ colW: number; from: number; to: number; steps: typeof steps }> = [];
  for (const st of steps) {
    const w = colW(st.step);
    const last = variants[variants.length - 1];
    if (last && last.colW === w) {
      last.to = st.to;
      last.steps.push(st);
    } else variants.push({ colW: w, from: st.from, to: st.to, steps: [st] });
  }
  const barSize = ctx.layout.type("body").fontSize * 0.85;
  const barM = ctx.metrics(font, barSize);
  const barLineH = blinkNormalLineHeight(barM);
  const accent = ctx.accent;
  const radius = px(2);
  const group = (key: string, from: number, to: number, children: Node[]): Node => ({ kind: "group", id: key, visible: { fromFrame: from, toFrame: to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [], children });
  // The label column: items spread with space-between over the stack's height.
  const items = [
    { key: "top", text: top, color: rgbHex(ctx.tokens.muted) },
    { key: "counter", text: "", color: accent },
    { key: "bottom", text: bottom, color: rgbHex(ctx.tokens.muted) },
  ];
  const heights = items.map((it) => (it.key === "counter" || it.text ? labelLineH : 0));
  const free = stackH - heights.reduce((a, b) => a + b, 0);
  const itemTop = (k: number) => box.y + heights.slice(0, k).reduce((a, b) => a + b, 0) + (free / 2) * k;
  const children: Node[] = promptLines.map((line, k) => ({
    kind: "text" as const, id: k === 0 ? `${id}-prompt` : `${id}-prompt-${k}`, text: line.text, font: monoId(400), color: rgbHex(ctx.tokens.muted), align: "left" as const, lineHeight: promptLineH / promptSize, letterSpacing: 0.14, tracks: [],
    placement: { [ctx.format]: { x: outer.x, y: outer.y + k * promptLineH, w: (promptLines.length === 1 ? ctx.width_({ text: promptText, font: monoId(400), size: promptSize, letterSpacing: 0.14 * promptSize }) : line.width) + promptSize, h: promptLineH, fontSize: promptSize } },
  }));
  variants.forEach((v, n) => {
    // One stack drawn at the left its label column width gives, over that width's frames (the id is unchanged with one width).
    const pid = variants.length === 1 ? id : `${id}-v${n}`;
    const left = box.x + (box.w - (stackW + rowGap + v.colW)) / 2;
    const labelX = left + stackW + rowGap;
    // One bar in one state: its fill, its 1 px border and, for a named layer, its label and dimension.
    const bar = (key: string, i: number, lit: boolean): Node[] => {
      const b = snapBox(left, barY(i), stackW, rowH);
      const nodes: Node[] = [
        { kind: "rect", id: `${key}-fill`, fill: lit ? hexAlpha(accent, 0.3) : cssColor(ctx.tokens.inkAt(0.03)), radius, tracks: [], placement: { [ctx.format]: b } },
        { kind: "rect", id: `${key}-border`, radius: radius - 0.5, tracks: [], stroke: { color: lit ? accent : cssColor(ctx.tokens.rule()), width: 1 }, placement: { [ctx.format]: { x: b.x + 0.5, y: b.y + 0.5, w: b.w - 1, h: b.h - 1 } } },
      ];
      const part = shown[i];
      if (part) {
        const textY = barY(i) + 1 + (rowH - 2 - barLineH) / 2;
        const labelWidth = ctx.width_({ text: part.label, font, size: barSize, letterSpacing: 0 });
        nodes.push({
          kind: "text", id: `${key}-label`, text: part.label, font, color: rgbHex(lit ? ctx.tokens.ink : ctx.tokens.muted), align: "left", lineHeight: barLineH / barSize, letterSpacing: 0, tracks: [],
          placement: { [ctx.format]: { x: left + 1 + 1.5 * g, y: textY, w: labelWidth + barSize, h: barLineH, fontSize: barSize } },
        });
        if (part.dim) {
          const dimW = ctx.width_({ text: part.dim, font, size: barSize, letterSpacing: 0 });
          nodes.push({
            kind: "text", id: `${key}-dim`, text: part.dim, font, color: lit ? accent : rgbHex(ctx.tokens.muted), align: "left", lineHeight: barLineH / barSize, letterSpacing: 0, tracks: [],
            placement: { [ctx.format]: { x: left + stackW - 1 - 1.5 * g - dimW, y: textY, w: dimW + barSize, h: barLineH, fontSize: barSize } },
          });
        }
      }
      return nodes;
    };
    for (let i = 0; i < rows; i++) {
      // Each bar is lit over the steps that light it (one run of frames) and unlit before and after, within this width's frames.
      const litSteps = v.steps.filter((st) => litBar(st.step) === i);
      const litFrom = litSteps.length ? litSteps[0].from : v.to;
      const litTo = litSteps.length ? litSteps[litSteps.length - 1].to : v.to;
      if (litFrom > v.from) children.push(group(`${pid}-r${i}-a`, v.from, litFrom, bar(`${pid}-r${i}-a`, i, false)));
      if (litTo > litFrom) children.push(group(`${pid}-r${i}-lit`, litFrom, litTo, bar(`${pid}-r${i}-lit`, i, true)));
      if (litTo < v.to) children.push(group(`${pid}-r${i}-b`, litTo, v.to, bar(`${pid}-r${i}-b`, i, false)));
    }
    const labelText = (key: string, text: string, color: string, y: number): Node => ({
      kind: "text", id: key, text, font, color, align: "left", lineHeight: labelLineH / labelSize, letterSpacing: 0.14, tracks: [],
      placement: { [ctx.format]: { x: labelX, y, w: labelW(text) + labelSize, h: labelLineH, fontSize: labelSize } },
    });
    const fixed: Node[] = [];
    if (top) fixed.push(labelText(`${pid}-top`, top, items[0].color, itemTop(0)));
    if (bottom) fixed.push(labelText(`${pid}-bottom`, bottom, items[2].color, itemTop(2)));
    if (variants.length === 1) children.push(...fixed);
    else if (fixed.length) children.push(group(`${pid}-labels`, v.from, v.to, fixed));
    for (const st of v.steps) {
      const lit = litBar(st.step);
      children.push(group(`${id}-s${st.from}`, st.from, st.to, [
        labelText(`${id}-s${st.from}-counter`, counterText(st.step + 1), accent, itemTop(1)),
        { kind: "rect", id: `${id}-s${st.from}-tab`, fill: accent, radius: px(1), tracks: [], placement: { [ctx.format]: { x: left - px(14), y: box.y + (lit / rows) * stackH, w: px(5), h: px(10) } } },
      ]));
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
