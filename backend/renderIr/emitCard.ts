/**
 * File Description: What every text card of the Render IR emitter shares: the layout context (the format, the layout tokens, the text measurer and the generated assets), the font asset ids and their weights, whether a film sets text in the italic serif, the shared entrance progress and its dense keyframes, Blink's pixel snapping of text and box edges, Blink's normal line height, and the wrapping of an uppercase mono label.
 * Inputs and outputs: a card's layout context, numbers and strings -> font ids, snapped coordinates, entrance keyframes and the wrapped lines of a label (a label that cannot be wrapped is refused as unsupported).
 * Used by: backend/renderIr/emit.ts (build and every text card), backend/renderIr/emitPanelLayout.ts, backend/renderIr/emitBody.ts, backend/renderIr/emitTextReveal.ts, backend/renderIr/emitStatCounter.ts, backend/renderIr/emitTokenStrip.ts, backend/renderIr/emitLayerStack.ts and backend/renderIr/emitMath.ts (the layout context, the font ids and the entrance keyframes).
 */

import type { Film } from "../../src/dl/schema";
import { parseSvgDocument, svgTypefaces } from "../../src/dl/scene/svgDocument";
import { EXPO } from "../../src/dl/motion";
import { SERIF, tokensFor, type DLLayout } from "../../src/dl/tokens";
import type { Asset } from "./schema";
import { linearKeyframes } from "./irValues";
import { wrapLabel, type LabelLine } from "./labelWrap";
import type { FootageProber } from "./emitFootage";
import { chromeMonoAdvanceSize } from "./emitCards";
import { NativeUnsupportedError, type EmitInput, type LineMetrics, type MeasureRun, type NativeFormat, type PackageFile } from "./emitTypes";

/** Everything the overlay layout needs about the frame. */
export interface LayoutCtx {
  film: Film;
  format: NativeFormat;
  width: number;
  height: number;
  layout: DLLayout;
  tokens: ReturnType<typeof tokensFor>;
  accent: string;
  fps: number;
  width_: (run: MeasureRun) => number;
  metrics: (font: string, size: number) => LineMetrics;
  /** Assets and package files a card generates (a device drawn as its own SVG); collected into the document. */
  extras: { assets: Asset[]; files: PackageFile[] };
  /** Reads a footage clip by its repo-relative path (P2.7). */
  probeFootage?: FootageProber;
  /** Resolves a repo-relative path to the file to stage. */
  resolvePath: (repoRelative: string) => string;
}

/** The font asset id of a family at a weight. */
export const sansId = (weight: number) => `geist-${weight}`;
export const monoId = (weight: number) => `mono-${weight}`;
export const SANS_WEIGHTS = [400, 500, 600, 700];
export const MONO_WEIGHTS = [400, 500, 700];

/** JetBrains Mono's advance for every Latin glyph, in em (600 of 1000 units): a mono run's width needs no measuring. */
export const MONO_ADVANCE_EM = 0.6;

/** Block kinds whose text is set in the italic serif. */
const SERIF_BLOCKS = new Set(["Math", "Distribution", "MatrixGrid", "VectorSpace"]);
/** Whether a card or the scene art of the film sets text in the italic serif, so its font asset is declared (and measured). */
export function usesSerif({ film, svgSources }: Pick<EmitInput, "film" | "svgSources">): boolean {
  return film.shots.some((shot) => shot.blocks.some((block) => SERIF_BLOCKS.has(block.c))) ||
    Object.values(svgSources).some((source) => /font-family/i.test(source) && [...svgTypefaces(parseSvgDocument(source))].some((name) => name.toLowerCase() === SERIF.toLowerCase()));
}

/** Ease-out-expo progress through `[from, from + duration]` at a frame (motionHooks.ts `useProgress`). */
export function progressAt(f: number, from: number, duration: number): number {
  return EXPO(Math.max(0, Math.min(1, (f - from) / duration)));
}

/** Dense linear keyframes of an entrance-shaped value over the frames where it moves. */
export function motionTrack(property: "opacity" | "y" | "x" | "scaleX", value: (f: number) => number, from: number, to: number) {
  return { property, keyframes: linearKeyframes(value, Math.max(0, Math.floor(from)), Math.max(0, Math.ceil(to))) };
}

/** Rounds a layout coordinate to a whole pixel as Blink's `ToRoundedVector2d` does (half away from zero). */
export function blinkPixelSnap(v: number): number {
  return Math.sign(v) * Math.round(Math.abs(v));
}

/**
 * The lines an uppercase mono label (a TokenStrip caption, an AttentionArcs or Distribution note) wraps to in a column `available`
 * wide: its widths are Chrome's (the mono advance Chrome uses at this size) with the 0.14 em letter spacing after every glyph.
 * A text that does not fit one line and has a character whose breaks are not known is refused when emitted.
 */
export function wrapCaption(ctx: LayoutCtx, text: string, available: number, font: string, size: number): LabelLine[] {
  const measure = (t: string) => ctx.width_({ text: t, font, size: chromeMonoAdvanceSize(size), letterSpacing: 0.14 * size });
  const lines = wrapLabel(text, available, (n) => measure(text.slice(0, n)), measure);
  if (!lines) throw new NativeUnsupportedError([`the label ${JSON.stringify(text)} is wider than its ${Math.round(available)} px column and has a character whose line breaks are not measured (only printable ASCII is)`]);
  return lines;
}

/** Blink's `line-height: normal` for a face: the rounded ascent plus the rounded descent (the vendored fonts have no line gap). */
export function blinkNormalLineHeight(m: LineMetrics): number {
  return Math.round(m.ascent) + Math.round(m.descent);
}

/** A box's edges as Blink paints its background and border: each edge rounded to a whole pixel. */
export function snapBox(x: number, y: number, w: number, h: number): { x: number; y: number; w: number; h: number } {
  const sx = Math.round(x);
  const sy = Math.round(y);
  return { x: sx, y: sy, w: Math.round(x + w) - sx, h: Math.round(y + h) - sy };
}
