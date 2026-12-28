/**
 * File Description: What every text card of the Render IR emitter shares: the layout context (the format, the layout tokens, the text measurer and the generated assets), the font asset ids and their weights, whether a film sets text in the italic serif, the shared entrance progress and its dense keyframes, Blink's pixel snapping of text and box edges, and the wrapping of an uppercase mono label.
 * Inputs and outputs: a card's layout context, numbers and strings -> font ids, snapped coordinates, entrance keyframes and the wrapped lines of a label (a label that cannot be wrapped is refused as unsupported).
 * Used by: backend/renderIr/emit.ts (build and every text card), backend/renderIr/emitPanelLayout.ts, backend/renderIr/emitBody.ts, backend/renderIr/emitTextReveal.ts, backend/renderIr/emitStatCounter.ts, backend/renderIr/emitTokenStrip.ts, backend/renderIr/emitLayerStack.ts, backend/renderIr/emitSvgDevices.ts, backend/renderIr/emitTextCards.ts backend/renderIr/emitCaptions.ts, backend/renderIr/emitMatrixGrid.ts (the sweep) and backend/renderIr/emitMath.ts (the layout context, the font ids and the entrance keyframes).
 */

import type { Film } from "../../src/dl/schema";
import { parseSvgDocument, svgTypefaces } from "../../src/dl/scene/svgDocument";
import { EXPO, MS, frames } from "../../src/dl/motion";
import { SERIF, tokensFor, type DLLayout } from "../../src/dl/tokens";
import type { Asset, Node } from "./schema";
import { rgbHex } from "./irValues";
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

/** The shot sweep of a device (devices.tsx `useSweep`): linear 0 to 1 from the entrance's end to a camera move before the shot's end. */
export function sweepAt(ctx: Pick<LayoutCtx, "fps">, start: number, duration: number): (f: number) => number {
  const sweepFrom = start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, duration - frames(MS.enter + MS.move, ctx.fps));
  return (f) => Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan));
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

/**
 * The text nodes of a muted uppercase mono label (0.14 em spacing), one per wrapped line from `wrapCaption`: the first keeps `idBase`,
 * the others take `-k`; line `k` sits `k` line heights below `y`. A label that fits one line is as wide as its text run measures at
 * the plain size (the wrapped width is measured at Chrome's advance size), so that one is re-measured.
 */
export function labelLineNodes(ctx: LayoutCtx, idBase: string, text: string, lines: LabelLine[], font: string, size: number, lineH: number, x: number, y: number): Node[] {
  return lines.map((line, k) => ({
    kind: "text" as const, id: k === 0 ? idBase : `${idBase}-${k}`, text: line.text, font, color: rgbHex(ctx.tokens.muted), align: "left" as const, lineHeight: lineH / size, letterSpacing: 0.14, tracks: [],
    placement: { [ctx.format]: { x, y: y + k * lineH, w: (lines.length === 1 ? ctx.width_({ text, font, size, letterSpacing: 0.14 * size }) : line.width) + size, h: lineH, fontSize: size } },
  }));
}
