/**
 * File Description: Lowers the VectorSpace device (src/dl/devices.tsx `VectorSpace`, native serif slice) to one generated SVG asset in the device's own 520 x 320 units and the element tracks that animate it, for an svg node in the Render IR `/8` overlay. The asset carries the L-shaped axes, the points with their italic-serif labels, the one labelled arrow (a line drawn on by its dash offset, its head dot and its serif label shown once the draw passes 85%) and the mono axis labels. Chrome draws the arrow with `pathLength={1}`: the asset dashes it by its real length and offsets it by that length times `1 - EXPO(p)`, the same visible fraction. Pure: no I/O.
 * Inputs and outputs: a VectorSpace block, the theme colours, the device's sweep and the svg element's box in device units -> the SVG text (clipped to that box, as Chrome clips an svg element), its element ids and the element tracks.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport refusals), backend/renderIr/emitSvgDevices.ts (the device of a text card or an inset panel).
 */

import { escapeXmlAttr, escapeXmlText } from "../../src/dl/scene/svgDocument";
import { EXPO } from "../../src/dl/motion";
import { linearKeyframes } from "./irValues";
import { unsupportedTextMessage } from "./fontCoverage";
import type { Keyframe } from "./schema";

/** The device's own units (the component's SVG viewBox) and the padding devices.tsx sets. */
export const VECTOR_SPACE_WIDTH = 520;
export const VECTOR_SPACE_HEIGHT = 320;
const PAD = { l: 34, r: 34, t: 26, b: 40 };

/** A VectorSpace block as the film schema holds it. */
export interface VectorSpaceBlock {
  points: Array<{ x: number; y: number; label?: string }>;
  arrow?: { from: number; to: number; label: string };
  xLabel?: string;
  yLabel?: string;
}

/** The colours a vector space draws in, as CSS colours, and the two font families. */
export interface VectorSpaceColours {
  axes: string;
  point: string;
  muted: string;
  faint: string;
  accent: string;
  mono: string;
  serif: string;
}

/** One element track of the asset. */
export interface VectorSpaceElementTrack {
  target: string;
  property: "dashOffset" | "opacity";
  keyframes: Keyframe[];
}

/** Whether every text the device draws is covered by the shipped fonts. */
export function vectorSpaceProblem(block: VectorSpaceBlock): string | undefined {
  const entries: Array<[string, string | undefined, "mono" | "serif"]> = [
    ["VectorSpace xLabel", block.xLabel, "mono"],
    ["VectorSpace yLabel", block.yLabel, "mono"],
    ["VectorSpace arrow label", block.arrow?.label, "serif"],
    ...block.points.map((p): [string, string | undefined, "serif"] => ["VectorSpace point label", p.label, "serif"]),
  ];
  for (const [what, text, font] of entries) {
    if (text === undefined) continue;
    const msg = unsupportedTextMessage(what, text, font);
    if (msg) return msg;
  }
  return undefined;
}

/** A number as it prints in an SVG attribute without float noise. */
function n(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

/**
 * The vector space's SVG asset and its tracks over `[from, to]`: `sweep(f)` is the component's `useSweep` at frame f, and the
 * arrow draws on as `p = EXPO(clamp(sweep / 0.6))`.
 */
export function vectorSpaceAsset(block: VectorSpaceBlock, colours: VectorSpaceColours, sweep: (f: number) => number, from: number, to: number, viewport: { x: number; y: number; w: number; h: number }): { svg: string; elementIds: string[]; tracks: VectorSpaceElementTrack[] } {
  const W = VECTOR_SPACE_WIDTH;
  const H = VECTOR_SPACE_HEIGHT;
  const px = (x: number) => PAD.l + x * (W - PAD.l - PAD.r);
  const py = (y: number) => H - PAD.b - y * (H - PAD.t - PAD.b);
  const mono = escapeXmlAttr(colours.mono);
  const serif = escapeXmlAttr(colours.serif);
  const elementIds = ["vs-axes"];
  const parts: string[] = [`<path id="vs-axes" d="M${PAD.l} ${PAD.t} V${H - PAD.b} H${W - PAD.r}" fill="none" stroke="${colours.axes}" stroke-width="1"/>`];
  block.points.forEach((pt, i) => {
    parts.push(`<circle id="vs-point-${i}" cx="${n(px(pt.x))}" cy="${n(py(pt.y))}" r="3" fill="${colours.point}"/>`);
    elementIds.push(`vs-point-${i}`);
    if (pt.label) {
      parts.push(`<text id="vs-point-label-${i}" x="${n(px(pt.x) + 8)}" y="${n(py(pt.y) - 7)}" font-family="${serif}" font-size="14" fill="${colours.muted}">${escapeXmlText(pt.label)}</text>`);
      elementIds.push(`vs-point-label-${i}`);
    }
  });
  const tracks: VectorSpaceElementTrack[] = [];
  const a = block.arrow ? block.points[block.arrow.from] : undefined;
  const b = block.arrow ? block.points[block.arrow.to] : undefined;
  if (block.arrow && a && b) {
    const p = (f: number) => EXPO(Math.max(0, Math.min(1, sweep(f) / 0.6)));
    const length = Math.hypot(px(b.x) - px(a.x), py(b.y) - py(a.y));
    // A zero-length arrow has no dash to draw; the head and label still show.
    const dash = Math.max(length, 1e-6);
    parts.push(
      `<path id="vs-arrow" d="M${n(px(a.x))} ${n(py(a.y))} L${n(px(b.x))} ${n(py(b.y))}" fill="none" stroke="${colours.accent}" stroke-width="2" stroke-dasharray="${n(dash)} ${n(2 * dash)}" stroke-dashoffset="${n(dash)}"/>`,
      `<circle id="vs-head" cx="${n(px(b.x))}" cy="${n(py(b.y))}" r="4.5" fill="${colours.accent}"/>`,
      `<text id="vs-arrow-label" x="${n(px(b.x) + 9)}" y="${n(py(b.y) - 9)}" font-family="${serif}" font-size="16" fill="${colours.accent}">${escapeXmlText(block.arrow.label)}</text>`,
    );
    elementIds.push("vs-arrow", "vs-head", "vs-arrow-label");
    tracks.push(
      { target: "vs-arrow", property: "dashOffset", keyframes: linearKeyframes((f) => dash * (1 - p(f)), from, to) },
      { target: "vs-head", property: "opacity", keyframes: linearKeyframes((f) => (p(f) > 0.85 ? 1 : 0), from, to) },
      { target: "vs-arrow-label", property: "opacity", keyframes: linearKeyframes((f) => (p(f) > 0.85 ? 1 : 0), from, to) },
    );
  }
  if (block.xLabel) {
    parts.push(`<text id="vs-x-label" x="${PAD.l}" y="${H - 12}" font-family="${mono}" font-size="11" fill="${colours.faint}">${escapeXmlText(block.xLabel)}</text>`);
    elementIds.push("vs-x-label");
  }
  if (block.yLabel) {
    parts.push(`<text id="vs-y-label" x="${PAD.l - 6}" y="${PAD.t + 2}" font-family="${mono}" font-size="11" fill="${colours.faint}" text-anchor="end">${escapeXmlText(block.yLabel)}</text>`);
    elementIds.push("vs-y-label");
  }
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<defs><clipPath id="vs-viewport"><rect x="${n(viewport.x)}" y="${n(viewport.y)}" width="${n(viewport.w)}" height="${n(viewport.h)}"/></clipPath></defs>`,
    `<g id="vs-clip" clip-path="url(#vs-viewport)">`,
    ...parts,
    "</g>",
    "</svg>",
  ];
  return { svg: `${svg.join("\n")}\n`, elementIds, tracks };
}
