/**
 * File Description: Small value helpers shared by the Render IR emitters: CSS colours normalized to the IR's `#RRGGBB` or `#RRGGBBAA`, per-frame values compressed into the fewest linear keyframes that reproduce them at every frame, a node's motion track over a frame range, and a box with its edges rounded to whole pixels as Blink paints it.
 * Inputs and outputs: colours and per-frame value functions -> IR colour strings and keyframe lists.
 * Used by: backend/renderIr/emit.ts, backend/renderIr/emitAudio.ts, backend/renderIr/emitCard.ts, backend/renderIr/emitPanelLayout.ts, backend/renderIr/emitTextReveal.ts, backend/renderIr/emitTokenStrip.ts, backend/renderIr/emitLayerStack.ts, backend/renderIr/emitSvgDevices.ts, backend/renderIr/emitCards.ts, backend/renderIr/emitDistribution.ts, backend/renderIr/emitMatrixGrid.ts, backend/renderIr/emitTextCards.ts, backend/renderIr/emitStageArt.ts, backend/renderIr/emitCaptions.ts, backend/renderIr/emitNodeGraph.ts.
 */

import type { Keyframe } from "./schema";

/** `#RRGGBB` plus an alpha in [0, 1] as `#RRGGBBAA`. */
export function hexAlpha(hex: string, alpha: number): string {
  const base = rgbHex(hex);
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
  return a === 255 ? base : `${base}${a.toString(16).padStart(2, "0").toUpperCase()}`;
}

/** Normalizes a `#RRGGBB` or `rgba(r, g, b, a)` CSS colour to `#RRGGBB` or `#RRGGBBAA`. */
export function cssColor(css: string): string {
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(css.trim());
  if (rgba) {
    const hex = `#${[rgba[1], rgba[2], rgba[3]].map((c) => Number(c).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
    return rgba[4] === undefined ? hex : hexAlpha(hex, Number(rgba[4]));
  }
  return rgbHex(css);
}

/** Validates and upper-cases a `#RRGGBB` colour. */
export function rgbHex(hex: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) throw new Error(`expected a #RRGGBB colour, got ${hex}`);
  return hex.toUpperCase();
}

/**
 * Compresses per-frame values into the fewest linear keyframes that reproduce them exactly at every
 * integer frame in `[from, to]` (holding outside it): a frame is kept only where the slope changes.
 */
export function linearKeyframes(values: (f: number) => number, from: number, to: number): Keyframe[] {
  const keys: Keyframe[] = [];
  for (let f = from; f <= to; f++) {
    if (f === from || f === to) {
      keys.push({ frame: f, value: values(f) });
      continue;
    }
    const before = values(f) - values(f - 1);
    const after = values(f + 1) - values(f);
    if (Math.abs(before - after) > 1e-9) keys.push({ frame: f, value: values(f) });
  }
  return withEases(keys, "linear");
}

/** Gives every keyframe but the last the same ease. */
function withEases(keys: Keyframe[], ease: Keyframe["ease"]): Keyframe[] {
  return keys.map((k, i) => (i < keys.length - 1 ? { frame: k.frame, value: k.value, ease } : { frame: k.frame, value: k.value }));
}

/** A box in render pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A box's edges as Blink paints its background and border: each edge rounded to a whole pixel. */
export function snapBox(x: number, y: number, w: number, h: number): Box {
  const sx = Math.round(x);
  const sy = Math.round(y);
  return { x: sx, y: sy, w: Math.round(x + w) - sx, h: Math.round(y + h) - sy };
}

/** Dense linear keyframes of an entrance-shaped value over the frames where it moves. */
export function motionTrack(property: "opacity" | "y" | "x" | "scaleX", value: (f: number) => number, from: number, to: number) {
  return { property, keyframes: linearKeyframes(value, Math.max(0, Math.floor(from)), Math.max(0, Math.ceil(to))) };
}
