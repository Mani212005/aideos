/**
 * File Description: The Render IR emitter (R4 of the native renderer plan, P4.1 to P4.3 for the Three stage): turns one format of a scene film (film.json, its scene and SVG artwork, the delivery timeline and the layout tokens) into an `aideos.render/1` document the native renderer draws, an `aideos.render/2` document when the film has a Three stage (its stage3d node and mesh file come from emitStage3d.ts), or an `aideos.render/3` document when it places pictures (the illustrated stage: each raster asset becomes an image node over its pinned PNG). A node-graph film (no scene) has its canvas emitted as an `aideos.render/5` document (emitNodeGraph.ts, Phase 2 P2.2b, on for render jobs since P2.2c) under the flat camera, or as an `aideos.render/10` document with the canvas's 3D projection when a shot is seen through a CSS 3D camera angle (P2.3). A film whose card draws a Plot is written as `aideos.render/8` (an svg node in the overlay, emitPlot.ts, P2.8a); a film with footage as `aideos.render/9` (emitFootage.ts, P2.7); a film with an image overlay clip as `aideos.render/11` (an image node in the overlay, emitOverlayClips.ts, P2.7b); a film whose footage hero sits on an anchored panel that is not the whole frame as `aideos.render/12` (the panel's group clip, P2.7c); a film whose Three stage sets the opt-in lit look (`scene.lit`) as `aideos.render/13` (the stage3d node's `lit` block), and the sound of imported video clips and footage heroes is mixed with the rest (emitClipLanes.ts, P2.7b). Every number is resolved here from the same modules the Remotion render reads (scene compiler clip semantics, camera track, `layoutFor`, `getEndCardLayout`, `deliveryTimeline`, motion constants), so the native picture follows the authored film rather than a second description of it. Text is measured with the native renderer's own fonts through an injected measurer, so layout and drawing share one set of metrics. Films that use something the native renderer does not draw yet are refused with every reason listed (`nativeSupport`), which is what lets callers fall back to Remotion.
 * Inputs and outputs: a Film, a format, the scene's SVG sources, a text measurer and whether the chapter rail shows (`showRail`, default true) -> a validated RenderIr plus the package files it references (fonts, artwork, audio) and the reasons a film is not supported.
 * Used by: backend/nativeRenderer.ts (prepare), backend/review/music.ts and backend/sceneKit/reviewStills.ts (nativeSupport), backend/renderIr/emit.test.ts, backend/renderIr/emitNodeGraph.test.ts, backend/renderIr/stage3d.test.ts.
 */

import { normalizeFilmSoundtrack, type Block, type Film, type Shot } from "../../src/dl/schema";
import type { Scene, EnvironmentAsset } from "../../src/dl/scene/types";
import { validateSvgTimeline, applySvgEasing, type SvgAnimationClip, type SvgEasing } from "../../src/dl/scene/svgAnimation";
import { compileCameraTrack } from "../../src/dl/scene/cameraTrack";
import { compileScene } from "../../src/dl/scene/compile";
import { parseHeadline } from "../../src/dl/headline";
import { parseSvgDocument, collectSvgElementIds, svgTypefaces } from "../../src/dl/scene/svgDocument";
import { buildTimeline, shotAt, type TimedShot } from "../../src/dl/camera";
import { deliveryTimeline, DELIVERY_CONFIG, type CardWord } from "../../src/dl/delivery";
import { getEndCardLayout, subscribePressFrame } from "../../src/dl/endCardLayout";
import { BACKGROUND_THEMES, PALETTE, SERIF, layoutFor, tokensFor, type DLLayout } from "../../src/dl/tokens";
import { DRIFT, EXPO, MS, frames } from "../../src/dl/motion";
import { compactNumber } from "../../src/dl/numberFormat";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { captionCardRect, resolveCaptionPlacement } from "../../src/dl/captionPlacement";
import {
  SUBTITLE_FONT_RATIO,
  adjustStageCameraForFormat,
  getFullScreenHeroLayout,
  getInsetRegion,
  getStageCardRect,
} from "../../src/dl/fullScreenHeroLayout";
import { getRetimedAudioRelPath } from "../../src/dl/audio/retime";
import { buildVoiceTimeline } from "../../src/dl/audio/voiceActivity";
import { compositionMusicVolume, dbGain, effectDuckGain, effectGain, isLibrarySource, LEGACY_EFFECT_SEC, mixSections, sectionEnvelope, soundtrackItem, soundtrackItemSrc, speechGain, usesSectionMixer } from "../../src/dl/audio/sectionMixer";
import { calculateDuckingVolume, voiceLevel } from "../../src/dl/audio/ducking";
import { RENDER_IR_VERSION, RENDER_IR_VERSION_2, RENDER_IR_VERSION_3, RENDER_IR_VERSION_5, RENDER_IR_VERSION_7, RENDER_IR_VERSION_8, RENDER_IR_VERSION_9, RENDER_IR_VERSION_10, RENDER_IR_VERSION_11, RENDER_IR_VERSION_12, RENDER_IR_VERSION_13, ELEMENT_PROPERTIES, IMAGE_ELEMENT_PROPERTIES, ID_PATTERN, type Keyframe, type Node, type RenderIr, type Asset } from "./schema";
import { rasterElementIds } from "../../src/dl/scene/raster";
import { validateRenderIr } from "./validate";
import { cssColor, hexAlpha, linearKeyframes, rgbHex } from "./irValues";
import { prettyLines, type WordPosition } from "./bodyWrap";
import { breakPieces, firstUnsupportedBreakChar } from "./lineBreaks";
import { wrapLabel, type LabelLine } from "./labelWrap";
import { plotAsset, PLOT_HEIGHT, PLOT_WIDTH, type PlotBlock } from "./emitPlot";
import { scaleBarAsset, SCALE_BAR_HEIGHT, SCALE_BAR_WIDTH, type ScaleBarBlock } from "./emitScaleBar";
import { attentionArcsAsset, ATTENTION_ARCS_HEIGHT, ATTENTION_ARCS_WIDTH, type AttentionArcsBlock } from "./emitAttentionArcs";
import { mathChildren, mathLayout, mathTextProblem, SERIF_FONT_ID } from "./emitMath";
import { vectorSpaceAsset, vectorSpaceProblem, VECTOR_SPACE_HEIGHT, VECTOR_SPACE_WIDTH, type VectorSpaceBlock } from "./emitVectorSpace";
import { matrixGridLayout, matrixGridNode, matrixGridProblem } from "./emitMatrixGrid";
import { distributionHeight, distributionNode, distributionNoteRefusal, distributionProblem } from "./emitDistribution";
import { layoutColumn, type ColumnItem, type ColumnLayout } from "./emitColumn";
import { panelBorderBox, panelClipBox, panelFace, panelScrim, panelShadow } from "./emitPanel";
import { CONTENT_FADE_START, PANEL_GAP_GRID, panelPadding, stagePanelAt, type PanelFrame, type StagePanel } from "../../src/dl/stagePanel";
import { chromeMonoAdvanceSize, isSimpleBlock, simpleBlockLayout, simpleBlockNode, simpleBlockProblem, SIMPLE_BLOCK_KINDS } from "./emitCards";

export { cssColor, hexAlpha, linearKeyframes };
import { emitStage3d, stage3dCarryReasons, STAGE_MESH_PATH, type EmittedStage3d } from "./emitStage3d";
import { emitNodeGraphCanvas, nodeGraphCanvasReasons } from "./emitNodeGraph";
import { canvasBehindGraph, themeTexture } from "./emitThemeTexture";
import { analogyInsetReasons, footageAsset, footagePackagePath, heroBlockOf, heroMediaRect, heroPanelAt, isFootageHeroShot, snappedPanelRect, sourceFrameAt, type FootageProber, type PanelRect } from "./emitFootage";
import { footageSounds, videoClipReasons } from "./emitClipLanes";
import { overlayClipLayer, overlayClipReasons, overlayTextBox, type ImageProber } from "./emitOverlayClips";

export type NativeFormat = "long" | "reel";

/** Pixel size of each delivered format. */
export const FORMAT_SIZE: Record<NativeFormat, { width: number; height: number }> = {
  long: { width: 1920, height: 1080 },
  reel: { width: 1080, height: 1920 },
};

/** The vendored variable fonts (repo-relative); see native/fonts/README.md. */
export const NATIVE_FONT_FILES = { sans: "native/fonts/Geist-latin.ttf", mono: "native/fonts/JetBrainsMono-latin.ttf", serif: "native/fonts/SourceSerif4-Italic-latin.ttf" } as const;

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
  /** Reads a footage clip (a full-screen AnalogyInset's `src`, an imported video clip's) from disk; required only by a film that plays footage (P2.7). */
  probeFootage?: FootageProber;
  /** Reads an image overlay clip's file from disk; required only by a film with an image overlay (P2.7b). */
  probeImage?: ImageProber;
}

export interface EmitResult {
  ir: RenderIr;
  files: PackageFile[];
}

/** Raised when a film uses something the native renderer does not draw yet; `reasons` names each one. */
export class NativeUnsupportedError extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(`The native renderer cannot draw this film yet: ${reasons.join("; ")}`);
    this.name = "NativeUnsupportedError";
    this.reasons = reasons;
  }
}

/** Block kinds the emitter lays out (the text cards of Phase 1). */
const SUPPORTED_BLOCKS = new Set(["TextReveal", "StatCounter", "Body", "TokenStrip", "LayerStack", "Plot", "ScaleBar", "AttentionArcs", "Math", "Distribution", "MatrixGrid", "VectorSpace", ...SIMPLE_BLOCK_KINDS]);
/** The shared IR identifier rule applied to generated asset and node identifiers. */
const IR_ID = new RegExp(ID_PATTERN);

/** Body copy with CSS white space (space, tab, newline) collapsed to single spaces and trimmed; other Unicode spaces stay inside their word. */
function collapseCssSpace(text: string): string {
  return text.replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, "");
}

/** The first character of Body copy whose line breaks are not known (anything but printable ASCII, see lineBreaks.ts), or undefined when all are. */
function firstUnmeasuredBodyChar(text: string): string | undefined {
  return firstUnsupportedBreakChar(collapseCssSpace(text));
}

/**
 * Lists film-only reasons this film cannot be drawn natively in this format; empty means no known film-only refusal.
 * Phase 1 covers SVG scene films: the stage, the camera, `frame` text cards (TextReveal, StatCounter),
 * the chapter rail, the burned-in kinetic captions, the end card and the narration. Phase 4 adds the Three stage
 * (P4.1 carries it in the IR, P4.2 and P4.3 draw it in the cel treatment with any number of performers, P4.4 draws
 * the dots-v1 treatment too). Everything else is refused: a film with a reason here cannot be rendered.
 * This film-only check cannot predict failures that require SVG source, evaluated Three-stage data, generated IR,
 * or the native measurer's response. Those failures still surface during preparation.
 */
export function nativeSupport(film: Film, format: NativeFormat): string[] {
  const reasons: string[] = [];
  const scene = film.scene;
  // A node-graph film (no scene): the canvas emitter (P2.2b) draws the flat camera, natively since P2.2c (its parity
  // journey, backend/journeys/node_graph_native.journey.ts, holds every measured frame at the stage bar).
  if (!scene) reasons.push(...nodeGraphCanvasReasons(film));
  else {
    if (scene.renderer === "three") reasons.push(...stage3dCarryReasons(scene));
    // Legacy 2D actors and SVG sub-group rotation are retired: the scene schema refuses both, so no film reaches here with either.
    const seenAssetIds = new Set<string>();
    for (const asset of [scene.background, ...scene.props].filter(Boolean) as EnvironmentAsset[]) {
      if (seenAssetIds.has(asset.assetId)) reasons.push(`asset ${asset.assetId}: its id is used by more than one asset`);
      seenAssetIds.add(asset.assetId);
      if (!asset.svgSource && !asset.raster) reasons.push(`asset ${asset.assetId} has no SVG source`);
      if (!IR_ID.test(`asset-${asset.assetId}`)) reasons.push(`asset ${asset.assetId}: its id cannot be used in the native Render IR`);
      if (asset.animation) {
        const errors = validateSvgTimeline(asset.animation, {
          durationFrames: scene.durationFrames,
          ...(asset.raster ? { availableElementIds: rasterElementIds(asset) } : {}),
        });
        if (errors.length) reasons.push(`asset ${asset.assetId}: ${errors.map((e) => `[${e.clipId}] ${e.message}`).join("; ")}`);
        for (const clip of asset.animation.clips) {
          if (asset.raster && !(IMAGE_ELEMENT_PROPERTIES as readonly string[]).includes(clip.property)) {
            reasons.push(`asset ${asset.assetId}: a picture's ${clip.property} cannot be animated; move, scale, rotate or fade it`);
          }
        }
      }
    }
  }
  const uncovered = uncoveredChapters(film, buildTimeline(film));
  if (uncovered.length) reasons.push(`chapters with no shots cannot be drawn on the native rail: ${uncovered.join(", ")}`);
  // P2.7b: imported video clips (the editor's base plate) are hidden under a 2D scene's canvas; their sound is mixed as Remotion mixes it (emitClipLanes.ts).
  reasons.push(...videoClipReasons(film));
  // P2.7b: image, headline, caption-size and subtitle overlay clips are drawn above the stage (emitOverlayClips.ts); lower-third cards and kicker- and body-size text are not yet.
  reasons.push(...overlayClipReasons(film));
  const theme = BACKGROUND_THEMES[film.theme?.background ?? "paper-white"] ?? BACKGROUND_THEMES["paper-white"];
  // Every theme texture (the blueprint grid and the dot matrix since P2.4a, the paper grain since P2.4b) is lowered into the
  // `/7` underlay of a node-graph film, under the stage as Film.tsx draws it. Over a vector scene and over a Three stage
  // (P2.4d) Film.tsx draws the texture too, but the scene's ground plane paints the opaque theme canvas over the whole frame,
  // so the texture never shows and the plain theme canvas is the picture (measured by the anchor_inset journey).
  reasons.push(...audioReasons(film));
  const frameSize = FORMAT_SIZE[format];
  const frameLayout = frameSize ? layoutFor(frameSize.width, frameSize.height, theme) : undefined;
  const shotTimeline = buildTimeline(film);
  for (const t of shotTimeline) {
    const shot = t.shot;
    // P2.7 and P2.7c: a full-screen AnalogyInset playing a video (the footage hero `footageWiring.ts` wires a B-roll or an
    // imported clip into) on a `frame` or `anchor` stage is drawn natively; it covers its whole panel (z-index 50, clipped by
    // the panel), so the shot's other blocks are never seen and are not checked. Every other AnalogyInset form is
    // refused. A shot marked `needsFootage` with no clip wired in yet draws as any other shot (Film.tsx never reads the flag).
    if (frameLayout && (format === "long" || format === "reel")) reasons.push(...analogyInsetReasons(film, shotTimeline, t, format, Number(frameLayout.label(14).fontSize), frameLayout.margin.left, frameSize));
    if (shot.stage === "none") {
      // P2.5e: Film.tsx's `Stage` draws nothing for a `none` stage, so its blocks never reach the frame (the screenplay
      // compiler leaves primitive blocks on such shots). The one exception, a full-screen AnalogyInset hero played from a
      // frames directory (Film.tsx overlays it on any stage), is refused above.
      continue;
    }
    if (heroBlockOf(shot)) continue;
    if (shot.stage === "inset") {
      // P2.6a and P2.6b: the measured inset forms are drawn: a scene film's inset holding exactly one StatCounter, on a cut,
      // the first shot, or a shot that opens on a camera move.
      // The film schema keeps the inset stage for scene films (src/dl/schema.ts), so a node-graph film with one never parses and
      // Remotion cannot render it either: there is nothing to draw.
      if (!film.scene) reasons.push(`shot ${shot.id}: stage "inset" panels in a node-graph film (no scene) are not a valid film (the film schema keeps the inset stage for scene films), so Remotion cannot render one either`);
      if (shot.blocks.length === 0) reasons.push(`shot ${shot.id}: a stage "inset" panel with no block is not measured against Remotion yet`);
      if (shot.blocks.some((b) => b.c !== "StatCounter" && b.c !== "TokenStrip" && b.c !== "LayerStack" && b.c !== "Plot" && b.c !== "ScaleBar" && b.c !== "AttentionArcs" && b.c !== "Distribution" && b.c !== "MatrixGrid" && b.c !== "VectorSpace")) reasons.push(`shot ${shot.id}: stage "inset" panels hold only a StatCounter, a TokenStrip, a LayerStack, a Plot, a ScaleBar, an AttentionArcs, a Distribution, a MatrixGrid or a VectorSpace natively`);
    } else if (shot.stage !== "frame" && shot.stage !== "anchor") reasons.push(`shot ${shot.id}: stage "${shot.stage}" panels are not drawn natively`);
    // P2.4: an `anchor` panel (the panel that grows out of the node a node-graph shot looks at, or out of a scene film's frame) is
    // drawn natively, its box, fade and content frame by frame as Film.tsx lays them out, clipped by a `/12` group clip.
    // P2.5a to P2.5f and P2.8a to P2.8d measured each block in the panel's centred flex column; the column solver
    // (emitColumn.ts) lays any number of them out in any order (a column too tall for its panel is refused when emitted).
    for (const block of shot.blocks) {
      if (block.c === "LayerStack" && block.prompt !== undefined && firstUnsupportedBreakChar(block.prompt) !== undefined) reasons.push(`shot ${shot.id}: a LayerStack prompt with a character outside printable ASCII is not measured against Chrome`);
    }
    for (const block of shot.blocks) {
      const problem = isSimpleBlock(block) ? simpleBlockProblem(block) : block.c === "Math" ? mathTextProblem(block.text) : block.c === "VectorSpace" ? vectorSpaceProblem(block) : block.c === "MatrixGrid" ? matrixGridProblem(block) : block.c === "Distribution" && FORMAT_SIZE[format] ? distributionProblem(block, layoutFor(FORMAT_SIZE[format].width, FORMAT_SIZE[format].height, theme).type("caption").fontSize) : undefined;
      if (problem) reasons.push(`shot ${shot.id}: ${problem}`);
      // A Distribution note is a label-style line like a TokenStrip caption: one that would wrap is not measured.
      if (block.c === "Distribution" && block.note && FORMAT_SIZE[format]) {
        const wide = tokenStripTooWide({ caption: block.note }, layoutFor(FORMAT_SIZE[format].width, FORMAT_SIZE[format].height, theme), format, shot.stage, film.subtitles !== false && film.captions !== "off", true);
        if (wide) reasons.push(`shot ${shot.id}: ${wide.replace("a TokenStrip caption", "a Distribution note")}`);
      }
    }
    const captions = film.subtitles !== false && film.captions !== "off";
    const shotLayout = FORMAT_SIZE[format] ? layoutFor(FORMAT_SIZE[format].width, FORMAT_SIZE[format].height, theme) : undefined;
    for (const block of shot.blocks) {
      if (!shotLayout) break;
      if (block.c === "AttentionArcs" && block.note) {
        // An AttentionArcs note is a label-style line like a TokenStrip caption: one that would wrap is not measured.
        const wide = tokenStripTooWide({ caption: block.note }, shotLayout, format, shot.stage, captions, true);
        if (wide) reasons.push(`shot ${shot.id}: ${wide.replace("a TokenStrip caption", "an AttentionArcs note")}`);
      } else if (block.c === "TokenStrip") {
        const wide = tokenStripTooWide(block, shotLayout, format, shot.stage, captions, true);
        if (wide) reasons.push(`shot ${shot.id}: ${wide}`);
      } else if (block.c === "LayerStack") {
        const wide = layerStackTooWide(block, shotLayout, format, shot.stage, captions);
        if (wide) reasons.push(`shot ${shot.id}: ${wide}`);
        const tall = layerStackTooTall(block, shotLayout, format, shot.stage, captions);
        if (tall) reasons.push(`shot ${shot.id}: ${tall}`);
      }
    }
    for (const block of shot.blocks) {
      if (!SUPPORTED_BLOCKS.has(block.c)) reasons.push(`shot ${shot.id}: ${block.c} blocks are Phase 2`);
      const size = block.c === "Body" && FORMAT_SIZE[format] ? bodySizes(layoutFor(FORMAT_SIZE[format].width, FORMAT_SIZE[format].height, theme)) : undefined;
      if (size && size.advance === undefined) reasons.push(`shot ${shot.id}: Body copy at ${size.fs} px has no measured Chrome advance size`);
      const unmeasured = block.c === "Body" ? firstUnmeasuredBodyChar(block.text) : undefined;
      if (unmeasured !== undefined) {
        reasons.push(`shot ${shot.id}: Body copy character ${JSON.stringify(unmeasured)} is not a measured character; only printable ASCII, whose line breaks were measured against Chrome (lineBreaks.ts), is drawn natively`);
      }
    }
  }
  if (format !== "long" && format !== "reel") reasons.push(`unknown format ${String(format)}`);
  return reasons;
}

/** One clip bound to one of its targets, as the scene compiler schedules it. */
interface Binding {
  clip: SvgAnimationClip;
  start: number;
  end: number;
}

/** The clip's value for one target at a frame: `from` before, `to` after, eased between (svgAnimation.ts). */
function bindingValue(b: Binding, f: number): number {
  if (f <= b.start) return b.clip.from;
  if (f >= b.end) return b.clip.to;
  return b.clip.from + (b.clip.to - b.clip.from) * applySvgEasing(b.clip.easing, (f - b.start) / b.clip.durationFrames);
}

/** The IR ease of a clip easing (the compiler's default is ease-out-expo). */
function irEase(easing: SvgEasing | undefined): NonNullable<Keyframe["ease"]> {
  return easing ?? "expoOut";
}

/**
 * Turns the bindings driving one element slot into keyframes that reproduce the compiler's governing
 * rule exactly (the latest started binding governs; values hold before the first and after the last),
 * evaluated only up to `lastFrame` (the stage holds that frame afterwards). The scene validator forbids
 * overlapping clips on one slot, so a binding is cut short only by an adjacent clip that starts the frame
 * it ends, or by `lastFrame`. Each binding stays one eased segment wherever that is exact; otherwise the
 * part that plays is written as per-frame linear keyframes.
 */
export function slotKeyframes(bindings: Binding[], lastFrame: number): Keyframe[] {
  const sorted = bindings
    .map((b, i) => ({ b, i }))
    .sort((x, y) => x.b.start - y.b.start || x.i - y.i)
    .map((x) => x.b);
  // For equal starts only the last listed binding ever governs.
  const governing = sorted.filter((b, i) => i === sorted.length - 1 || sorted[i + 1].start !== b.start);
  const keys: Keyframe[] = [];
  const push = (frame: number, value: number, ease?: Keyframe["ease"]) => {
    const last = keys[keys.length - 1];
    if (last && frame <= last.frame) return;
    keys.push(ease ? { frame, value, ease } : { frame, value });
  };
  // Before any binding starts the compiler holds the first binding's start value.
  const first = governing[0];
  if (first.start > 0 && first.start <= lastFrame && sorted[0].clip.from !== first.clip.from) push(first.start - 1, sorted[0].clip.from, "hold");
  for (let i = 0; i < governing.length; i++) {
    const b = governing[i];
    if (b.start > lastFrame) break;
    const nextBinding = governing[i + 1];
    const nextStart = nextBinding ? nextBinding.start : Number.POSITIVE_INFINITY;
    // The first frame this binding no longer decides (the next binding, or the stage's hold).
    const stop = Math.min(nextStart, lastFrame + 1);
    const ease = irEase(b.clip.easing);
    if (b.end < stop) {
      // It plays out: its eased segment, then its end value held until the next binding.
      push(b.start, b.clip.from, ease);
      push(b.end, b.clip.to, "hold");
    } else if (b.end === nextStart && nextStart <= lastFrame && nextBinding.clip.from === b.clip.to) {
      // An adjacent clip continues from this one's end value: its own keyframe closes this segment exactly.
      push(b.start, b.clip.from, ease);
    } else if (ease === "linear" || ease === "hold") {
      // Cut by the stage hold or a snapping clip: a straight or held segment ends exactly at its last value.
      const lastPlayed = stop - 1;
      push(b.start, b.clip.from, ease === "hold" ? "hold" : "linear");
      if (lastPlayed > b.start) push(lastPlayed, bindingValue(b, lastPlayed), "hold");
    } else {
      // An eased segment cut short: per-frame values over the part that plays, then held.
      for (let f = b.start; f < stop; f++) push(f, bindingValue(b, f), f === stop - 1 ? "hold" : "linear");
    }
  }
  if (keys.length === 0) return [{ frame: 0, value: sorted[0].clip.from }];
  delete keys[keys.length - 1].ease;
  return keys;
}

/** The IR element tracks of one asset's animation timeline, up to `lastFrame`. */
function elementTracks(asset: EnvironmentAsset, lastFrame: number) {
  const clips = asset.animation?.clips ?? [];
  const slots = new Map<string, { target: string; slot: string; bindings: Binding[] }>();
  const origins = new Map<string, { x: number; y: number }>();
  for (const clip of clips) {
    clip.targets.forEach((target, i) => {
      if (clip.origin) origins.set(target, clip.origin);
      const start = clip.startFrame + (clip.staggerFrames ?? 0) * i;
      const binding = { clip, start, end: start + clip.durationFrames };
      for (const slot of clip.property === "scale" ? ["scaleX", "scaleY"] : [clip.property]) {
        const key = `${target}\u0000${slot}`;
        const entry = slots.get(key) ?? { target, slot, bindings: [] };
        entry.bindings.push(binding);
        slots.set(key, entry);
      }
    });
  }
  return [...slots.values()].map(({ target, slot, bindings }) => {
    const origin = origins.get(target);
    const takesOrigin = slot === "scaleX" || slot === "scaleY" || slot === "rotate";
    const property = ELEMENT_PROPERTIES.find((p) => p === slot);
    if (!property) throw new Error(`asset ${asset.assetId}: clip property ${slot} has no Render IR element property`);
    return {
      target,
      property,
      ...(origin && takesOrigin ? { origin: { x: origin.x, y: origin.y } } : {}),
      keyframes: slotKeyframes(bindings, lastFrame),
    };
  });
}

/** Everything the overlay layout needs about the frame. */
interface LayoutCtx {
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
const sansId = (weight: number) => `geist-${weight}`;
const monoId = (weight: number) => `mono-${weight}`;
const SANS_WEIGHTS = [400, 500, 600, 700];
const MONO_WEIGHTS = [400, 500, 700];

/** Block kinds whose text is set in the italic serif. */
const SERIF_BLOCKS = new Set(["Math", "Distribution", "MatrixGrid", "VectorSpace"]);
/** Whether a card or the scene art of the film sets text in the italic serif, so its font asset is declared (and measured). */
function usesSerif({ film, svgSources }: Pick<EmitInput, "film" | "svgSources">): boolean {
  return film.shots.some((shot) => shot.blocks.some((block) => SERIF_BLOCKS.has(block.c))) ||
    Object.values(svgSources).some((source) => /font-family/i.test(source) && [...svgTypefaces(parseSvgDocument(source))].some((name) => name.toLowerCase() === SERIF.toLowerCase()));
}

/** Ease-out-expo progress through `[from, from + duration]` at a frame (motionHooks.ts `useProgress`). */
function progressAt(f: number, from: number, duration: number): number {
  return EXPO(Math.max(0, Math.min(1, (f - from) / duration)));
}

/** Dense linear keyframes of an entrance-shaped value over the frames where it moves. */
function motionTrack(property: "opacity" | "y" | "x" | "scaleX", value: (f: number) => number, from: number, to: number) {
  return { property, keyframes: linearKeyframes(value, Math.max(0, Math.floor(from)), Math.max(0, Math.ceil(to))) };
}

/** Rounds a layout coordinate to a whole pixel as Blink's `ToRoundedVector2d` does (half away from zero). */
function blinkPixelSnap(v: number): number {
  return Math.sign(v) * Math.round(Math.abs(v));
}

/**
 * The inset panel (Film.tsx `Stage` for an `inset` stage, P2.6a): the format's inset region as a CSS box with a 1 px hairline
 * border, filled with the theme's surface colour (CSS paints the background under the border), the border on its own band,
 * rounded by the card radius, no shadow. The render sizes it border-box (measured: its border box is exactly the region,
 * 1152 to 1823 on the long frame). Drawn on a cut shot.
 */
function insetPanel(ctx: LayoutCtx, id: string): Node[] {
  const theme = BACKGROUND_THEMES[ctx.film.theme?.background ?? "paper-white"] ?? BACKGROUND_THEMES["paper-white"];
  const r = getInsetRegion(ctx.format, ctx.width, ctx.height);
  const radius = ctx.layout.radius.card;
  return [
    { kind: "rect", id: `${id}-panel`, fill: rgbHex(theme.surface), radius, tracks: [], placement: { [ctx.format]: { x: r.x, y: r.y, w: r.w, h: r.h } } },
    { kind: "rect", id: `${id}-panel-border`, radius: radius - 0.5, tracks: [], stroke: { color: cssColor(theme.hairline), width: 1 }, placement: { [ctx.format]: { x: r.x + 0.5, y: r.y + 0.5, w: r.w - 1, h: r.h - 1 } } },
  ];
}

/** The frame a shot's panel is laid out in (src/dl/stagePanel.ts): the format's size and the layout's margins. */
function panelFrame(ctx: LayoutCtx): PanelFrame {
  return { width: ctx.width, height: ctx.height, format: ctx.format, margin: ctx.layout.margin };
}

/**
 * The content box of a panel whose border box is `border`: Film.tsx's inner column fills the panel inside its 1 px border,
 * border-box, so its content box is the box less the border and its padding on every side (a `frame` stage has neither: its
 * content box is its box).
 */
function panelContentBox(border: { x: number; y: number; w: number; h: number }, stage: Shot["stage"], grid: number): { x: number; y: number; w: number; h: number } {
  if (stage === "frame") return border;
  const pad = panelPadding(stage, false, grid);
  return { x: border.x + 1 + pad, y: border.y + 1 + pad, w: border.w - 2 - 2 * pad, h: border.h - 2 - 2 * pad };
}

/**
 * The column box a shot's blocks are laid out in once its panel stands at its target (measured: an inset's counter is centred in
 * the region, as this gives): the stage card on a `frame` stage, the inset region less its border and 3 grid padding on an
 * `inset` stage, and the stage card less its border and 5 grid padding on an `anchor` stage. The width and height checks of
 * nativeSupport read it before anything is measured.
 */
function panelColumnBox(layout: DLLayout, format: NativeFormat, stage: Shot["stage"], captions: boolean): { x: number; y: number; w: number; h: number } {
  const { width, height } = FORMAT_SIZE[format];
  const border = stage === "inset" ? getInsetRegion(format, width, height) : getStageCardRect(format, width, height, layout.margin, captions);
  return panelContentBox(border, stage, layout.grid);
}

/** Where an inset panel's content is centred: the inset region's content box. */
function insetContentRect(ctx: LayoutCtx): { x: number; y: number; w: number; h: number } {
  return panelContentBox(getInsetRegion(ctx.format, ctx.width, ctx.height), "inset", ctx.layout.grid);
}

/**
 * The open and close of an inset panel on a shot that is not a cut (Film.tsx `Stage`, P2.6b, read from src/dl/stagePanel.ts):
 * the panel's opacity is `min(1, 1.4 * open) * (1 - close)`, `open` the ease-out-expo over the camera move from the shot's start
 * and `close` the same ease over the shot's last 420 ms; its content column fades in linearly from 55% of the move to its end, and
 * the blocks start their own entrance when that fade starts. Past the shot's last frame (the last shot, held under the end card)
 * the panel stays as Film.tsx froze it.
 */
function insetMotion(ctx: LayoutCtx, timeline: TimedShot[], t: TimedShot): { panelTrack: ReturnType<typeof motionTrack>; contentTrack: ReturnType<typeof motionTrack>; contentStart: number } {
  const at = (f: number) => stagePanelAt(ctx.film, timeline, t, Math.min(f, t.to - 1), panelFrame(ctx));
  const openFrames = frames(MS.move, ctx.fps);
  const fadeFrom = t.from + openFrames * CONTENT_FADE_START;
  const fadeTo = t.from + openFrames;
  return {
    panelTrack: motionTrack("opacity", (f) => at(f).opacity, t.from, t.to),
    contentTrack: motionTrack("opacity", (f) => at(f).contentIn, fadeFrom, fadeTo),
    contentStart: at(t.from).contentStart,
  };
}

/**
 * The blocks of a panel as flex items of its column (Film.tsx: `gap` 2.5 grid, centred): a block of natural height keeps its own
 * height, and a Plot, a LayerStack, an AttentionArcs, a VectorSpace and a ScaleBar (`flex: 1`, the ScaleBar capped at 260 px)
 * share the rest. Any number of blocks in any order; a column that overflows its panel is refused by the caller.
 */
function blockColumn(ctx: LayoutCtx, blocks: Block[], rect: { x: number; y: number; w: number; h: number }): ColumnLayout {
  const items: ColumnItem[] = blocks.map((block) => {
    switch (block.c) {
      case "TextReveal": return { height: textRevealLayout(ctx, block, rect).blockH };
      case "Body": return { height: bodyLayout(ctx, block, rect).height };
      case "TokenStrip": return { height: tokenStripLayout(ctx, block, rect).height };
      case "Math": return { height: mathLayout(ctx, block, rect).height };
      case "Distribution": return { height: distributionHeight(ctx, block, rect.w) };
      case "MatrixGrid": return { height: matrixGridLayout(ctx, block).height };
      case "StatCounter": return { height: statCounterHeight(ctx) };
      case "ScaleBar": return { grow: true, max: ctx.layout.px(260) };
      case "LayerStack": case "Plot": case "AttentionArcs": case "VectorSpace": return { grow: true };
      default: return isSimpleBlock(block) ? { height: simpleBlockLayout(ctx, block, rect.w).height } : { height: 0 };
    }
  });
  return layoutColumn(items, rect, ctx.layout.grid * PANEL_GAP_GRID);
}

/** A shot's text-card box: the frame inside its margins (Film.tsx `Stage` for a `frame` stage). */
function stageRect(ctx: LayoutCtx) {
  const captions = ctx.film.subtitles !== false && ctx.film.captions !== "off";
  return getStageCardRect(ctx.format, ctx.width, ctx.height, ctx.layout.margin, captions);
}

/**
 * The font size whose shaped advances equal Chrome's for Geist 400 at each body size a film uses (Remotion's Chrome, with its
 * `--font-render-hinting=none`, measured over every word prefix of 400 sentences): 24 px advances as 24 px, but 33.6 px
 * advances as 33.585 px (all 2402 prefixes within 1/64 px; at 33.6 px only 37 are). Line breaking needs Chrome's widths.
 */
const CHROME_BODY_ADVANCE_SIZE = new Map<number, number>([[24, 24], [33.599999999999994, 33.585]]);

/** The body size of a format, and the size Chrome's advances at that size are measured at (nativeSupport refuses any other). */
function bodySizes(layout: DLLayout): { fs: number; advance: number | undefined } {
  const fs = layout.type("body").fontSize;
  return { fs, advance: CHROME_BODY_ADVANCE_SIZE.get(fs) };
}

/**
 * A Body block's layout (primitives.tsx `Body`, P2.5a): Geist at the body size in the muted colour, left-aligned (no panel
 * gives a centred `AlignContext`) in a box as wide as its text up to its measure (680 px on the long frame, its panel on the
 * reel) and centred in its panel (the stage card for a frame shot), broken into lines as Chrome breaks `text-wrap: pretty` (backend/renderIr/bodyWrap.ts) on
 * Chrome's advances, each line `line-height` 1.5 (in 1/64 px). Words are placed one by one at Chrome's positions.
 */
function bodyLayout(ctx: LayoutCtx, block: { text: string }, rect: { x: number; y: number; w: number; h: number }) {
  const type = ctx.layout.type("body");
  const { fs, advance } = bodySizes(ctx.layout);
  const em = parseFloat(type.letterSpacing) || 0;
  const font = sansId(type.fontWeight);
  const measure = ctx.format === "long" ? ctx.layout.px(680) : rect.w;
  // CSS collapses runs of white space into one space between words. A line may end after a word, or inside one after a hyphen
  // or before a bracket (Chrome's break table, lineBreaks.ts): the paragraph is laid out in the pieces between those breaks.
  const paragraph = collapseCssSpace(block.text);
  // (A paragraph with a character outside printable ASCII is refused by nativeSupport; here it is split at its spaces only.)
  const pieces = firstUnsupportedBreakChar(paragraph) === undefined ? breakPieces(paragraph) : paragraph.split(" ").map((w, i, all) => ({ text: w, start: all.slice(0, i).reduce((n, v) => n + v.length + 1, 0) }));
  const words = pieces.map((piece) => piece.text);
  const width = (text: string) => ctx.width_({ text, font, size: advance ?? fs, letterSpacing: em * fs });
  // Each piece's end is the paragraph's width up to it; the next piece starts where its own width ends the next prefix.
  const ends = pieces.map((piece) => width(paragraph.slice(0, piece.start + piece.text.length)));
  const own = words.map((w) => width(w));
  const positions: WordPosition[] = ends.map((end, i) => ({ end, next: i + 1 < words.length ? ends[i + 1] - own[i + 1] : end }));
  const maxContent = ends.length ? ends[ends.length - 1] : 0;
  const boxW = Math.min(maxContent, measure, rect.w);
  const starts = prettyLines(positions, boxW, fs);
  const lineH = Math.floor(type.lineHeight * fs * 64) / 64;
  return { fs, em, font, rect, words, own, positions, boxW, starts, lineH, height: starts.length * lineH };
}

/** Lays out a Body block from `top`: one text node per word at Chrome's positions, the block entering as one (rise and fade). */
function bodyNodes(ctx: LayoutCtx, id: string, block: { text: string }, start: number, index: number, top: number, rect: { x: number; y: number; w: number; h: number }): Node {
  const { fs, em, font, words, own, positions, boxW, starts, lineH } = bodyLayout(ctx, block, rect);
  const boxX = rect.x + (rect.w - boxW) / 2;
  const children: Node[] = [];
  starts.forEach((first, line) => {
    const last = line + 1 < starts.length ? starts[line + 1] : words.length;
    const lineStart = first === 0 ? 0 : positions[first - 1].next;
    for (let i = first; i < last; i++) {
      const wordStart = i === 0 ? 0 : positions[i - 1].next;
      children.push({
        kind: "text", id: `${id}-w${i}`, text: words[i], font, color: ctx.tokens.muted, align: "left",
        lineHeight: lineH / fs, letterSpacing: em, tracks: [],
        placement: { [ctx.format]: { x: boxX + wordStart - lineStart, y: top + line * lineH, w: own[i] + fs, h: lineH, fontSize: fs } },
      });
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
function plotNodes(ctx: LayoutCtx, id: string, block: PlotBlock, start: number, index: number, box: { x: number; y: number; w: number; h: number }, span: { from: number; to: number }): Node {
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
function attentionArcsNodes(ctx: LayoutCtx, id: string, block: AttentionArcsBlock, start: number, index: number, box: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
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
  const colours = { rule: ctx.tokens.rule(), ruleStrong: ctx.tokens.rule(2.2), accent: ctx.accent, muted: rgbHex(ctx.tokens.muted), font: "JetBrains Mono" };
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
function vectorSpaceNodes(ctx: LayoutCtx, id: string, block: VectorSpaceBlock, start: number, index: number, box: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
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
function scaleBarNodes(ctx: LayoutCtx, id: string, block: ScaleBarBlock, start: number, index: number, box: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
  const fit = meetFit(box, SCALE_BAR_WIDTH, SCALE_BAR_HEIGHT);
  const from = start + frames(MS.stagger * index, ctx.fps);
  const sweepFrom = start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, duration - frames(MS.enter + MS.move, ctx.fps));
  const grow = (f: number) => Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan)) * block.value;
  const colours = { rule: ctx.tokens.rule(2), accent: ctx.accent, tick: ctx.tokens.faint, font: "JetBrains Mono" };
  return svgDeviceNode(ctx, id, from, fit, scaleBarAsset(block, colours, grow, span.from, span.to, fit.viewport));
}

/** JetBrains Mono's advance for every Latin glyph, in em (600 of 1000 units): a mono run's width needs no measuring. */
const MONO_ADVANCE_EM = 0.6;

/**
 * Why a TokenStrip cannot be laid out natively in its panel, or undefined: its caption must fit on one line in the column (a
 * caption that wraps is not measured). Uses the mono advance, so it runs before any measuring.
 */
function tokenStripTooWide(block: { caption?: string }, layout: DLLayout, format: NativeFormat, stage: Shot["stage"], captions: boolean, wraps = false): string | undefined {
  if (!block.caption) return undefined;
  // A caption that wraps is drawn line by line when its characters' breaks are measured (printable ASCII); else it is refused.
  if (wraps && firstUnsupportedBreakChar(block.caption.toUpperCase()) === undefined) return undefined;
  const available = panelColumnBox(layout, format, stage, captions).w;
  const size = Number(layout.label().fontSize);
  const captionW = block.caption.length * (MONO_ADVANCE_EM + 0.14) * size;
  return captionW > available ? `a TokenStrip caption ${Math.round(captionW)} px wide wraps in its ${Math.round(available)} px column, which is not measured against Remotion yet` : undefined;
}

/**
 * Why a LayerStack cannot be laid out natively in its panel, or undefined: the stack plus the 2.5-grid gap and its label column
 * must fit the column (else Remotion shrinks the stack), and a named bar's label and dimension must fit one line in the bar
 * (else the text overflows or wraps). Neither is measured, so both are refused. Uses the mono advance, so it runs before any measuring.
 * (A counter that gains a digit, moving the centred stack, is drawn since P2.5d.)
 */
function layerStackTooWide(block: { count?: number; bottomLabel?: string; topLabel?: string; layers?: Array<string | { label: string; dim?: string }> }, layout: DLLayout, format: NativeFormat, stage: Shot["stage"], captions: boolean): string | undefined {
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
function layerStackTooTall(block: { layers?: Array<string | { label: string; dim?: string }> }, layout: DLLayout, format: NativeFormat, stage: Shot["stage"], captions: boolean): string | undefined {
  const rows = (block.layers ?? []).length;
  if (rows === 0) return undefined;
  const available = panelColumnBox(layout, format, stage, captions).h;
  const needed = rows * layout.px(28) + (rows - 1) * layout.px(6);
  return needed > available ? `a LayerStack of ${rows} named bars needs ${Math.round(needed)} px of height but its panel leaves ${Math.round(available)} px, so Remotion clips the overflow, which is not measured against Remotion yet` : undefined;
}

/**
 * The lines an uppercase mono label (a TokenStrip caption, an AttentionArcs or Distribution note) wraps to in a column `available`
 * wide: its widths are Chrome's (the mono advance Chrome uses at this size) with the 0.14 em letter spacing after every glyph.
 * A text that does not fit one line and has a character whose breaks are not known is refused when emitted.
 */
function wrapCaption(ctx: LayoutCtx, text: string, available: number, font: string, size: number): LabelLine[] {
  const measure = (t: string) => ctx.width_({ text: t, font, size: chromeMonoAdvanceSize(size), letterSpacing: 0.14 * size });
  const lines = wrapLabel(text, available, (n) => measure(text.slice(0, n)), measure);
  if (!lines) throw new NativeUnsupportedError([`the label ${JSON.stringify(text)} is wider than its ${Math.round(available)} px column and has a character whose line breaks are not measured (only printable ASCII is)`]);
  return lines;
}

/**
 * A TokenStrip's layout (devices.tsx `TokenStrip`, P2.5b): mono chips (0.9 of the body size, padding one grid by 1.5 grid,
 * a 1 px border, the chip radius times 0.6) in a wrapping row with a one-grid gap, and an optional label-style caption two
 * grids below. The block is as wide as its widest content up to the column (`fit-content`) and centred in it; chips wrap
 * greedily and sit at the left of each row; the caption sits at the block's left.
 */
function tokenStripLayout(ctx: LayoutCtx, block: { tokens: string[]; caption?: string }, rect: { x: number; y: number; w: number; h: number }) {
  const g = ctx.layout.grid;
  const size = ctx.layout.type("body").fontSize * 0.9;
  const font = monoId(400);
  // Blink's `line-height: normal` is the rounded ascent plus the rounded descent (JetBrains Mono has no line gap): 28 px at the
  // reel's 21.6 px, where the native line metrics round the sum instead (29).
  const metrics = ctx.metrics(font, size);
  const m = { ...metrics, height: Math.round(metrics.ascent) + Math.round(metrics.descent) };
  const chipH = m.height + 2 * g + 2;
  const chips = block.tokens.map((text) => {
    const textW = ctx.width_({ text, font, size, letterSpacing: 0 });
    return { text, textW, w: textW + 3 * g + 2 };
  });
  const labelSize = Number(ctx.layout.label().fontSize);
  const labelM = ctx.metrics(font, labelSize);
  const caption = block.caption ? block.caption.toUpperCase() : "";
  const captionW = caption ? ctx.width_({ text: caption, font, size: labelSize, letterSpacing: 0.14 * labelSize }) : 0;
  let rowMax = 0;
  let rowX = 0;
  for (const c of chips) {
    rowMax = rowX + c.w;
    rowX += c.w + g;
  }
  const width = Math.min(Math.max(rowMax, captionW), rect.w);
  const placed: Array<{ text: string; textW: number; w: number; x: number; y: number }> = [];
  let x = 0;
  let y = 0;
  for (const chip of chips) {
    if (x > 0 && x + chip.w > width) {
      x = 0;
      y += chipH + g;
    }
    placed.push({ ...chip, x, y });
    x += chip.w + g;
  }
  const rowsH = y + chipH;
  // A caption wider than the block wraps in it, line by line as Chrome breaks it (a caption that fits is one line as before).
  const wrapped = caption ? wrapCaption(ctx, caption, width, font, labelSize) : [];
  const lines = wrapped.length === 1 ? [{ text: caption, width: captionW }] : wrapped;
  const height = rowsH + (caption ? 2 * g + labelM.height * lines.length : 0);
  return { g, size, font, m, chipH, chips: placed, labelSize, labelM, caption, captionW, captionLines: lines, rowsH, width, height };
}

/**
 * Lays out a TokenStrip from `top` in `rect`: each chip off (sunken fill, rule border, muted text) until the shot's sweep
 * reaches it (devices.tsx `useSweep`: linear from the entrance's end to a move before the shot's end), then on (an accent
 * fill fading from 0.1 to 0.18 as the sweep crosses it, an accent border at 0.5, ink text); a `lit` chip is on from the
 * start at 0.22. The block enters as one.
 */
function tokenStripNodes(ctx: LayoutCtx, id: string, block: { tokens: string[]; lit: number[]; caption?: string }, start: number, index: number, top: number, rect: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
  const L = tokenStripLayout(ctx, block, rect);
  const x0 = rect.x + (rect.w - L.width) / 2;
  const radius = ctx.layout.radius.chip * 0.6;
  const sweepFrom = start + frames(MS.enter, ctx.fps);
  const sweepSpan = Math.max(1, duration - frames(MS.enter + MS.move, ctx.fps));
  const head = (f: number) => Math.max(0, Math.min(1, (f - sweepFrom) / sweepSpan)) * block.tokens.length;
  const accent = ctx.accent;
  const children: Node[] = [];
  // One chip in one state: its fill, its border on the 1 px band, and its text.
  const chipNodes = (key: string, chip: (typeof L.chips)[number], fill: string, border: string, ink: string, fillTracks: ReturnType<typeof motionTrack>[] = []): Node[] => {
    const cx = x0 + chip.x;
    const cy = top + chip.y;
    // Blink paints a box's background and border pixel-snapped (each edge rounded to a whole pixel), so the 1 px border is one
    // crisp row; the text inside keeps its fractional position.
    const bx = Math.round(cx);
    const by = Math.round(cy);
    const bw = Math.round(cx + chip.w) - bx;
    const bh = Math.round(cy + L.chipH) - by;
    return [
      { kind: "rect", id: `${key}-fill`, fill, radius, tracks: fillTracks, placement: { [ctx.format]: { x: bx, y: by, w: bw, h: bh } } },
      { kind: "rect", id: `${key}-border`, radius: radius - 0.5, tracks: [], stroke: { color: border, width: 1 }, placement: { [ctx.format]: { x: bx + 0.5, y: by + 0.5, w: bw - 1, h: bh - 1 } } },
      {
        kind: "text", id: `${key}-text`, text: chip.text, font: L.font, color: ink, align: "left", lineHeight: L.m.height / L.size, letterSpacing: 0, tracks: [],
        placement: { [ctx.format]: { x: cx + 1 + 1.5 * L.g, y: cy + 1 + L.g, w: chip.textW + L.size, h: L.m.height, fontSize: L.size } },
      },
    ];
  };
  const onBorder = hexAlpha(accent, 0.5);
  L.chips.forEach((chip, i) => {
    const key = `${id}-c${i}`;
    if (block.lit.includes(i)) {
      children.push(...chipNodes(key, chip, hexAlpha(accent, 0.22), onBorder, rgbHex(ctx.tokens.ink)));
      return;
    }
    let on = span.from;
    while (on < span.to && !(head(on) > i)) on++;
    if (on > span.from) {
      children.push({ kind: "group", id: `${key}-off`, visible: { fromFrame: span.from, toFrame: on }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [],
        children: chipNodes(`${key}-off`, chip, cssColor(ctx.tokens.sunken), cssColor(ctx.tokens.rule()), rgbHex(ctx.tokens.muted)) });
    }
    if (on < span.to) {
      const landing = (f: number) => 0.1 + Math.max(0, Math.min(1, head(f) - i)) * 0.08;
      children.push({ kind: "group", id: `${key}-on`, visible: { fromFrame: on, toFrame: span.to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [],
        children: chipNodes(`${key}-on`, chip, accent, onBorder, rgbHex(ctx.tokens.ink), [motionTrack("opacity", landing, on, Math.min(span.to, Math.ceil(sweepFrom + ((i + 1) / block.tokens.length) * sweepSpan) + 1))]) });
    }
  });
  L.captionLines.forEach((line, k) => {
    children.push({
      kind: "text", id: k === 0 ? `${id}-caption` : `${id}-caption-${k}`, text: line.text, font: L.font, color: rgbHex(ctx.tokens.muted), align: "left", lineHeight: L.labelM.height / L.labelSize, letterSpacing: 0.14, tracks: [],
      placement: { [ctx.format]: { x: x0, y: top + L.rowsH + 2 * L.g + k * L.labelM.height, w: line.width + L.labelSize, h: L.labelM.height, fontSize: L.labelSize } },
    });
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

/** Lays out a Math block (primitives.tsx `MathLine`) from `top`, the row entering as one (rise and fade). */
function mathNodes(ctx: LayoutCtx, id: string, block: { text: string }, start: number, index: number, top: number, rect: { x: number; w: number }): Node {
  const from = start + frames(MS.stagger * index, ctx.fps);
  const enterFrames = frames(MS.enter, ctx.fps);
  const rise = ctx.layout.px(12);
  const enter = (f: number) => progressAt(f, from, enterFrames);
  return {
    kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [motionTrack("opacity", enter, from, from + enterFrames), motionTrack("y", (f) => (1 - enter(f)) * rise, from, from + enterFrames)],
    children: mathChildren(ctx, id, block, rect, top),
  };
}

/** Blink's `line-height: normal` for a face: the rounded ascent plus the rounded descent (the vendored fonts have no line gap). */
function blinkNormalLineHeight(m: LineMetrics): number {
  return Math.round(m.ascent) + Math.round(m.descent);
}

/** A box's edges as Blink paints its background and border: each edge rounded to a whole pixel. */
function snapBox(x: number, y: number, w: number, h: number): { x: number; y: number; w: number; h: number } {
  const sx = Math.round(x);
  const sy = Math.round(y);
  return { x: sx, y: sy, w: Math.round(x + w) - sx, h: Math.round(y + h) - sy };
}

/**
 * Lays out a LayerStack (devices.tsx `LayerStack`, P2.5c) in `box`, the height its column leaves it (`flex: 1`): a stack of
 * equal bars (`flex: 1`, a 6 px gap and a 28 px minimum for named layers, 3 px and 3 px otherwise) as wide as 640 px (named) or
 * 460 px, at most 80% or 60% of the box, beside a label column (the top label, the lit step as "k / n" in the accent, the bottom
 * label) spread top to bottom, the two centred together with a 2.5-grid gap. A linear sweep over the shot (devices.tsx
 * `useSweep`) lights one bar at a time (from the bottom for named layers, from the top otherwise), marked by a small accent tab
 * to its left. Named bars carry their label and dimension in mono. Each bar is drawn unlit outside its lit step, lit within it.
 */
function layerStackNodes(ctx: LayoutCtx, id: string, block: { count?: number; bottomLabel?: string; topLabel?: string; prompt?: string; layers?: Array<string | { label: string; dim?: string }> }, start: number, index: number, outer: { x: number; y: number; w: number; h: number }, duration: number, span: { from: number; to: number }): Node {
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
  const counterOf = (step: number) => (named.length > 0 ? step + 1 : litBar(step) + 1);
  const steps: Array<{ step: number; from: number; to: number }> = [];
  for (let f = span.from; f < span.to; f++) {
    const step = stepAt(f);
    const last = steps[steps.length - 1];
    if (last && last.step === step) last.to = f + 1;
    else steps.push({ step, from: f, to: f + 1 });
  }
  // The label column is as wide as its widest line at each step (`flex: none`), so a counter that gains a digit at 10 widens
  // it and moves the centred stack (P2.5d): the stack is drawn once per column width, each over the frames that width holds.
  const colW = (step: number) => Math.max(labelW(top), labelW(bottom), labelW(counterText(counterOf(step))));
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
        labelText(`${id}-s${st.from}-counter`, counterText(counterOf(st.step)), accent, itemTop(1)),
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

/** A TextReveal block's type, measured words and greedy flex-wrapped rows in a box (the stage's, by default), shared by its nodes and its height in a column. */
function textRevealLayout(ctx: LayoutCtx, block: { text: string; size?: "display" | "headline" | "subhead"; accentWord?: string }, box?: { x: number; y: number; w: number; h: number }) {
  const type = ctx.layout.type(block.size ?? "headline");
  const fs = type.fontSize;
  const em = parseFloat(type.letterSpacing) || 0;
  const font = sansId(type.fontWeight);
  const lineH = type.lineHeight * fs;
  const colGap = 0.28 * fs;
  const rowGap = 0.06 * fs;
  const rect = box ?? stageRect(ctx);
  const measure = (text: string) => ctx.width_({ text, font, size: fs, letterSpacing: em * fs });
  const words = parseHeadline(block.text, block.accentWord).map((t) => {
    const [, core, tail] = t.accent ? (/^(.*?)([^\p{L}\p{N}]*)$/u.exec(t.word) ?? ["", t.word, ""]) : ["", t.word, ""];
    return { ...t, core, tail, width: measure(t.word), coreWidth: t.accent ? measure(core) : 0 };
  });
  // Greedy flex wrap. Rows start at the block's left (TextReveal's `justify-content` is `flex-start`: no panel provides a
  // centred `AlignContext`), and the block, as wide as its widest content up to the stage, is centred in it (the panel's
  // `align-items: center`), so a headline that wraps starts at the stage's left edge.
  const rows: Array<{ items: typeof words; width: number }> = [];
  for (const w of words) {
    const row = rows[rows.length - 1];
    if (row && row.width + colGap + w.width <= rect.w) {
      row.items.push(w);
      row.width += colGap + w.width;
    } else rows.push({ items: [w], width: w.width });
  }
  const blockH = rows.length * lineH + (rows.length - 1) * rowGap;
  return { type, fs, em, font, lineH, colGap, rowGap, rect, words, rows, blockH };
}

/** Lays out a TextReveal block (centred in the stage or in `box`, or from `columnTop` in a column): per-word text nodes with their entrance, and the accent word's underline. */
function textRevealNodes(ctx: LayoutCtx, id: string, block: { text: string; size?: "display" | "headline" | "subhead"; accentWord?: string }, start: number, index: number, columnTop?: number, box?: { x: number; y: number; w: number; h: number }): Node[] {
  const { type, fs, em, font, lineH, colGap, rowGap, rect, words, rows, blockH } = textRevealLayout(ctx, block, box);
  const top = columnTop ?? rect.y + (rect.h - blockH) / 2;
  // The block's max-content width: every word on one row, summed exactly as a row's width is.
  const maxContent = words.reduce((sum, w, i) => (i === 0 ? w.width : sum + (colGap + w.width)), 0);
  const blockW = Math.min(maxContent, rect.w);
  // Written as the single-row centring always was, so a headline on one row is placed bit for bit as before.
  const blockX = rect.x + rect.w / 2 - blockW / 2;
  const base = start + frames(MS.stagger * index, ctx.fps);
  const enterFrames = frames(MS.enter, ctx.fps);
  const rise = ctx.layout.px(12);
  const nodes: Node[] = [];
  let wordIndex = 0;
  rows.forEach((row, r) => {
    let x = blockX;
    const y = top + r * (lineH + rowGap);
    for (const w of row.items) {
      const i = wordIndex++;
      const from = base + frames(MS.stagger * i, ctx.fps);
      const enter = (f: number) => progressAt(f, from, enterFrames);
      const tracks = [
        motionTrack("opacity", enter, from, from + enterFrames),
        motionTrack("y", (f) => (1 - enter(f)) * rise, from, from + enterFrames),
      ];
      const text = (suffix: string, s: string, dx: number, color: string): Node => ({
        kind: "text",
        id: `${id}-w${i}${suffix}`,
        text: s,
        font,
        color,
        align: "left",
        lineHeight: type.lineHeight,
        letterSpacing: em,
        tracks,
        placement: { [ctx.format]: { x: x + dx, y, w: ctx.width_({ text: s, font, size: fs, letterSpacing: em * fs }) + fs, h: lineH, fontSize: fs } },
      });
      if (!w.accent) nodes.push(text("", w.word, 0, ctx.tokens.ink));
      else {
        if (w.core) nodes.push(text("-core", w.core, 0, ctx.accent));
        if (w.tail) nodes.push(text("-tail", w.tail, w.coreWidth, ctx.tokens.ink));
        // The underline draws from the left once the word has landed (useProgress at 0.6 of the entrance).
        const drawFrom = base + frames(MS.stagger * i + MS.enter * 0.6, ctx.fps);
        const draw = (f: number) => progressAt(f, drawFrom, enterFrames);
        const h = ctx.layout.px(2);
        // The underline carries a `scaleX` transform, which is not a pure translation, so Blink rounds its paint offset to
        // whole pixels (it drops the subpixel accumulation): its box paints at the rounded layout position, not the
        // fractional one (measured 0.45 px lower than unsnapped at frames 45 and 60 of node-graph-flat). Its size stays exact.
        nodes.push({
          kind: "rect",
          id: `${id}-w${i}-underline`,
          fill: ctx.accent,
          radius: 0,
          tracks: [
            ...tracks,
            motionTrack("scaleX", draw, drawFrom, drawFrom + enterFrames),
            motionTrack("x", (f) => ((draw(f) - 1) * w.coreWidth) / 2, drawFrom, drawFrom + enterFrames),
          ],
          placement: { [ctx.format]: { x: blinkPixelSnap(x), y: blinkPixelSnap(y + lineH + 0.1 * fs - h), w: w.coreWidth, h } },
        });
      }
      x += w.width + colGap;
    }
  });
  return nodes;
}

/**
 * A text overlay's content (Film.tsx `OverlayText`, in the overlay's flex box): a headline TextReveal entering from the overlay's
 * first frame, or a caption-size label (`layout.label()` in `inkAt(0.8)`; a standalone subtitle cue is drawn as one), centred in
 * the box, centred on the overlay's point or sitting on the box's bottom at 90% of the height. A layout that was not measured
 * against Remotion (a caption that would wrap, a headline word wider than its box, a headline still entering when the end card
 * freezes the story) is refused.
 */
function overlayTextNodes(ctx: LayoutCtx, clip: Extract<NonNullable<Film["overlayClips"]>[number], { kind: "text" | "subtitle" }>, id: string, span: { from: number; to: number }, storyFrames: number): Node[] {
  const box = overlayTextBox(clip, ctx.width, ctx.height);
  const refuse = (why: string) => new NativeUnsupportedError([`overlay clip ${clip.id}: ${why}`]);
  if (!(box.w > 0)) throw refuse("its point leaves no room for its text inside the frame");
  if (clip.kind === "subtitle" || clip.payload.size === "caption") {
    const size = Number(ctx.layout.label().fontSize);
    const font = monoId(400);
    const text = clip.payload.text.toUpperCase();
    const w = ctx.width_({ text, font, size, letterSpacing: 0.14 * size });
    if (w > box.w) throw refuse(`a caption overlay about ${Math.round(w)} px wide would wrap in its ${Math.round(box.w)} px box, which is not measured against Remotion yet`);
    const lineH = blinkNormalLineHeight(ctx.metrics(font, size));
    const y = box.centred ? box.anchorY - lineH / 2 : box.anchorY - lineH;
    return [{
      kind: "text", id: `${id}-text`, text, font, color: hexAlpha(ctx.tokens.ink, 0.8), align: "left", lineHeight: lineH / size, letterSpacing: 0.14, tracks: [],
      placement: { [ctx.format]: { x: box.x + box.w / 2 - w / 2, y, w: w + size, h: lineH, fontSize: size } },
    }];
  }
  const block = { text: clip.payload.text, size: "headline" as const, accentWord: clip.payload.accentWord };
  const laid = textRevealLayout(ctx, block, { x: box.x, y: 0, w: box.w, h: 0 });
  if (laid.words.some((w) => w.width > box.w)) throw refuse("a headline word wider than its overlay box is not measured against Remotion yet");
  // Under the end card the story's last frame holds, entrance and all: an overlay still entering then is not drawn natively.
  const settled = span.from + frames(MS.stagger * (laid.words.length - 1) + MS.enter * 0.6, ctx.fps) + frames(MS.enter, ctx.fps);
  if (span.to > storyFrames && settled > storyFrames - 1) throw refuse("a headline overlay still entering when the end card freezes the story is not measured against Remotion yet");
  const top = box.centred ? box.anchorY - laid.blockH / 2 : box.anchorY - laid.blockH;
  return textRevealNodes(ctx, id, block, span.from, 0, top, { x: box.x, y: top, w: box.w, h: laid.blockH });
}

/** Formats a counter value as StatCounter does. */
function counterText(value: number, to: number, format: "plain" | "compact"): string {
  if (format === "compact") return compactNumber(value);
  return (to >= 1900 && to <= 2100) || format === "plain" ? String(value) : value.toLocaleString("en-US");
}

/** The height of a StatCounter (a number line, a one-grid gap and its label line), which depends on the format only. */
function statCounterHeight(ctx: LayoutCtx): number {
  const numSize = ctx.layout.type("headline").fontSize * 0.9;
  const labelSize = 16 * (ctx.format === "long" ? 1.4 : 1) * ctx.layout.k * 0.75;
  return ctx.metrics(monoId(700), numSize).height + ctx.layout.grid + ctx.metrics(monoId(400), labelSize).height;
}

/** Lays out a StatCounter block: one group per displayed value (number, suffix, label) inside the block's entrance. */
function statCounterNodes(ctx: LayoutCtx, id: string, block: { to: number; label: string; format: "plain" | "compact"; suffix?: string }, start: number, index: number, span: { from: number; to: number }, rect: { x: number; y: number; w: number; h: number }, columnTop?: number): Node {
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
  const blockH = numM.height + gap + labM.height;
  const top = columnTop ?? rect.y + (rect.h - blockH) / 2;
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

/**
 * The text cards of every shot with a panel: a `frame` shot's blocks (over a scrim band on a scene), an `inset` shot's panel and
 * its blocks, and an `anchor` shot's growing panel (anchorPanel), each visible while the shot is on screen.
 */
function textCards(ctx: LayoutCtx, timeline: TimedShot[], storyFrames: number, total: number): Node[] {
  const cards: Node[] = [];
  const rect = stageRect(ctx);
  const canvas = ctx.tokens.canvas;
  for (const t of timeline) {
    const shot: Shot = t.shot;
    const inset = shot.stage === "inset";
    const anchor = shot.stage === "anchor";
    const hero = isFootageHeroShot(shot);
    // A `frame` shot with no block draws nothing; an inset or anchored panel is a box of its own, drawn even when empty (Film.tsx).
    if (!hero && ((shot.stage !== "frame" && !inset && !anchor) || (shot.stage === "frame" && shot.blocks.length === 0))) continue;
    // The last shot stays on screen under the end card (Film.tsx freezes the story's last frame).
    const span = { from: t.from, to: t.to >= storyFrames ? total : Math.min(t.to, total) };
    if (span.to <= span.from) continue;
    const id = `card-${t.index}`;
    // P2.7 and P2.7c: a footage hero covers its whole panel (and so the shot's other blocks and the scene's text scrim).
    if (hero) {
      cards.push(...footageHeroGroups(ctx, id, timeline, t, span, storyFrames));
      continue;
    }
    // P2.4: an anchored panel grows, fades and clips its content frame by frame.
    if (anchor) {
      cards.push(anchorPanel(ctx, timeline, t, span, id));
      continue;
    }
    // A card printed onto a scene has a scrim band behind its type; a node-graph film's frame panel has none (Film.tsx).
    const children: Node[] = inset ? insetPanel(ctx, id) : ctx.film.scene ? [
      {
        kind: "rect", id: `${id}-scrim`, radius: 0, tracks: [],
        gradient: { stops: [
          { offset: 0, color: hexAlpha(canvas, 0) }, { offset: 0.26, color: hexAlpha(canvas, 0.86) },
          { offset: 0.74, color: hexAlpha(canvas, 0.86) }, { offset: 1, color: hexAlpha(canvas, 0) },
        ] },
        placement: { [ctx.format]: { x: rect.x, y: rect.y + rect.h / 2 - 0.21 * rect.h, w: rect.w, h: 0.42 * rect.h } },
      },
    ] : [];
    // Film.tsx draws a non-frame panel on a shot that is not a cut (and not the first) with its open and close fade, and its
    // content later, fading in on its own (P2.6b); a cut or the first shot is drawn still.
    const motion = inset && shot.move !== "cut" && t.index !== 0 ? insetMotion(ctx, timeline, t) : undefined;
    const contentStart = motion ? motion.contentStart : t.from;
    const content = panelBlocks(ctx, t, id, inset ? insetContentRect(ctx) : stageRect(ctx), contentStart, span, false);
    if (motion) children.push({ kind: "group", id: `${id}-content`, x: 0, y: 0, scale: 1, rotation: 0, tracks: [motion.contentTrack], children: content });
    else children.push(...content);
    cards.push({ kind: "group", id, visible: { fromFrame: span.from, toFrame: span.to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: motion ? [motion.panelTrack] : [], children });
  }
  return cards;
}

/**
 * A shot's blocks laid out in a panel's content box (`panel`): they stack in its centred flex column (Film.tsx: `gap` 2.5 grid,
 * `justify-content: center`), blocks of natural height keeping it, and a LayerStack, Plot, AttentionArcs, VectorSpace or ScaleBar
 * growing into what the others leave. A column taller than its panel overflows it both ways in Chrome: refused unless the panel
 * clips its content (`clipped`, an anchored panel), where the overflow is laid out as Chrome lays it out and the clip cuts it.
 */
function panelBlocks(ctx: LayoutCtx, t: TimedShot, id: string, panel: { x: number; y: number; w: number; h: number }, contentStart: number, span: { from: number; to: number }, clipped: boolean): Node[] {
  const shot = t.shot;
  const content: Node[] = [];
  const column = blockColumn(ctx, shot.blocks, panel);
  if (column.overflow && !clipped) throw new NativeUnsupportedError([`shot ${shot.id}: the ${shot.blocks.length} blocks of this shot are taller than the ${Math.round(panel.h)} px panel (Chrome overflows the column both ways, which is not drawn natively)`]);
  shot.blocks.forEach((block, i) => {
    const top = column.tops[i];
    const slot = { x: panel.x, y: top, w: panel.w, h: column.heights[i] };
    if (block.c === "TextReveal") content.push(...textRevealNodes(ctx, `${id}-b${i}`, block, contentStart, i, top, panel));
    else if (block.c === "AttentionArcs") content.push(attentionArcsNodes(ctx, `${id}-b${i}`, block, contentStart, i, slot, t.to - t.from, span));
    else if (block.c === "ScaleBar") content.push(scaleBarNodes(ctx, `${id}-b${i}`, block, contentStart, i, slot, t.to - t.from, span));
    else if (block.c === "Plot") content.push(plotNodes(ctx, `${id}-b${i}`, block, contentStart, i, slot, span));
    else if (block.c === "LayerStack") content.push(layerStackNodes(ctx, `${id}-b${i}`, block, contentStart, i, slot, t.to - t.from, span));
    else if (block.c === "VectorSpace") content.push(vectorSpaceNodes(ctx, `${id}-b${i}`, block, contentStart, i, slot, t.to - t.from, span));
    else if (block.c === "Body") content.push(bodyNodes(ctx, `${id}-b${i}`, block, contentStart, i, top, panel));
    else if (isSimpleBlock(block)) {
      const size = simpleBlockLayout(ctx, block, panel.w);
      if (size.tooWide) throw new NativeUnsupportedError([`shot ${shot.id}: ${size.tooWide}`]);
      const node = simpleBlockNode(ctx, `${id}-b${i}`, block, { start: contentStart, index: i, span }, panel, top);
      if (node) content.push(node);
    } else if (block.c === "MatrixGrid") {
      // A MatrixGrid is one flex row (the "A", the grid, its labels) of its natural size.
      const L = matrixGridLayout(ctx, block);
      if (L.width > panel.w || L.height > panel.h) throw new NativeUnsupportedError([`shot ${shot.id}: a MatrixGrid ${Math.round(L.width)} x ${Math.round(L.height)} px does not fit the ${Math.round(panel.w)} x ${Math.round(panel.h)} px panel (Chrome shrinks or clips it, which is not drawn natively)`]);
      content.push(matrixGridNode(ctx, `${id}-b${i}`, block, { start: contentStart, index: i, duration: t.to - t.from, span }, panel, top));
    } else if (block.c === "Distribution") {
      // A Distribution is a block-level column of its natural height.
      const noteRefusal = distributionNoteRefusal(ctx, block, panel.w);
      if (noteRefusal) throw new NativeUnsupportedError([`shot ${shot.id}: ${noteRefusal}`]);
      const height = distributionHeight(ctx, block, panel.w);
      if (height > panel.h) throw new NativeUnsupportedError([`shot ${shot.id}: a Distribution ${Math.round(height)} px tall does not fit the ${Math.round(panel.h)} px panel (Chrome clips it, which is not drawn natively)`]);
      content.push(distributionNode(ctx, `${id}-b${i}`, block, { start: contentStart, index: i, duration: t.to - t.from, span }, panel, top));
    } else if (block.c === "Math") content.push(mathNodes(ctx, `${id}-b${i}`, block, contentStart, i, top, panel));
    else if (block.c === "TokenStrip") content.push(tokenStripNodes(ctx, `${id}-b${i}`, block, contentStart, i, top, panel, t.to - t.from, span));
    else if (block.c === "StatCounter") content.push(statCounterNodes(ctx, `${id}-b${i}`, block, contentStart, i, span, panel, top));
  });
  return content;
}

/** Whether two panel boxes are the same box. */
function sameBox(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/**
 * An `anchor` shot's panel (Film.tsx `Stage`, P2.4): the box src/dl/stagePanel.ts gives it at each frame, painted as Chrome paints
 * it (its drop shadow, surface fill and hairline border in Blink's snapped border box, emitPanel.ts) with a scene film's text scrim
 * and the shot's blocks laid out in its content box (5 grid inside the border), all clipped to its padding box (`overflow:
 * hidden`). Off a cut the panel grows from its seed over the camera move and shrinks back over the shot's last 420 ms, and its
 * content fades in over the move's last 45%, so the frames are cut into runs over which the box and the content's fade hold
 * (frame by frame while it moves, one run while it stands), each run one group whose blocks are laid out in that run's box. The
 * panel's opacity (`min(1, 1.4 * open) * (1 - close)`) is one track on the whole panel, which composites as one layer, as CSS
 * opacity does. Past the shot's last frame (the last shot, held under the end card) the panel stays as Film.tsx froze it.
 */
function anchorPanel(ctx: LayoutCtx, timeline: TimedShot[], t: TimedShot, span: { from: number; to: number }, id: string): Node {
  const shot = t.shot;
  const theme = BACKGROUND_THEMES[ctx.film.theme?.background ?? "paper-white"] ?? BACKGROUND_THEMES["paper-white"];
  const radius = ctx.layout.radius.card;
  const at = (f: number) => stagePanelAt(ctx.film, timeline, t, Math.min(f, t.to - 1), panelFrame(ctx));
  const runs: Array<{ from: number; to: number; panel: StagePanel }> = [];
  for (let f = span.from; f < span.to; f++) {
    const panel = at(f);
    const last = runs[runs.length - 1];
    if (last && sameBox(last.panel.rect, panel.rect) && last.panel.contentIn === panel.contentIn) last.to = f + 1;
    else runs.push({ from: f, to: f + 1, panel });
  }
  const contentStart = at(t.from).contentStart;
  const children: Node[] = runs.map((run, k): Node => {
    const rid = runs.length === 1 ? `${id}-panel` : `${id}-p${k}`;
    const border = panelBorderBox(run.panel.rect);
    const shadow = panelShadow(`${rid}-shadow`, border, radius);
    ctx.extras.assets.push(shadow.asset);
    ctx.extras.files.push(shadow.file);
    // Film.tsx's text scrim sits under the type of a scene film's panel; the content is drawn once it starts fading in.
    const inner: Node[] = ctx.film.scene && shot.blocks.length > 0 ? [panelScrim(`${rid}-scrim`, run.panel.rect, ctx.tokens.canvas, ctx.format)] : [];
    if (run.panel.contentIn > 0 && shot.blocks.length > 0) {
      const content = panelBlocks(ctx, t, rid, panelContentBox(run.panel.rect, "anchor", ctx.layout.grid), contentStart, span, true);
      if (run.panel.contentIn < 1) inner.push({ kind: "group", id: `${rid}-content`, opacity: run.panel.contentIn, x: 0, y: 0, scale: 1, rotation: 0, tracks: [], children: content });
      else inner.push(...content);
    }
    const clip: Node[] = inner.length ? [{ kind: "group", id: `${rid}-clip`, x: 0, y: 0, scale: 1, rotation: 0, tracks: [], clip: { [ctx.format]: panelClipBox(border) }, children: inner }] : [];
    return { kind: "group", id: rid, visible: { fromFrame: run.from, toFrame: run.to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [], children: [shadow.node, ...panelFace(rid, border, radius, theme, ctx.format), ...clip] };
  });
  const fades = runs.some((run) => run.panel.opacity !== 1);
  return { kind: "group", id, visible: { fromFrame: span.from, toFrame: span.to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: fades ? [motionTrack("opacity", (f) => at(f).opacity, span.from, span.to - 1)] : [], children };
}

/**
 * A footage hero's shot as overlay groups. On a `frame` stage the hero fills the frame (P2.7): one group, as before. On an `anchor`
 * stage (P2.7c) it fills Film.tsx's panel (`heroPanelAt`), which clips it (`overflow: hidden`) and fades it open and closed off a
 * cut. The frames are cut into runs over which the panel's box holds (the panel grows frame by frame over its open, holds the
 * whole frame, and shrinks frame by frame over its close), each run one group, the panel's opacity as a track over the run, and
 * clipped to the panel's pixel-snapped box by a `/12` group clip unless that box is the whole frame.
 */
function footageHeroGroups(ctx: LayoutCtx, id: string, timeline: TimedShot[], t: TimedShot, span: { from: number; to: number }, storyFrames: number): Node[] {
  const { width, height } = ctx;
  const visible = (from: number, to: number) => ({ fromFrame: from, toFrame: to });
  if (t.shot.stage === "frame") {
    return [{ kind: "group", id, visible: visible(span.from, span.to), x: 0, y: 0, scale: 1, rotation: 0, tracks: [], children: footageHeroNodes(ctx, id, t, span, storyFrames, { x: 0, y: 0, w: width, h: height }) }];
  }
  const panelAt = (f: number) => heroPanelAt(ctx.film, timeline, t, f, { width, height });
  const runs: Array<{ from: number; to: number; rect: PanelRect }> = [];
  for (let f = span.from; f < span.to; f++) {
    const rect = panelAt(f).rect;
    const last = runs[runs.length - 1];
    if (last && last.rect.x === rect.x && last.rect.y === rect.y && last.rect.w === rect.w && last.rect.h === rect.h) last.to = f + 1;
    else runs.push({ from: f, to: f + 1, rect });
  }
  return runs.map((run, k) => {
    const gid = runs.length === 1 ? id : `${id}-p${k}`;
    const opacities = Array.from({ length: run.to - run.from }, (_, i) => panelAt(run.from + i).opacity);
    const fading = opacities.some((o) => o !== 1);
    // One frame's panel holds one opacity; a longer run carries the panel's fade as a per-frame track.
    const fade = !fading ? {} : run.to - run.from === 1 ? { opacity: opacities[0] } : { tracks: [motionTrack("opacity", (f) => panelAt(Math.min(f, run.to - 1)).opacity, run.from, run.to - 1)] };
    const clip = snappedPanelRect(run.rect);
    const whole = clip.x <= 0 && clip.y <= 0 && clip.x + clip.w >= width && clip.y + clip.h >= height;
    return {
      kind: "group" as const, id: gid, visible: visible(run.from, run.to), x: 0, y: 0, scale: 1, rotation: 0, tracks: [],
      ...fade,
      ...(whole ? {} : { clip: { [ctx.format]: clip } }),
      children: footageHeroNodes(ctx, gid, t, run, storyFrames, run.rect),
    };
  });
}

/**
 * The full-screen footage hero (devices.tsx AnalogyInset with `fullScreenHero` and a video `src`) filling its panel (`panel`,
 * render pixels: the whole frame on a `frame` stage): the canvas colour over the panel's snapped box, the clip's frame at
 * Blink's `object-fit: cover` rect in the panel (`object-position: 50% 45%`, pixel-snapped) as a video node whose frames track
 * is the frame `<OffthreadVideo>` shows (its Sequence starts with the shot; through the end card the story's last frame holds),
 * and `getFullScreenHeroLayout`'s scrim over the panel and caption from the panel's corner: the uppercase mono label with its
 * text shadow, placed against the burned-in caption card of the shot (nativeSupport refuses a hero whose caption card could
 * change sides inside the shot).
 */
function footageHeroNodes(ctx: LayoutCtx, id: string, t: TimedShot, span: { from: number; to: number }, storyFrames: number, panel: PanelRect): Node[] {
  const hero = heroBlockOf(t.shot)!;
  if (!ctx.probeFootage) throw new Error(`shot ${t.shot.id} plays footage, and the emitter was given no way to read it`);
  const src = hero.src!;
  const probe = ctx.probeFootage(src);
  const assetId = `video-${probe.sha256.slice(0, 16)}`;
  if (!ctx.extras.assets.some((a) => a.id === assetId)) {
    ctx.extras.assets.push(footageAsset(assetId, probe, src));
    ctx.extras.files.push({ path: footagePackagePath(probe.sha256, src), from: ctx.resolvePath(src) });
  }
  const { width, height, layout } = ctx;
  const canvas = ctx.tokens.canvas;
  const full = { [ctx.format]: snappedPanelRect(panel) };
  const storyLast = Math.max(0, storyFrames - 1);
  const frames = linearKeyframes((f) => sourceFrameAt(probe, Math.min(f, storyLast) - t.from, ctx.fps), span.from, span.to - 1);
  const size = Number(layout.label(14).fontSize);
  const captions = ctx.film.subtitles !== false && ctx.film.captions !== "off";
  const heroLayout = getFullScreenHeroLayout({
    ...layout,
    labelHeight: size * 1.6,
    captionRect: captions ? captionCardRect(ctx.format, width, height, resolveCaptionPlacement(ctx.film, ctx.format, t.shot.id)) : undefined,
  });
  const nodes: Node[] = [
    { kind: "rect", id: `${id}-ground`, fill: canvas, radius: 0, tracks: [], placement: full },
    { kind: "video", id: `${id}-video`, asset: assetId, frames, tracks: [], placement: { [ctx.format]: heroMediaRect(panel.w, panel.h, probe.width, probe.height, panel.x, panel.y) } },
    {
      // `heroScrimGradient` writes each stop at a whole percent.
      kind: "rect", id: `${id}-scrim`, radius: 0, tracks: [],
      gradient: { stops: heroLayout.scrimStops.map((s) => ({ offset: Math.round(s.offset * 100) / 100, color: hexAlpha(canvas, s.alpha) })) },
      placement: full,
    },
  ];
  if (hero.caption) {
    const font = monoId(400);
    const lineH = blinkNormalLineHeight(ctx.metrics(font, size));
    const text = hero.caption.toUpperCase();
    const top = heroLayout.caption.top ?? layout.margin.top;
    nodes.push({
      kind: "text", id: `${id}-caption`, text, font, color: hexAlpha(ctx.tokens.ink, 0.72), align: "left", lineHeight: lineH / size, letterSpacing: 0.14, tracks: [],
      shadow: { dx: 0, dy: layout.px(2), blur: layout.px(12), color: hexAlpha(canvas, 0.9) },
      placement: { [ctx.format]: { x: panel.x + heroLayout.caption.left, y: panel.y + top, w: ctx.width_({ text, font, size, letterSpacing: 0.14 * size }) + size, h: lineH, fontSize: size } },
    });
  }
  return nodes;
}

/** The Render IR image asset id of a picture asset. */
const imageAssetId = (assetId: string) => `img-${assetId}`;

/** Where a picture is staged inside the render package: by its pinned sha256, so a picture used twice is copied once. */
export const picturePackagePath = (sha256: string) => `pictures/${sha256}.png`;

/** The scene's stage nodes: background then props (or the `assets` given, for one plane of a Three film), each with its element tracks frozen after `lastFrame`. */
function stageNodes(scene: Scene, svgIds: Record<string, string[]>, lastFrame: number, assets = [scene.background, ...scene.props].filter(Boolean) as EnvironmentAsset[]): Node[] {
  const needsDense = assets.some((a) => (a.tracks ?? []).some((t) => t.keyframes.length > 0));
  // Asset-level tracks are Catmull-Rom curves the IR has no ease for: take them from the compiler, per frame.
  const compiled = needsDense ? compileScene(scene, { clockMs: 0, assetElementIds: svgIds }) : null;
  return assets.map((asset) => {
    const tracks = [];
    if (compiled) {
      const entity = (f: number) => compiled.frames[Math.min(f, lastFrame)].entities.find((e) => e.entityId === asset.assetId)!.transform;
      for (const [property, key] of [["x", "x"], ["y", "y"], ["scale", "scale"], ["rotation", "rotation"], ["opacity", "opacity"]] as const) {
        if ((asset.tracks ?? []).some((t) => t.trackId === key && t.keyframes.length > 0)) {
          tracks.push({ property, keyframes: linearKeyframes((f) => entity(f)[key], 0, lastFrame) });
        }
      }
    }
    if (asset.raster) {
      // A picture: the same placement and clips as an svg node, on its one element, drawn into its pixel box.
      return {
        kind: "image" as const,
        id: `asset-${asset.assetId}`,
        asset: imageAssetId(asset.assetId),
        x: asset.position.x,
        y: asset.position.y,
        scale: asset.scale ?? 1,
        rotation: asset.rotation ?? 0,
        ...(asset.opacity !== undefined && asset.opacity !== 1 ? { opacity: asset.opacity } : {}),
        layer: asset.layer ?? Math.round(asset.position.y),
        width: asset.raster.width,
        height: asset.raster.height,
        element: rasterElementIds(asset)[0],
        tracks,
        elementTracks: elementTracks(asset, lastFrame),
      };
    }
    return {
      kind: "svg" as const,
      id: `asset-${asset.assetId}`,
      asset: `svg-${asset.assetId}`,
      x: asset.position.x,
      y: asset.position.y,
      scale: asset.scale ?? 1,
      rotation: asset.rotation ?? 0,
      ...(asset.opacity !== undefined && asset.opacity !== 1 ? { opacity: asset.opacity } : {}),
      layer: asset.layer ?? Math.round(asset.position.y),
      tracks,
      elementTracks: elementTracks(asset, lastFrame),
    };
  });
}

/**
 * The stage of a Three film, as SceneStage draws it: the ground plane (the background and `plane: "background"`
 * props), the Three stage, then the foreground plane (`plane: "foreground"` props over a transparent background).
 * Props with no plane are not drawn on a Three film. The renderer draws stage siblings of equal layer in document
 * order, and groups and the stage3d node count as layer 0, so the planes keep this order.
 */
function threeStageNodes(scene: Scene, svgIds: Record<string, string[]>, lastFrame: number, stage3d: EmittedStage3d): Node[] {
  const group = (id: string, children: Node[]): Node => ({ kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0, tracks: [], children });
  const ground = [scene.background, ...scene.props.filter((p) => p.plane === "background")].filter(Boolean) as EnvironmentAsset[];
  const foreground = scene.props.filter((p) => p.plane === "foreground");
  return [
    group("ground-plane", stageNodes(scene, svgIds, lastFrame, ground)),
    stage3d.node,
    ...(foreground.length ? [group("foreground-plane", stageNodes(scene, svgIds, lastFrame, foreground))] : []),
  ];
}

/** Whether a scene places any picture (raster asset), which makes its document `aideos.render/3`. */
function hasPictures(scene: Scene): boolean {
  return [scene.background, ...scene.props].some((a) => a?.raster !== undefined);
}

/** The film's scene. The native renderer emits scene films only, and nativeSupport refuses the rest before any emit. */
function sceneOf(film: Film): Scene {
  if (!film.scene) throw new Error(`film "${film.id}" has no scene; the native renderer emits scene films only`);
  return film.scene;
}

/** Emits the overlay and stage for one format, given a text measurer callback pair and, for a Three film, its emitted stage. */
function build(input: EmitInput, width_: LayoutCtx["width_"], metrics: LayoutCtx["metrics"], stage3d?: EmittedStage3d): Built {
  const { film, format } = input;
  const scene = film.scene;
  const { width, height } = FORMAT_SIZE[format];
  const theme = BACKGROUND_THEMES[film.theme?.background ?? "paper-white"] ?? BACKGROUND_THEMES["paper-white"];
  const tokens = tokensFor(theme);
  const layout = layoutFor(width, height, theme);
  const accent = rgbHex(film.accent ?? PALETTE.accent);
  const fps = film.fps;
  const timeline = buildTimeline(film);
  const delivery = deliveryTimeline(film, format, { timeline });
  const total = delivery.totalFrames;
  const storyFrames = delivery.storyFrames;
  const card = delivery.card;
  // Through the end card the story holds its last frame.
  const storyLast = Math.max(0, storyFrames - 1);
  const frozen = (f: number) => Math.min(f, storyLast);
  // The end card's slow push (Film.tsx `holdScale`), which scales everything under it about the frame centre.
  const holdScale = (f: number) => (card && f >= card.from ? 1 + 0.01 * Math.min(1, (f - card.from) / Math.max(1, card.durationInFrames)) : 1);
  const ctx: LayoutCtx = { film, format, width, height, layout, tokens: { ...tokens, ink: rgbHex(tokens.ink), muted: rgbHex(tokens.muted), canvas: rgbHex(tokens.canvas) } as LayoutCtx["tokens"], accent, fps, width_, metrics, extras: { assets: [], files: [] }, probeFootage: input.probeFootage, resolvePath: input.resolvePath };

  // The whole picture scales about the frame centre: a held shot's drift and the end card's slow push.
  const frameScale = (f: number) => {
    const ff = frozen(f);
    const current = shotAt(timeline, ff);
    // A film or shot that opted into the camera's own hold push-in does not also drift (Film.tsx `cameraPush`).
    const cameraPush = scene ? Boolean(scene.camera?.holdPush) : Boolean(current.shot.holdPush);
    const progress = Math.max(0, Math.min(1, (ff - current.from) / Math.max(1, current.durationInFrames)));
    // Film.tsx never drifts a Three film: the stage camera owns all of its framing.
    const drift = current.shot.drift && !cameraPush && !stage3d ? 1 + (DRIFT - 1) * progress : 1;
    return holdScale(f) * drift;
  };

  const last = total - 1;
  const fonts: Asset[] = [
    ...SANS_WEIGHTS.map((w): Asset => ({ kind: "font", id: sansId(w), path: "fonts/Geist-latin.ttf", family: "Geist", weight: w })),
    ...MONO_WEIGHTS.map((w): Asset => ({ kind: "font", id: monoId(w), path: "fonts/JetBrainsMono-latin.ttf", family: "JetBrains Mono", weight: w })),
    ...(usesSerif(input) ? [{ kind: "font", id: SERIF_FONT_ID, path: "fonts/SourceSerif4-Italic-latin.ttf", family: SERIF, weight: 400 } as Asset] : []),
  ];
  const stagePart = scene
    ? sceneStagePart(input, scene, frozen, storyLast, last, frameScale, fonts, stage3d)
    : nodeGraphStagePart({ film, timeline, width, height, fps, accent, muted: ctx.tokens.muted, canvasColor: canvasBehindGraph(theme, ctx.tokens.canvas), frozen, frameScale, last, fonts,
      measure: width_, metrics, fontId: (family, weight) => (family === "sans" ? sansId(weight) : monoId(weight)) });

  const overlay: Node[] = [];
  const cards = textCards(ctx, timeline, storyFrames, total);
  if (cards.length) {
    const s = frameScale;
    overlay.push({
      kind: "group", id: "story-overlay", x: 0, y: 0, scale: 1, rotation: 0,
      tracks: [
        { property: "scale", keyframes: linearKeyframes(s, 0, last) },
        { property: "x", keyframes: linearKeyframes((f) => (width / 2) * (1 - s(f)), 0, last) },
        { property: "y", keyframes: linearKeyframes((f) => (height / 2) * (1 - s(f)), 0, last) },
      ],
      children: cards,
    });
  }

  // The editor's overlay clips (Film.tsx `OverlayLayer`), over the stage and its cards, under the rail, the end card and the captions.
  if (film.overlayClips?.length && !input.probeImage) throw new Error("the film has overlay clips, and the emitter was given no way to read their images");
  const overlayClips = film.overlayClips?.length
    ? overlayClipLayer({
      film, format, width, height, fps, storyFrames, totalFrames: total, holdScale, probe: input.probeImage!, resolvePath: input.resolvePath,
      refuse: (reasons) => new NativeUnsupportedError(reasons),
      text: (clip, id, span) => overlayTextNodes(ctx, clip, id, span, storyFrames),
    })
    : null;
  if (overlayClips) {
    overlay.push(overlayClips.node);
    ctx.extras.assets.push(...overlayClips.assets);
    ctx.extras.files.push(...overlayClips.files);
  }

  // The chapter rail (Film.tsx `Rail`), until the end card; left out, like Film.tsx leaves it out, when `showRail` is false.
  if (input.showRail ?? film.production?.chapterRail !== "off") {
    const railSize = 16 * (format === "long" ? 1.4 : 1) * layout.k * 0.75;
    const railFont = monoId(400);
    const railLine = metrics(railFont, railSize).height;
    const barH = layout.px(format === "long" ? 2 : 3);
    const railH = railLine + layout.grid * 1.5 + barH;
    const railBottom = format === "reel" ? layout.margin.bottom * 0.55 : layout.margin.bottom * 0.5;
    const chapters = railChapters(film, timeline, storyFrames);
    overlay.push({
      kind: "rail",
      id: "rail",
      ...(card ? { visible: { fromFrame: 0, toFrame: card.from } } : {}),
      font: railFont,
      ink: ctx.tokens.ink,
      labelColor: ctx.tokens.muted,
      accent,
      trackColor: cssColor(tokens.rule()),
      scrim: ctx.tokens.canvas,
      chapters,
      progressFrames: storyFrames,
      placement: { [format]: { x: layout.margin.left, y: height - railBottom - railH, w: width - layout.margin.left - layout.margin.right, h: railH, fontSize: railSize, scrimHeight: layout.margin.bottom * 0.5 + layout.px(120) } },
    });
  }

  // The compulsory end card over the held stage.
  if (card) {
    const copy = DELIVERY_CONFIG.endCard;
    const handle = (input.endCardHandle ?? copy.handle).trim();
    const geo = getEndCardLayout({ format, width, height, hasHandle: handle.length > 0, headline: copy.headline });
    overlay.push({
      kind: "endCard",
      id: "end-card",
      visible: { fromFrame: card.from, toFrame: total },
      sansFont: sansId(500),
      monoFont: monoId(400),
      chipFont: monoId(700),
      fill: accent,
      ink: ctx.tokens.ink,
      dim: hexAlpha(ctx.tokens.canvas, 0.55),
      surface: rgbHex(theme.surface),
      hairline: cssColor(theme.hairline),
      muted: ctx.tokens.muted,
      copy: { label: copy.label, headline: copy.headline, likeLabel: copy.like, subscribeLabel: copy.subscribe, handle: handle || " " },
      pressFrame: subscribePressFrame(card, delivery.cardWords, copy.subscribe, fps),
      layout: { [format]: { card: geo.card, scale: geo.scale, padX: geo.padX, padY: geo.padY, gap: geo.gap, radius: geo.radius, type: geo.type, chip: geo.chip } },
    });
  }

  // Burned-in kinetic captions (Film.tsx draws KineticSubtitles after the rail and the end card).
  const captions = captionsNode(film, format, timeline, delivery.cardWords, accent, total);
  if (captions) overlay.push(captions);

  // The hairline at the very edge of the frame (Film.tsx's inset 1px box shadow).
  overlay.push({
    kind: "rect", id: "edge-hairline", radius: 0, tracks: [],
    stroke: { color: cssColor(theme.hairline), width: 1 },
    placement: { [format]: { x: 0.5, y: 0.5, w: width - 1, h: height - 1 } },
  });

  // The theme texture under a node-graph canvas (Film.tsx draws it under the stage, pushed with it by the end card but not
  // drifted), in the `/7` underlay. A 2D scene and a Three stage cover it with their ground plane's opaque theme canvas, so
  // neither draws it.
  const texture = film.videoClips?.length || film.scene ? null : themeTexture(theme, width, height, holdScale, last);

  // P2.7b: imported video clips (Film.tsx `ImportedVideoLayer`) lie under the stage, and a 2D scene's SceneView paints its
  // opaque canvas over the whole frame, so their pictures never show (nativeSupport refuses them under any other stage); their
  // sound plays all the same and is mixed below.
  if ((film.videoClips?.length || timeline.some((t) => isFootageHeroShot(t.shot))) && !input.probeFootage) throw new Error("the film plays footage, and the emitter was given no way to read it");

  const audio = resolveAudio(film, delivery, input.probeFootage);
  // A device drawn as its own SVG in a card puts an svg node in the overlay, which `/8` allows (a strict superset of `/7`);
  // footage puts a video node there, which `/9` adds (a strict superset of `/8`).
  const footage = ctx.extras.assets.some((a) => a.kind === "video");
  const overlaySvg = ctx.extras.assets.length > 0;
  // An image overlay puts an image node in the overlay, which `/11` adds (a strict superset of `/10`).
  const overlayImage = overlayClips !== null;
  // A footage hero in an inset or anchored panel is clipped to it by a group clip, which `/12` adds (a strict superset of `/11`).
  const clipped = hasGroupClip(overlay);
  // A lit Three stage carries the stage3d node's `lit` look, which `/13` adds (a strict superset of `/12`).
  const lit = stagePart.stage.some((n) => n.kind === "stage3d" && n.lit !== undefined);
  const ir: RenderIr = {
    schema: lit ? RENDER_IR_VERSION_13 : clipped ? RENDER_IR_VERSION_12 : overlayImage ? RENDER_IR_VERSION_11 : stagePart.schema === RENDER_IR_VERSION_10 ? RENDER_IR_VERSION_10 : footage ? RENDER_IR_VERSION_9 : overlaySvg ? RENDER_IR_VERSION_8 : texture ? RENDER_IR_VERSION_7 : stagePart.schema,
    film: { id: film.id, fps, durationFrames: total },
    scene: stagePart.sceneSize,
    formats: { [format]: { width, height } },
    background: ctx.tokens.canvas,
    assets: [...stagePart.assets, ...(texture ? [texture.asset] : []), ...ctx.extras.assets, ...audio.assets],
    camera: stagePart.camera,
    // `/7` to `/10` documents always carry the underlay list (empty when there is no texture).
    ...(texture ? { underlay: [texture.node] } : overlaySvg || lit || stagePart.schema === RENDER_IR_VERSION_10 ? { underlay: [] } : {}),
    stage: stagePart.stage,
    overlay,
    audio: audio.clips,
  };
  return { ir, files: [...stagePart.files, ...(texture ? [texture.file] : []), ...ctx.extras.files] };
}

/** Whether any group in a node tree clips its children (a `/12` group clip). */
function hasGroupClip(nodes: Node[]): boolean {
  return nodes.some((n) => n.kind === "group" && (n.clip !== undefined || hasGroupClip(n.children)));
}

/** One build of a document, with the generated package files its stage needs (a node-graph film's canvas artwork). */
interface Built {
  ir: RenderIr;
  files: PackageFile[];
}

/** The part of a document that depends on what the film's canvas is: its version, scene size, assets, camera and stage. */
interface StagePart {
  schema: RenderIr["schema"];
  sceneSize: { width: number; height: number };
  assets: Asset[];
  camera: NonNullable<RenderIr["camera"]>;
  stage: Node[];
  files: PackageFile[];
}

/** The stage of a scene film: its SVG artwork and pictures (or Three stage) under the scene's compiled camera. */
function sceneStagePart(input: EmitInput, scene: Scene, frozen: (f: number) => number, storyLast: number, last: number, frameScale: (f: number) => number, fonts: Asset[], stage3d?: EmittedStage3d): StagePart {
  const { format } = input;
  const { width, height } = FORMAT_SIZE[format];
  const fps = input.film.fps;
  // The scene holds its own last frame.
  const sceneLast = Math.min(storyLast, scene.durationFrames - 1);
  const svgIds: Record<string, string[]> = {};
  const assets: Asset[] = [];
  for (const a of [scene.background, ...scene.props].filter(Boolean) as EnvironmentAsset[]) {
    if (a.raster) {
      svgIds[a.assetId] = rasterElementIds(a);
      assets.push({ kind: "image", id: imageAssetId(a.assetId), path: picturePackagePath(a.raster.sha256), sha256: a.raster.sha256, width: a.raster.width, height: a.raster.height });
      continue;
    }
    const source = a.svgSource ? input.svgSources[a.svgSource] : undefined;
    if (source === undefined) throw new NativeUnsupportedError([`asset ${a.assetId} has no SVG source`]);
    svgIds[a.assetId] = collectSvgElementIds(parseSvgDocument(source));
    assets.push({ kind: "svg", id: `svg-${a.assetId}`, path: `visuals/${a.assetId}.svg`, elementIds: svgIds[a.assetId] });
  }
  // Validates each timeline exactly as the compiler does (unknown targets, overlaps), without compiling frames.
  for (const a of [scene.background, ...scene.props].filter(Boolean) as EnvironmentAsset[]) {
    const errors = a.animation ? validateSvgTimeline(a.animation, { durationFrames: scene.durationFrames, availableElementIds: svgIds[a.assetId] }) : [];
    if (errors.length) throw new Error(`asset ${a.assetId}: ${errors.map((e) => `[${e.clipId}] ${e.message}`).join("; ")}`);
  }

  const cam = compileCameraTrack(scene.camera, scene.durationFrames, scene.sceneSize, fps);
  const camAt = (f: number) => adjustStageCameraForFormat(cam[Math.min(frozen(f), sceneLast)], width, height, scene.sceneSize);
  const camera = {
    centerX: linearKeyframes((f) => camAt(f).center.x, 0, last),
    centerY: linearKeyframes((f) => camAt(f).center.y, 0, last),
    zoom: linearKeyframes((f) => camAt(f).zoom * frameScale(f), 0, last),
    rotation: linearKeyframes((f) => camAt(f).rotation, 0, last),
  };
  return {
    // A film with a picture is `/3`; else a film with a Three stage is `/2`; any other film stays `/1`, byte for byte what it was before `/2` existed.
    schema: hasPictures(scene) ? RENDER_IR_VERSION_3 : stage3d ? RENDER_IR_VERSION_2 : RENDER_IR_VERSION,
    sceneSize: { width: scene.sceneSize.w, height: scene.sceneSize.h },
    assets: [...assets, ...fonts, ...(stage3d ? [stage3d.mesh] : [])],
    camera,
    stage: stage3d ? threeStageNodes(scene, svgIds, sceneLast, stage3d) : stageNodes(scene, svgIds, sceneLast),
    files: [],
  };
}

/** The stage of a node-graph film (P2.2b): its canvas as one generated SVG asset under the flat camera, as `/5` (colour and dash offset tracks). */
function nodeGraphStagePart(input: Parameters<typeof emitNodeGraphCanvas>[0] & { fonts: Asset[] }): StagePart {
  const canvas = emitNodeGraphCanvas(input);
  return {
    // A camera angle other than flat needs the projection `/10` adds.
    schema: canvas.projection ? RENDER_IR_VERSION_10 : RENDER_IR_VERSION_5,
    // The scene is the size of the format, so the camera's cover fit is 1 and its zoom is the canvas's pixels per unit.
    sceneSize: { width: input.width, height: input.height },
    assets: [{ kind: "svg", id: "svg-canvas", path: "visuals/canvas.svg", elementIds: canvas.elementIds }, ...input.fonts],
    camera: canvas.camera,
    stage: [{
      kind: "svg", id: "canvas", asset: "svg-canvas", x: 0, y: 0, scale: 1, rotation: 0, layer: 0,
      tracks: [{ property: "opacity", keyframes: canvas.opacity }],
      elementTracks: canvas.elementTracks,
      colorTracks: canvas.colorTracks,
      ...(canvas.projection ? { projection: canvas.projection } : {}),
    }],
    files: [{ path: "visuals/canvas.svg", text: canvas.svg }],
  };
}

/**
 * The Geist weight the Remotion render actually draws the captions in: KineticSubtitles asks for 700, but
 * `tokens.ts` loads Geist at 300 to 600 only, so the browser falls back to the heaviest loaded face (600).
 * The native renderer matches what the Remotion render shows, so parity holds; loading 700 in `tokens.ts`
 * would change that render and is a separate decision.
 */
const CAPTION_FONT_WEIGHT = 600;

/**
 * The kinetic captions node (Film.tsx's `KineticSubtitles`): the spoken words plus the end card's line, the white,
 * accent and card colours the component defaults to, and the owner-resolved placement as one span per shot where
 * the resolved placement changes (it is read at a phrase's first word, as `captionPlacementAt` does). Null when
 * the film has captions off or no words. Line breaking and the card are the native evaluator's job.
 */
function captionsNode(film: Film, format: NativeFormat, timeline: TimedShot[], cardWords: CardWord[], accent: string, total: number): Node | null {
  if (film.subtitles === false || film.captions === "off") return null;
  const words = [...captionWordsForFilm(film), ...cardWords].filter((w) => w.startFrame < total).map((w) => ({ text: w.text, startFrame: w.startFrame, endFrame: Math.min(total, w.endFrame) }));
  if (words.length === 0) return null;
  const { width, height } = FORMAT_SIZE[format];
  const spans: Array<{ fromFrame: number; x: number; y: number; w?: number }> = [];
  for (const t of timeline) {
    const p = resolveCaptionPlacement(film, format, t.shot.id);
    const prev = spans[spans.length - 1];
    if (prev && prev.x === p.x && prev.y === p.y && prev.w === p.w) continue;
    if (t.from >= total) break;
    spans.push({ fromFrame: t.from, x: p.x, y: p.y, ...(p.w === undefined ? {} : { w: p.w }) });
  }
  return {
    kind: "captions",
    id: "captions",
    font: sansId(CAPTION_FONT_WEIGHT),
    color: "#FFFFFF",
    highlightColor: accent,
    backgroundColor: cssColor("rgba(10, 15, 29, 0.88)"),
    words,
    placement: { [format]: { fontSize: Math.round(Math.min(width, height) * SUBTITLE_FONT_RATIO), spans } },
  };
}

/** The film's chapters that no shot in the timeline belongs to. */
function uncoveredChapters(film: Film, timeline: TimedShot[]): string[] {
  const covered = new Set(timeline.map((t) => Math.min(t.chapter, film.chapters.length - 1)));
  return film.chapters.filter((_, i) => !covered.has(i));
}

/** The rail's chapters: one per film chapter, spanning the shots the timeline assigns to it. */
function railChapters(film: Film, timeline: TimedShot[], storyFrames: number) {
  const n = film.chapters.length;
  const spans: Array<{ title: string; startFrame: number; endFrame: number } | undefined> = new Array(n);
  for (const t of timeline) {
    const c = Math.min(t.chapter, n - 1);
    const span = spans[c];
    if (!span) spans[c] = { title: film.chapters[c], startFrame: t.from, endFrame: Math.min(t.to, storyFrames) };
    else span.endFrame = Math.min(t.to, storyFrames);
  }
  return spans as Array<{ title: string; startFrame: number; endFrame: number }>;
}

/** The narration file the Remotion soundtrack plays (the retimed copy when the film is sped up or slowed). */
export function voiceoverSource(film: Film): string {
  const src = film.voiceover?.src ?? "";
  const speed = film.voiceover?.speed ?? 1;
  return Math.abs(speed - 1) > 0.001 ? film.voiceover?.retimedSrc || getRetimedAudioRelPath(src, speed) : src;
}

/** A file extension including its dot, or an empty string. */
function extOf(p: string): string {
  const m = /\.[A-Za-z0-9]+$/.exec(p.split(/[?#]/)[0]);
  return m ? m[0].toLowerCase() : "";
}

/** The film's audio resolved for the IR: assets, clips with every gain as a per-frame envelope, and the source files. */
export interface ResolvedAudio {
  assets: Asset[];
  clips: RenderIr["audio"];
  sources: Array<{ path: string; source: string }>;
}

/**
 * Why the film's audio cannot be mixed natively: music sections that name a file inside a library section mix
 * (`mixSections` resolves every section as a library item, so Remotion's soundtrack cannot play such a film either).
 * Imported footage sound (an audio clip linked to a video clip, P2.7b) is a timeline clip like any other.
 */
function audioReasons(film: Film): string[] {
  const reasons: string[] = [];
  const soundtrack = normalizeFilmSoundtrack(film);
  if (usesSectionMixer(soundtrack)) {
    const loose = soundtrack.sections.filter((section) => !isLibrarySource(section));
    if (loose.length) reasons.push(`music sections that name a file (${loose.map((section) => section.item).join(", ")}) inside a library soundtrack cannot be mixed`);
  }
  return reasons;
}

/** The IR id of a timeline audio clip: its channel names the review bus it belongs to (see backend/review/music.ts). */
function audioClipIrId(channel: string, index: number): string {
  return `${channel === "voiceover" ? "voice" : channel}-clip-${index}`;
}

/**
 * Resolves the soundtrack exactly as Soundtrack.tsx plays it in the delivered format, with the props the delivered
 * compositions pass (src/dl/runtime.ts: the film's voiceover, its legacy music source and `compositionMusicVolume`).
 * The narration spine with its head and tail ramps (`voiceLevel`), unless voiceover clips replace it; the end card's
 * spoken line; each library music section with its gain, equal-power envelope and speech ducking (`mixSections`,
 * `sectionEnvelope`, `speechGain`), or else the legacy bed (`film.music`, `film.audio` or the first path-only section)
 * from frame 0 under `calculateDuckingVolume`; each timeline audio clip (`film.audioClips`) in its Sequence, trimmed and
 * retimed as Remotion plays it, music ducked under the legacy speech and every other channel on the narration ramps;
 * each library effect at its capped gain (`effectGain`), a transition effect ducked under the measured speech
 * (`effectDuckGain`); and each legacy effect at its own volume. Every clip has gain 1 and carries its level in the
 * envelope, so it reads the same whether a mixer multiplies the envelope by the gain or takes it as the gain. The
 * envelope joins the per-frame values linearly; Remotion's Audio tag rounds each to a step of 1/97 and holds it for a
 * whole decoder packet from the packet's start, so its ramps (head, tail and duck) land up to a packet away
 * (legacy_audio_native.journey.ts measures both). Given a footage prober, the sound of footage pictures is added too
 * (`footageSounds`: each unmuted imported video clip's own sound track and each footage hero's); without one it is left out
 * (the review's narration and music buses never hold it).
 */
export function resolveAudio(film: Film, delivery: ReturnType<typeof deliveryTimeline>, probeFootage?: FootageProber): ResolvedAudio {
  const fps = film.fps;
  const story = delivery.storyFrames;
  const total = delivery.totalFrames;
  const card = delivery.card;
  const out: ResolvedAudio = { assets: [], clips: [], sources: [] };
  const add = (id: string, src: string, clip: Omit<RenderIr["audio"][number], "id" | "asset" | "gain">) => {
    const path = `audio/${id}${extOf(src)}`;
    out.assets.push({ kind: "audio", id, path });
    out.sources.push({ path, source: src });
    out.clips.push({ id, asset: id, gain: 1, ...clip });
  };
  const envelope = (gainAt: (filmFrame: number) => number, from: number, to: number) => linearKeyframes((f) => Math.min(4, Math.max(0, gainAt(f))), from, to);
  const level = film.voiceover?.volume ?? 1;
  const soundtrack = normalizeFilmSoundtrack(film);
  const sectionMix = usesSectionMixer(soundtrack);
  const effectMix = Boolean(film.soundtrack?.sfx.some(isLibrarySource));
  const primarySection = soundtrack.sections[0];
  const musicSrc = (film.music?.src ?? film.audio?.src ?? "").trim() || primarySection?.src || primarySection?.item || "";
  const musicVolume = compositionMusicVolume(film);
  const timelineClips = film.audioClips ?? [];
  const voiceClips = timelineClips.filter((clip) => (clip.channel ?? "voiceover") === "voiceover");
  // A primary music clip that repeats the legacy bed plays once (as the bed).
  const duplicateBedId = timelineClips.find((clip) =>
    (clip.id === "clip-music-main" || clip.id === "clip-music-section-0") && clip.channel === "music" &&
    clip.src === musicSrc && clip.position === 0 && (clip.start ?? 0) === 0)?.id;

  if (film.voiceover?.src && !voiceClips.length) {
    add("voiceover", voiceoverSource(film), { startFrame: 0, durationFrames: story, sourceStartMs: 0, gainEnvelope: envelope((f) => voiceLevel(f, level, story), 0, story) });
  }
  if (card && film.endCardVoice?.src && card.lineFrom !== null && card.lineFrom < card.to) {
    add("end-card-voice", film.endCardVoice.src, { startFrame: card.lineFrom, durationFrames: card.to - card.lineFrom, sourceStartMs: 0, gainEnvelope: envelope(() => level, card.lineFrom, card.lineFrom) });
  }

  // The voice the library music and effects duck under: the measured speech, plus the end card's line.
  const measuredVoice = buildVoiceTimeline([
    ...soundtrack.speech.map((i) => ({ startSec: i.startSec, endSec: Math.min(i.endSec, story / fps) })),
    ...(card && film.endCardVoice && card.lineFrom !== null
      ? [{ startSec: card.lineFrom / fps, endSec: Math.min(card.to / fps, card.lineFrom / fps + film.endCardVoice.durationSec) }]
      : []),
  ]);
  // The voice the legacy bed and music clips duck under: the measured speech, else the voiceover clips, else the narrated shots; plus the end card's line.
  const legacySpeech = soundtrack.speech.length ? [...soundtrack.speech]
    : voiceClips.length ? voiceClips.map((clip) => ({ startSec: clip.position, endSec: clip.position + (clip.end - (clip.start ?? 0)) / (clip.speed ?? 1) }))
    : buildTimeline(film).filter((t) => Boolean(t.shot.scriptText)).map((t) => ({ startSec: t.from / fps, endSec: t.to / fps }));
  if (card && film.endCardVoice && card.lineFrom !== null) {
    legacySpeech.push({ startSec: card.lineFrom / fps, endSec: card.lineFrom / fps + film.endCardVoice.durationSec });
  }
  const legacyVoice = buildVoiceTimeline(legacySpeech);
  const legacyMusicGain = (f: number, musicLevel: number, duck: boolean) =>
    calculateDuckingVolume({ frame: f, fps, totalFrames: total, musicVolume: musicLevel, duckUnderVoiceover: duck, voice: legacyVoice });

  if (sectionMix) {
    mixSections(soundtrack, delivery).forEach((section, i) => {
      // The native mixer upmixes a mono source at -3.01 dB itself, so the same factor folded into the section's gain for frame audio comes out.
      const sectionLevel = section.gain * (section.sourceChannels === 1 ? Math.SQRT2 : 1);
      const gain = (f: number) => sectionLevel * sectionEnvelope(section, f - section.from) *
        (section.duck ? speechGain(f / fps, measuredVoice, soundtrack.mix, story / fps) : dbGain(soundtrack.mix.musicOnlyGainDb));
      add(`music-${i}`, section.src, {
        startFrame: section.from, durationFrames: section.durationInFrames, sourceStartMs: (section.trimBefore / fps) * 1000,
        gainEnvelope: envelope(gain, section.from, section.from + section.durationInFrames),
      });
    });
  } else if (musicSrc) {
    // An unsequenced Audio tag: it plays from frame 0 to the end of the delivered video (or of its source).
    const duck = primarySection?.duckUnderVoiceover ?? film.music?.duckUnderVoiceover ?? true;
    const trimBefore = Math.round((primarySection?.offsetSec ?? film.audio?.trimBefore ?? 0) * fps);
    add("music-bed", musicSrc, { startFrame: 0, durationFrames: total, sourceStartMs: (trimBefore / fps) * 1000, gainEnvelope: envelope((f) => legacyMusicGain(f, musicVolume, duck), 0, total) });
  }

  timelineClips.forEach((clip, i) => {
    const channel = clip.channel ?? "voiceover";
    if (clip.id === duplicateBedId || (sectionMix && channel === "music") || (effectMix && channel === "sfx")) return;
    const speed = clip.speed ?? 1;
    const start = clip.start ?? 0;
    const startFrame = Math.round(clip.position * fps);
    const music = channel === "music";
    // A music clip that reaches the end of the story plays on under the end card to the end of the delivered video.
    const sequenceFrames = music && card && clip.position + (clip.end - start) >= story / fps - 0.05
      ? Math.round(total) - startFrame
      : Math.max(1, Math.round(clip.end * fps) - Math.round(start * fps));
    const frames = Math.min(sequenceFrames, total - startFrame);
    if (frames <= 0) return;
    const clipLevel = (clip.volume ?? 1) * (music ? musicVolume : level);
    const src = Math.abs(speed - 1) > 0.001 ? clip.retimedSrc || getRetimedAudioRelPath(clip.src, speed) : clip.src;
    const gain = music ? (f: number) => legacyMusicGain(f, clipLevel, true) : (f: number) => voiceLevel(f, clipLevel, story);
    add(audioClipIrId(channel, i), src, {
      startFrame, durationFrames: frames, sourceStartMs: (Math.round(start * fps) / fps) * 1000,
      gainEnvelope: envelope(gain, startFrame, startFrame + frames),
    });
  });

  const narrationPeakDb = (soundtrack.narrationPeakDb ?? -1) + 20 * Math.log10(level || 1e-10);
  soundtrack.sfx.forEach((sfx, i) => {
    const startFrame = Math.round(sfx.timeSec * fps);
    if (startFrame >= total) return;
    if (!isLibrarySource(sfx)) {
      // A legacy effect plays its own file at its own volume for its stated length (1 s when it states none).
      const frames = Math.min(Math.max(1, Math.ceil((sfx.durationSec ?? LEGACY_EFFECT_SEC) * fps)), total - startFrame);
      const volume = sfx.volume ?? 1;
      add(`sfx-${i}`, sfx.src || sfx.item, { startFrame, durationFrames: frames, sourceStartMs: 0, gainEnvelope: envelope(() => volume, startFrame, startFrame + frames) });
      return;
    }
    const item = soundtrackItem(sfx.item, sfx.sha256);
    // A library recording plays from where it becomes audible, so it is heard on its change; a film's own file, and every effect of a film finished before that rule, plays from its start.
    const onsetSec = sfx.src || soundtrack.mix.effectStart === "file" ? 0 : item.onsetSec ?? 0;
    const frames = Math.min(Math.max(1, Math.ceil((item.durationSec - onsetSec) * fps)), total - startFrame);
    const g = effectGain(sfx, soundtrack.mix, narrationPeakDb);
    const gain = (f: number) => g * effectDuckGain(sfx, f / fps, measuredVoice, soundtrack.mix);
    add(`sfx-${i}`, sfx.src || soundtrackItemSrc(item), { startFrame, durationFrames: frames, sourceStartMs: onsetSec * 1000, gainEnvelope: envelope(gain, startFrame, startFrame + frames) });
  });

  if (probeFootage) {
    for (const sound of footageSounds(film, buildTimeline(film), { fps, storyFrames: story, totalFrames: total }, probeFootage)) {
      add(sound.id, sound.src, { startFrame: sound.startFrame, durationFrames: sound.durationFrames, sourceStartMs: sound.sourceStartMs, gainEnvelope: envelope(() => sound.gain, sound.startFrame, sound.startFrame) });
    }
  }
  return out;
}

/** The last frame the scene shows in a format: the story holds its last frame through the end card, and the scene its own. */
function sceneLastFrame(film: Film, format: NativeFormat): number {
  const scene = sceneOf(film);
  const storyLast = Math.max(0, deliveryTimeline(film, format).storyFrames - 1);
  return Math.min(storyLast, scene.durationFrames - 1);
}

/** Emits a validated Render IR for one format of a film and lists the package files it references. */
export function emitRenderIr(input: EmitInput): EmitResult {
  const reasons = nativeSupport(input.film, input.format);
  if (reasons.length) throw new NativeUnsupportedError(reasons);
  // Both layout passes below read each clip and image; each is probed (and hashed) once.
  if (input.probeFootage) {
    const probe = input.probeFootage;
    const probes = new Map<string, ReturnType<FootageProber>>();
    input = { ...input, probeFootage: (src) => probes.get(src) ?? (probes.set(src, probe(src)), probes.get(src)!) };
  }
  if (input.probeImage) {
    const probe = input.probeImage;
    const probes = new Map<string, ReturnType<ImageProber>>();
    input = { ...input, probeImage: (src) => probes.get(src) ?? (probes.set(src, probe(src)), probes.get(src)!) };
  }
  const threeScene = input.film.scene?.renderer === "three" ? input.film.scene : undefined;
  // The stage is evaluated once: both layout passes below share it.
  const stage3d = threeScene ? emitStage3d(threeScene, sceneLastFrame(input.film, input.format) + 1) : undefined;
  const fonts: MeasureFont[] = [
    ...SANS_WEIGHTS.map((w) => ({ id: sansId(w), path: input.resolvePath(NATIVE_FONT_FILES.sans), family: "Geist", weight: w })),
    ...MONO_WEIGHTS.map((w) => ({ id: monoId(w), path: input.resolvePath(NATIVE_FONT_FILES.mono), family: "JetBrains Mono", weight: w })),
    ...(usesSerif(input) ? [{ id: SERIF_FONT_ID, path: input.resolvePath(NATIVE_FONT_FILES.serif), family: SERIF, weight: 400 }] : []),
  ];
  // Layout is pure, so it runs once to collect what it measures, then again with the answers.
  const runs = new Map<string, MeasureRun>();
  const queries = new Map<string, { font: string; size: number }>();
  const runKey = (r: MeasureRun) => JSON.stringify([r.text, r.font, r.size, r.letterSpacing]);
  const queryKey = (font: string, size: number) => JSON.stringify([font, size]);
  build(
    input,
    (r) => (runs.set(runKey(r), r), 1),
    (font, size) => (queries.set(queryKey(font, size), { font, size }), { baseline: 1, height: 1, ascent: 1, descent: 0 }),
    stage3d,
  );
  const runList = [...runs.values()];
  const queryList = [...queries.values()];
  const report = input.measure({ fonts, runs: runList, metrics: queryList });
  if (report.widths.length !== runList.length || report.metrics.length !== queryList.length) throw new Error("the measurer answered a different number of runs or metrics than were asked");
  const widths = new Map(runList.map((r, i) => [runKey(r), report.widths[i]]));
  const lines = new Map(queryList.map((q, i) => [queryKey(q.font, q.size), report.metrics[i]]));
  const built = build(
    input,
    (r) => widths.get(runKey(r)) ?? (() => { throw new Error(`unmeasured run ${r.text}`); })(),
    (font, size) => lines.get(queryKey(font, size)) ?? (() => { throw new Error(`unmeasured face ${font}`); })(),
    stage3d,
  );
  const checked = validateRenderIr(built.ir);
  if (!checked.ok) throw new Error(`the emitted Render IR is invalid: ${JSON.stringify(checked.error)}`);

  const scene = input.film.scene;
  const files: PackageFile[] = [
    { path: "fonts/Geist-latin.ttf", from: input.resolvePath(NATIVE_FONT_FILES.sans) },
    { path: "fonts/JetBrainsMono-latin.ttf", from: input.resolvePath(NATIVE_FONT_FILES.mono) },
    ...(usesSerif(input) ? [{ path: "fonts/SourceSerif4-Italic-latin.ttf", from: input.resolvePath(NATIVE_FONT_FILES.serif) }] : []),
    ...built.files,
  ];
  for (const a of scene ? [scene.background, ...scene.props].filter(Boolean) as EnvironmentAsset[] : []) {
    if (a.raster) {
      // The approved file itself, byte for byte: the renderer checks it against the pinned sha256.
      const path = picturePackagePath(a.raster.sha256);
      if (!files.some((f) => f.path === path)) files.push({ path, from: input.resolvePath(a.raster.src) });
      continue;
    }
    files.push({ path: `visuals/${a.assetId}.svg`, text: input.svgSources[a.svgSource!] });
  }
  if (stage3d) files.push({ path: STAGE_MESH_PATH, bytes: stage3d.meshBytes });
  const delivery = deliveryTimeline(input.film, input.format);
  for (const a of resolveAudio(input.film, delivery, input.probeFootage).sources) files.push({ path: a.path, from: input.resolvePath(a.source) });
  return { ir: checked.ir, files };
}

/** Exposed for tests: an IR track's value at a frame, with the R2 evaluator's semantics for the eases the emitter writes. */
export function sampleTrack(keys: Keyframe[], frame: number): number {
  if (frame <= keys[0].frame) return keys[0].value;
  const lastKey = keys[keys.length - 1];
  if (frame >= lastKey.frame) return lastKey.value;
  let i = 0;
  while (keys[i + 1].frame <= frame) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const t = (frame - a.frame) / (b.frame - a.frame);
  const ease = a.ease === "spline" ? "linear" : a.ease;
  return a.value + (b.value - a.value) * applySvgEasing(ease as SvgEasing, t);
}

