/**
 * File Description: The Render IR emitter (R4 of the native renderer plan, P4.1 to P4.3 for the Three stage): turns one format of a scene film (film.json, its scene and SVG artwork, the delivery timeline and the layout tokens) into an `aideos.render/1` document the native renderer draws, an `aideos.render/2` document when the film has a Three stage (its stage3d node and mesh file come from emitStage3d.ts), or an `aideos.render/3` document when it places pictures (the illustrated stage: each raster asset becomes an image node over its pinned PNG). A node-graph film (no scene) has its canvas emitted as an `aideos.render/5` document (emitNodeGraph.ts, Phase 2 P2.2b, on for render jobs since P2.2c) under the flat camera, or as an `aideos.render/10` document with the canvas's 3D projection when a shot is seen through a CSS 3D camera angle (P2.3). A film whose card draws a Plot is written as `aideos.render/8` (an svg node in the overlay, emitPlot.ts, P2.8a); a film with footage as `aideos.render/9` (emitFootage.ts, P2.7); a film with an image overlay clip as `aideos.render/11` (an image node in the overlay, emitOverlayClips.ts, P2.7b); a film whose footage hero sits on an anchored panel that is not the whole frame as `aideos.render/12` (the panel's group clip, P2.7c); a film whose Three stage sets the opt-in lit look (`scene.lit`) as `aideos.render/13` (the stage3d node's `lit` block), and the sound of imported video clips and footage heroes is mixed with the rest (emitClipLanes.ts, P2.7b). Every number is resolved here from the same modules the Remotion render reads (scene compiler clip semantics, camera track, `layoutFor`, `getEndCardLayout`, `deliveryTimeline`, motion constants), so the native picture follows the authored film rather than a second description of it. Text is measured with the native renderer's own fonts through an injected measurer, so layout and drawing share one set of metrics. Films that use something the native renderer does not draw yet are refused with every reason listed (`nativeSupport`), which is what lets callers fall back to Remotion.
 * Inputs and outputs: a Film, a format, the scene's SVG sources, a text measurer and whether the chapter rail shows (`showRail`, default true) -> a validated RenderIr plus the package files it references (fonts, artwork, audio) and the reasons a film is not supported.
 * Used by: backend/nativeRenderer.ts (prepare), backend/review/music.ts and backend/sceneKit/reviewStills.ts (nativeSupport), backend/renderIr/emit.test.ts, backend/renderIr/emitNodeGraph.test.ts, backend/renderIr/stage3d.test.ts.
 */
import { type Film } from "../../src/dl/schema";
import type { Scene, EnvironmentAsset } from "../../src/dl/scene/types";
import { validateSvgTimeline } from "../../src/dl/scene/svgAnimation";
import { compileCameraTrack } from "../../src/dl/scene/cameraTrack";
import { compileScene } from "../../src/dl/scene/compile";
import { parseSvgDocument, collectSvgElementIds } from "../../src/dl/scene/svgDocument";
import { buildTimeline, shotAt, type TimedShot } from "../../src/dl/camera";
import { chaptersWithoutScenes } from "../../src/dl/whyNotShown";
import { deliveryTimeline, DELIVERY_CONFIG } from "../../src/dl/delivery";
import type { CaptionWord } from "../../src/dl/captionPhrases";
import { getEndCardLayout, subscribePressFrame } from "../../src/dl/endCardLayout";
import { BACKGROUND_THEMES, PALETTE, SERIF, layoutFor, tokensFor } from "../../src/dl/tokens";
import { DRIFT } from "../../src/dl/motion";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { resolveCaptionPlacement } from "../../src/dl/captionPlacement";
import { SUBTITLE_FONT_RATIO, adjustStageCameraForFormat } from "../../src/dl/fullScreenHeroLayout";
import { RENDER_IR_VERSION, RENDER_IR_VERSION_2, RENDER_IR_VERSION_3, RENDER_IR_VERSION_5, RENDER_IR_VERSION_7, RENDER_IR_VERSION_8, RENDER_IR_VERSION_9, RENDER_IR_VERSION_10, RENDER_IR_VERSION_11, RENDER_IR_VERSION_12, RENDER_IR_VERSION_13, IMAGE_ELEMENT_PROPERTIES, ID_PATTERN, type Node, type RenderIr, type Asset } from "./schema";
import { rasterElementIds } from "../../src/dl/scene/raster";
import { validateRenderIr } from "./validate";
import { cssColor, hexAlpha, linearKeyframes, rgbHex } from "./irValues";
import { firstUnsupportedBreakChar } from "./lineBreaks";
import { mathTextProblem } from "./emitMath";
import { SERIF_FONT_ID } from "./emitSerifFlow";
import { vectorSpaceProblem } from "./emitVectorSpace";
import { matrixGridProblem } from "./emitMatrixGrid";
import { distributionProblem } from "./emitDistribution";
import { isSimpleBlock, simpleBlockProblem, SIMPLE_BLOCK_KINDS } from "./emitCards";
import { emitStage3d, stage3dCarryReasons, STAGE_MESH_PATH, type EmittedStage3d } from "./emitStage3d";
import { emitNodeGraphCanvas, nodeGraphCanvasReasons } from "./emitNodeGraph";
import { canvasBehindGraph, themeTexture } from "./emitThemeTexture";
import { analogyInsetReasons, heroBlockOf, isFootageHeroShot, type FootageProber } from "./emitFootage";
import { videoClipReasons } from "./emitClipLanes";
import { overlayClipLayer, overlayClipReasons, type ImageProber } from "./emitOverlayClips";
import { audioReasons, resolveAudio } from "./emitAudio";
import { elementTracks } from "./emitTracks";
import { MONO_WEIGHTS, SANS_WEIGHTS, monoId, sansId, usesSerif, type LayoutCtx } from "./emitCard";
import { bodySizes, firstUnmeasuredBodyChar } from "./emitBody";
import { overlayTextNodes } from "./emitTextReveal";
import { tokenStripTooWide } from "./emitTokenStrip";
import { layerStackTooTall, layerStackTooWide } from "./emitLayerStack";
import { textCards } from "./emitTextCards";
import { FORMAT_SIZE, NATIVE_FONT_FILES, NativeUnsupportedError, type EmitInput, type EmitResult, type MeasureFont, type MeasureRun, type NativeFormat, type PackageFile } from "./emitTypes";

export { NATIVE_FONT_FILES, NativeUnsupportedError };
export type { EmitResult, MeasureReport, MeasureRequest, Measurer, NativeFormat } from "./emitTypes";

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
  const theme = BACKGROUND_THEMES[film.theme?.background ?? "paper-white"] ?? BACKGROUND_THEMES["paper-white"];
  // Every theme texture (the blueprint grid and the dot matrix since P2.4a, the paper grain since P2.4b) is lowered into the
  // `/7` underlay of a node-graph film, under the stage as Film.tsx draws it. Over a vector scene and over a Three stage
  // (P2.4d) Film.tsx draws the texture too, but the scene's ground plane paints the opaque theme canvas over the whole frame,
  // so the texture never shows and the plain theme canvas is the picture (measured by the anchor_inset journey).
  reasons.push(...audioReasons(film));
  const frameSize = FORMAT_SIZE[format];
  const frameLayout = layoutFor(frameSize.width, frameSize.height, theme);
  const captions = film.subtitles !== false && film.captions !== "off";
  const shotTimeline = buildTimeline(film);
  for (const t of shotTimeline) {
    const shot = t.shot;
    // P2.7 and P2.7c: a full-screen AnalogyInset playing a video (the footage hero `footageWiring.ts` wires a B-roll or an
    // imported clip into) on a `frame` or `anchor` stage is drawn natively; it covers its whole panel (z-index 50, clipped by
    // the panel), so the shot's other blocks are never seen and are not checked. Every other AnalogyInset form is
    // refused. A shot marked `needsFootage` with no clip wired in yet draws as any other shot (Film.tsx never reads the flag).
    reasons.push(...analogyInsetReasons(film, shotTimeline, t, format, Number(frameLayout.label(14).fontSize), frameLayout.margin.left, frameSize));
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
  const schema = lit ? RENDER_IR_VERSION_13 : clipped ? RENDER_IR_VERSION_12 : overlayImage ? RENDER_IR_VERSION_11 : stagePart.schema === RENDER_IR_VERSION_10 ? RENDER_IR_VERSION_10 : footage ? RENDER_IR_VERSION_9 : overlaySvg ? RENDER_IR_VERSION_8 : texture ? RENDER_IR_VERSION_7 : stagePart.schema;
  const ir: RenderIr = {
    schema,
    film: { id: film.id, fps, durationFrames: total },
    scene: stagePart.sceneSize,
    formats: { [format]: { width, height } },
    background: ctx.tokens.canvas,
    assets: [...stagePart.assets, ...(texture ? [texture.asset] : []), ...ctx.extras.assets, ...audio.assets],
    camera: stagePart.camera,
    // Every document from `/7` on carries the underlay list (empty when there is no texture).
    ...(Number(schema.split("/")[1]) >= 7 ? { underlay: texture ? [texture.node] : [] } : {}),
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

/** The Geist weight of the captions, frozen in the native goldens: KineticSubtitles asked for 700, but Chrome drew the heaviest loaded face (600). */
const CAPTION_FONT_WEIGHT = 600;

/**
 * The kinetic captions node (Film.tsx's `KineticSubtitles`): the spoken words plus the end card's line, the white,
 * accent and card colours the component defaults to, and the owner-resolved placement as one span per shot where
 * the resolved placement changes (it is read at a phrase's first word, as `captionPlacementAt` does). Null when
 * the film has captions off or no words. Line breaking and the card are the native evaluator's job.
 */
function captionsNode(film: Film, format: NativeFormat, timeline: TimedShot[], cardWords: CaptionWord[], accent: string, total: number): Node | null {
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

/** The last frame the scene shows in a format: the story holds its last frame through the end card, and the scene its own. */
function sceneLastFrame(film: Film, format: NativeFormat, scene: Scene): number {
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
  const stage3d = threeScene ? emitStage3d(threeScene, sceneLastFrame(input.film, input.format, threeScene) + 1) : undefined;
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
