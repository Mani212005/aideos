/**
 * File Description: The support check of the Render IR emitter: lists, without any SVG source, Three-stage data or measuring, every reason a film cannot be drawn natively in a format (`nativeSupport`), so a caller can fall back to Remotion before any work is done. It asks every block, stage, audio and overlay emitter for its refusals: the block kinds the emitter lays out, generated identifiers that the IR forbids, a caption or a column too wide, Body copy with a character whose line breaks are not measured, the soundtrack, the footage and the overlay clips.
 * Inputs and outputs: a Film and a format -> the list of reasons it is not supported (empty means no known film-only refusal; failures that need SVG source, evaluated Three-stage data, generated IR or the native measurer still surface during preparation).
 * Used by: backend/nativeRenderer.ts (prepare), backend/review/music.ts and backend/sceneKit/reviewStills.ts, backend/renderIr/emit.ts (re-exported for its other callers) and the emitter tests.
 */
import { type Film } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, filmLaneState } from "../../src/dl/convertFilm";
import { filmCaptionsOff } from "../../src/dl/productionControls";
import type { EnvironmentAsset } from "../../src/dl/scene/types";
import { validateSvgTimeline } from "../../src/dl/scene/svgAnimation";
import { buildTimeline } from "../../src/dl/camera";
import { chaptersWithoutScenes } from "../../src/dl/whyNotShown";
import { layoutFor } from "../../src/dl/tokens";
import { IMAGE_ELEMENT_PROPERTIES, ID_PATTERN } from "./schema";
import { rasterElementIds } from "../../src/dl/scene/raster";
import { firstUnsupportedBreakChar } from "./lineBreaks";
import { mathTextProblem } from "./emitMath";
import { vectorSpaceProblem } from "./emitVectorSpace";
import { matrixGridProblem } from "./emitMatrixGrid";
import { distributionProblem } from "./emitDistribution";
import { isSimpleBlock, simpleBlockProblem, SIMPLE_BLOCK_KINDS } from "./emitCards";
import { stage3dCarryReasons } from "./emitStage3d";
import { nodeGraphCanvasReasons } from "./emitNodeGraph";
import { analogyInsetReasons, heroBlockOf } from "./emitFootage";
import { videoClipReasons } from "./emitClipLanes";
import { overlayClipReasons } from "./emitOverlayClips";
import { audioReasons } from "./emitAudio";
import { bodySizes, firstUnmeasuredBodyChar } from "./emitBody";
import { tokenStripTooWide } from "./emitTokenStrip";
import { layerStackTooTall, layerStackTooWide } from "./emitLayerStack";
import { FORMAT_SIZE, type NativeFormat } from "./emitTypes";

/** Block kinds the emitter lays out (the text cards of Phase 1). */
const SUPPORTED_BLOCKS = new Set(["TextReveal", "StatCounter", "Body", "TokenStrip", "LayerStack", "Plot", "ScaleBar", "AttentionArcs", "Math", "Distribution", "MatrixGrid", "VectorSpace", ...SIMPLE_BLOCK_KINDS]);
/** The shared IR identifier rule applied to generated asset and node identifiers. */
const IR_ID = new RegExp(ID_PATTERN);

/**
 * Lists film-only reasons this film cannot be drawn natively in this format; empty means no known film-only refusal.
 * This film-only check cannot predict failures that require SVG source, evaluated Three-stage data, generated IR,
 * or the native measurer's response. Those failures still surface during preparation.
 */
export function nativeSupport(film: Film, format: NativeFormat): string[] {
  const reasons: string[] = [];
  const scene = film.scene;
  if (scene?.renderer === "three" && film.effects?.shutter) reasons.push("the 2D shutter cannot sample a Three stage");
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
  const emptyChapters = chaptersWithoutScenes(film);
  if (emptyChapters) reasons.push(emptyChapters);
  // P2.7b: imported video clips (the editor's base plate) are hidden under a 2D scene's canvas; their sound is mixed as Remotion mixes it (emitClipLanes.ts).
  reasons.push(...videoClipReasons(film));
  // P2.7b: image, headline, caption-size and subtitle overlay clips are drawn above the stage (emitOverlayClips.ts); lower-third cards and kicker- and body-size text are not yet.
  reasons.push(...overlayClipReasons(film));
  // Every theme texture (the blueprint grid and the dot matrix since P2.4a, the paper grain since P2.4b) is lowered into the
  // `/7` underlay of a node-graph film, under the stage as Film.tsx draws it. Over a vector scene and over a Three stage
  // (P2.4d) Film.tsx draws the texture too, but the scene's ground plane paints the opaque theme canvas over the whole frame,
  // so the texture never shows and the plain theme canvas is the picture (measured by the anchor_inset journey).
  reasons.push(...audioReasons(film));
  const frameSize = FORMAT_SIZE[format];
  const frameLayout = layoutFor(frameSize.width, frameSize.height);
  const captions = !filmCaptionsOff(film) && !filmLaneState(film).isHidden(CONVERTED_LAYER_IDS.subtitles);
  const shotTimeline = buildTimeline(film);
  for (const t of shotTimeline) {
    const shot = t.shot;
    // P2.7 and P2.7c: a full-screen AnalogyInset playing a video (the footage hero `footageWiring.ts` wires a B-roll or an
    // imported clip into) on a `frame` or `anchor` stage is drawn natively; it covers its whole panel (z-index 50, clipped by
    // the panel), so the shot's other blocks are never seen and are not checked. Every other AnalogyInset form is
    // refused. A shot marked `needsFootage` with no clip wired in yet draws as any other shot (Film.tsx never reads the flag).
    reasons.push(...analogyInsetReasons(film, shotTimeline, t, format, frameLayout.label(14), frameLayout.margin.left, frameSize));
    if (shot.stage === "none") {
      // P2.5e: Film.tsx's `Stage` draws nothing for a `none` stage, so its blocks never reach the frame (the screenplay
      // compiler leaves primitive blocks on such shots). The one exception, a full-screen AnalogyInset hero played from a
      // frames directory (Film.tsx overlays it on any stage), is refused above.
      continue;
    }
    if (heroBlockOf(shot)) continue;
    if (shot.stage === "inset") {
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
      const problem = isSimpleBlock(block) ? simpleBlockProblem(block) : block.c === "Math" ? mathTextProblem(block.text) : block.c === "VectorSpace" ? vectorSpaceProblem(block) : block.c === "MatrixGrid" ? matrixGridProblem(block) : block.c === "Distribution" ? distributionProblem(block, frameLayout.type("caption").fontSize) : undefined;
      if (problem) reasons.push(`shot ${shot.id}: ${problem}`);
      // A Distribution note is a label-style line like a TokenStrip caption: one that would wrap is not measured.
      if (block.c === "Distribution" && block.note) {
        const wide = tokenStripTooWide({ caption: block.note }, frameLayout, format, shot.stage, captions);
        if (wide) reasons.push(`shot ${shot.id}: ${wide.replace("a TokenStrip caption", "a Distribution note")}`);
      }
    }
    for (const block of shot.blocks) {
      if (block.c === "AttentionArcs" && block.note) {
        // An AttentionArcs note is a label-style line like a TokenStrip caption: one that would wrap is not measured.
        const wide = tokenStripTooWide({ caption: block.note }, frameLayout, format, shot.stage, captions);
        if (wide) reasons.push(`shot ${shot.id}: ${wide.replace("a TokenStrip caption", "an AttentionArcs note")}`);
      } else if (block.c === "TokenStrip") {
        const wide = tokenStripTooWide(block, frameLayout, format, shot.stage, captions);
        if (wide) reasons.push(`shot ${shot.id}: ${wide}`);
      } else if (block.c === "LayerStack") {
        const wide = layerStackTooWide(block, frameLayout, format, shot.stage, captions);
        if (wide) reasons.push(`shot ${shot.id}: ${wide}`);
        const tall = layerStackTooTall(block, frameLayout, format, shot.stage, captions);
        if (tall) reasons.push(`shot ${shot.id}: ${tall}`);
      }
    }
    for (const block of shot.blocks) {
      if (!SUPPORTED_BLOCKS.has(block.c)) reasons.push(`shot ${shot.id}: ${block.c} blocks are Phase 2`);
      const size = block.c === "Body" ? bodySizes(frameLayout) : undefined;
      if (size && size.advance === undefined) reasons.push(`shot ${shot.id}: Body copy at ${size.fs} px has no measured Chrome advance size`);
      const unmeasured = block.c === "Body" ? firstUnmeasuredBodyChar(block.text) : undefined;
      if (unmeasured !== undefined) {
        reasons.push(`shot ${shot.id}: Body copy character ${JSON.stringify(unmeasured)} is not a measured character; only printable ASCII, whose line breaks were measured against Chrome (lineBreaks.ts), is drawn natively`);
      }
    }
  }
  return reasons;
}
