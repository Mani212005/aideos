/**
 * File Description: The shared types of the Render IR emitter: the delivered formats and their pixel sizes, the vendored native font files, the text measurer's request and answer, the emitter's input and result, the package files a document references, and the error that refuses a film the native renderer does not draw yet.
 * Inputs and outputs: none (types and constants) -> the shapes every emitter file shares.
 * Used by: backend/renderIr/emit.ts, backend/renderIr/emitCard.ts, backend/renderIr/emitPanelLayout.ts, backend/renderIr/emitTextReveal.ts, backend/renderIr/emitTokenStrip.ts, backend/renderIr/emitLayerStack.ts, backend/renderIr/emitSerifFlow.ts, backend/renderIr/emitSupport.ts, backend/renderIr/emitStageArt.ts, backend/renderIr/emitCaptions.ts, backend/renderIr/emitNodeGraph.ts.
 */

import type { Film } from "../../src/dl/schema";
import type { RenderIr } from "./schema";
import type { FootageProber } from "./emitFootage";
import type { ImageProber } from "./emitOverlayClips";

export type NativeFormat = "long" | "reel";

/** Pixel size of each delivered format. */
export const FORMAT_SIZE: Record<NativeFormat, { width: number; height: number }> = {
  long: { width: 1920, height: 1080 },
  reel: { width: 1080, height: 1920 },
};

/** The vendored variable fonts (repo-relative); see native/fonts/README.md. */
export const NATIVE_FONT_FILES = {
  sans: "native/fonts/Geist-latin.ttf",
  mono: "native/fonts/JetBrainsMono-latin.ttf",
  serif: "native/fonts/SourceSerif4-Italic-latin.ttf",
  devanagari: "native/fonts/NotoSansDevanagari-devanagari.ttf",
} as const;

/** One font file for the measurer: an id, a file, a family and the weight its variable axis is set to. */
export interface MeasureFont {
  id: string;
  path: string;
  family: string;
  weight: number;
}

/** One run measured on a single line; letter spacing in pixels. */
export interface MeasureRun {
  text: string;
  font: string;
  size: number;
  letterSpacing: number;
}

/** A face's `line-height: normal` metrics at one size, in pixels. */
export interface LineMetrics {
  baseline: number;
  height: number;
  ascent: number;
  descent: number;
}

/** The measure request and answer of `aideos-render measure`. */
export interface MeasureRequest {
  fonts: MeasureFont[];
  runs: MeasureRun[];
  metrics: Array<{ font: string; size: number }>;
}
export interface MeasureReport {
  widths: number[];
  metrics: LineMetrics[];
}
export type Measurer = (request: MeasureRequest) => MeasureReport;

/** A file the IR references, at its package-relative path: copied from a file, or written from text or bytes. */
export type PackageFile = { path: string; from: string } | { path: string; text: string } | { path: string; bytes: Uint8Array };

export interface EmitInput {
  film: Film;
  format: NativeFormat;
  /** SVG source text keyed by each scene asset's `svgSource`. */
  svgSources: Record<string, string>;
  /** Measures text with the native renderer's fonts. */
  measure: Measurer;
  /** Resolves a repo-relative path (font files, `videos/<slug>/...` sources) to an absolute file path. */
  resolvePath: (repoRelative: string) => string;
  /**
   * The chapter rail along the bottom, Remotion's `showRail` composition prop (`src/dl/runtime.ts`); default true.
   * False leaves the rail node out, so the stage shows through where it would be, as Film.tsx does.
   */
  showRail?: boolean;
  /** The channel handle on the end card; empty leaves the line out. Default: the committed config's. */
  endCardHandle?: string;
  /** The immutable PNG selected when the film was started. */
  brandLogo?: Uint8Array;
  /** Reads a footage clip (a full-screen AnalogyInset's `src`, an imported video clip's) from disk; required only by a film that plays footage (P2.7). */
  probeFootage?: FootageProber;
  /** Reads an image overlay clip's file from disk; required only by a film with an image overlay (P2.7b). */
  probeImage?: ImageProber;
  /** Computes the lowercase hex sha256 of a staged file on disk (fonts, audio); supplied by backend/nativeRenderer.ts. */
  hashFile?: (filePath: string) => string;
  /** Whether to emit audio assets, clips and files; default true. False omits audio for picture-only stills where narration may be absent. */
  includeAudio?: boolean;
}

export interface EmitResult {
  ir: RenderIr;
  files: PackageFile[];
}

/** Raised when a film uses something the renderer does not support; `reasons` names each one. */
export class NativeUnsupportedError extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(`The renderer cannot draw this film: ${reasons.join("; ")}`);
    this.name = "NativeUnsupportedError";
    this.reasons = reasons;
  }
}
