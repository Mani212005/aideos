/**
 * File Description: The Render IR emitter: turns one format of a scene film (film.json, its scene and SVG artwork, the delivery timeline and the layout tokens) into an `aideos.render/1` document the native renderer draws, an `aideos.render/2` document when the film has a Three stage (its stage3d node and mesh file come from emitStage3d.ts), or an `aideos.render/3` document when it places pictures (the illustrated stage: each raster asset becomes an image node over its pinned PNG). A node-graph film (no scene) has its canvas emitted as an `aideos.render/5` document (emitNodeGraph.ts) under the flat camera, or as an `aideos.render/10` document with the canvas's 3D projection when a shot is seen through a CSS 3D camera angle. A film whose card draws a Plot is written as `aideos.render/8` (an svg node in the overlay, emitPlot.ts); a film with footage as `aideos.render/9` (emitFootage.ts); a film with an image overlay clip as `aideos.render/11` (an image node in the overlay, emitOverlayClips.ts); a film whose footage hero sits on an anchored panel that is not the whole frame as `aideos.render/12` (the panel's group clip); a film whose Three stage sets the opt-in lit look (`scene.lit`) as `aideos.render/13` (the stage3d node's `lit` block), and the sound of imported video clips and footage heroes is mixed with the rest (emitClipLanes.ts). Every number is resolved here from the shared film modules (scene compiler clip semantics, camera track, `layoutFor`, `getEndCardLayout`, `deliveryTimeline`, motion constants), so the picture follows the authored film rather than a second description of it. Text is measured with the native renderer's own fonts through an injected measurer, so layout and drawing share one set of metrics. Films that use something the renderer does not support are refused with every reason listed (`nativeSupport`).
 * Inputs and outputs: a Film, a format, the scene's SVG sources, a text measurer and whether the chapter rail shows (`showRail`, default true) -> a validated RenderIr plus the package files it references (fonts, artwork, audio) and the reasons a film is not supported.
 * Used by: backend/nativeRenderer.ts (prepare), backend/review/music.ts and backend/sceneKit/reviewStills.ts (nativeSupport), backend/renderIr/emit.test.ts, backend/renderIr/emitNodeGraph.test.ts, backend/renderIr/stage3d.test.ts.
 */
import { type Film, type Shot } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, filmLaneState, layerIdForOverlayKind } from "../../src/dl/convertFilm";
import type { Scene } from "../../src/dl/scene/types";
import { buildTimeline, shotAt } from "../../src/dl/camera";
import { deliveryTimeline, DELIVERY_CONFIG } from "../../src/dl/delivery";
import { getEndCardLayout, subscribePressFrame } from "../../src/dl/endCardLayout";
import { BACKGROUND_THEMES, PALETTE, SERIF, layoutFor, tokensFor } from "../../src/dl/tokens";
import { DRIFT } from "../../src/dl/motion";
import { RENDER_IR_VERSION_EFFECTS, RENDER_IR_VERSION_7, RENDER_IR_VERSION_8, RENDER_IR_VERSION_9, RENDER_IR_VERSION_10, RENDER_IR_VERSION_11, RENDER_IR_VERSION_12, RENDER_IR_VERSION_13, RENDER_IR_VERSION_14, type Node, type RenderIr, type Asset } from "./schema";
import { validateRenderIr } from "./validate";
import { cssColor, hexAlpha, linearKeyframes, rgbHex } from "./irValues";
import { SERIF_FONT_ID } from "./emitSerifFlow";
import { emitStage3d, STAGE_MESH_PATH, type EmittedStage3d } from "./emitStage3d";
import { canvasBehindGraph, themeTexture } from "./emitThemeTexture";
import { isFootageHeroShot } from "./emitFootage";
import { videoClipLayer } from "./emitClipLanes";
import { overlayClipLayer } from "./emitOverlayClips";
import { resolveAudio } from "./emitAudio";
import { FALLBACK_FAMILY, FALLBACK_WEIGHTS, MONO_WEIGHTS, SANS_WEIGHTS, fallbackId, monoId, sansId, usesSerif, type LayoutCtx } from "./emitCard";
import { filmNeedsFallbackFont } from "./fontCoverage";
import { overlayTextNodes } from "./emitTextReveal";
import { textCards } from "./emitTextCards";
import { nodeGraphStagePart, sceneStagePart } from "./emitStageArt";
import { captionsNode, railChapters } from "./emitCaptions";
import { nativeSupport } from "./emitSupport";
import { FORMAT_SIZE, NATIVE_FONT_FILES, NativeUnsupportedError, type EmitInput, type EmitResult, type MeasureFont, type MeasureRun, type NativeFormat, type PackageFile } from "./emitTypes";

export { NATIVE_FONT_FILES, NativeUnsupportedError, nativeSupport };
export type { EmitResult, MeasureReport, MeasureRequest, Measurer, NativeFormat } from "./emitTypes";

/** Emits the overlay and stage for one format, given a text measurer callback pair and, for a Three film, its emitted stage. */
function build(input: EmitInput, width_: LayoutCtx["width_"], metrics: LayoutCtx["metrics"], stage3d?: EmittedStage3d): Built {
  const { film, format } = input;
  const scene = film.scene;
  const { width, height } = FORMAT_SIZE[format];
  const theme = BACKGROUND_THEMES[film.theme?.background ?? "paper-white"] ?? BACKGROUND_THEMES["paper-white"];
  const tokens = tokensFor(theme);
  const layout = layoutFor(width, height);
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
  const needsFallback = filmNeedsFallbackFont(film, input.svgSources);
  const fonts: Asset[] = [
    ...SANS_WEIGHTS.map((w): Asset => ({ kind: "font", id: sansId(w), path: "fonts/Geist-latin.ttf", family: "Geist", weight: w })),
    ...MONO_WEIGHTS.map((w): Asset => ({ kind: "font", id: monoId(w), path: "fonts/JetBrainsMono-latin.ttf", family: "JetBrains Mono", weight: w })),
    ...(usesSerif(input) ? [{ kind: "font", id: SERIF_FONT_ID, path: "fonts/SourceSerif4-Italic-latin.ttf", family: SERIF, weight: 400 } as Asset] : []),
    ...(needsFallback ? FALLBACK_WEIGHTS.map((w): Asset => ({ kind: "font", id: fallbackId(w), path: "fonts/NotoSansDevanagari-devanagari.ttf", family: FALLBACK_FAMILY, weight: w })) : []),
  ];
  const stagePart = scene
    ? sceneStagePart(input, scene, frozen, storyLast, last, frameScale, fonts, stage3d)
    : nodeGraphStagePart({ film, timeline, width, height, fps, accent, muted: ctx.tokens.muted, canvasColor: canvasBehindGraph(theme, ctx.tokens.canvas), theme, frozen, frameScale, last, fonts,
      measure: width_, metrics, fontId: (family, weight) => (family === "sans" ? sansId(weight) : monoId(weight)) });

  const overlay: Node[] = [];
  const { shutter, particles, transition, titles } = film.effects ?? {};
  const lanes = filmLaneState(film);

  // Honour hidden shot lanes on the stage artwork and its theme texture without shortening the timeline.
  const shotVisible = (shot: Shot) => !lanes.isHidden(shot.layerId ?? CONVERTED_LAYER_IDS.animation);
  const allShotsHidden = timeline.length > 0 && timeline.every((t) => !shotVisible(t.shot));
  const someShotsHidden = !allShotsHidden && timeline.some((t) => !shotVisible(t.shot));
  const stageOpacityTrack = someShotsHidden
    ? [{ property: "opacity" as const, keyframes: linearKeyframes((f) => (shotVisible(shotAt(timeline, frozen(f)).shot) ? 1 : 0), 0, last) }]
    : null;
  const stage3dSpan = someShotsHidden ? stage3dVisibleSpan(total, (f) => shotVisible(shotAt(timeline, frozen(f)).shot)).visible : undefined;
  const stageNodes: Node[] = allShotsHidden
    ? []
    : stageOpacityTrack
      ? stagePart.stage.some((n) => n.kind === "stage3d")
        ? stagePart.stage.map((n, idx) =>
            n.kind === "stage3d"
              ? stage3dSpan
                ? { ...n, visible: stage3dSpan }
                : n
              : { kind: "group", id: `stage-visibility-${idx}`, x: 0, y: 0, scale: 1, rotation: 0, tracks: stageOpacityTrack, children: [n] },
          )
        : [{ kind: "group", id: "stage-visibility", x: 0, y: 0, scale: 1, rotation: 0, tracks: stageOpacityTrack, children: stagePart.stage }]
      : stagePart.stage;

  // Real archival paper grain on scene films for paper-white, parchment and charcoal themes: placed at the base of the overlay
  // so it textures the scene stage and sits under uploaded clips, cards, captions and chrome.
  const rawScenePaper = !allShotsHidden && scene && theme.gridType === "paper-fibers" ? themeTexture(theme, width, height, holdScale, last) : null;
  const scenePaper = rawScenePaper && stageOpacityTrack
    ? {
        ...rawScenePaper,
        node: { kind: "group" as const, id: "scene-paper-visibility", x: 0, y: 0, scale: 1, rotation: 0, tracks: stageOpacityTrack, children: [rawScenePaper.node] },
      }
    : rawScenePaper;
  if (scenePaper) {
    overlay.push(scenePaper.node);
    ctx.extras.assets.push(scenePaper.asset);
    ctx.extras.files.push(scenePaper.file);
  }

  const needsFootageProbe =
    Boolean(film.videoClips?.some((c) => !lanes.isHidden(c.layerId ?? CONVERTED_LAYER_IDS.video) || (!c.muted && !lanes.isMuted(c.layerId ?? CONVERTED_LAYER_IDS.video))))
    || timeline.some((t) => isFootageHeroShot(t.shot) && (!lanes.isHidden(t.shot.layerId ?? CONVERTED_LAYER_IDS.animation) || !lanes.isMuted(t.shot.layerId ?? CONVERTED_LAYER_IDS.animation)));
  if (needsFootageProbe && !input.probeFootage) throw new Error("the film plays footage, and the emitter was given no way to read it");

  // Imported video clips sit above the stage (scene or node-graph canvas, and scene paper grain) and under shot cards, titles,
  // overlays and chrome, inside 2D motion blur and shot cuts, following the film's frame scale and camera roll.
  const videoClips = film.videoClips?.length
    ? videoClipLayer({
      film, format, width, height, fps, storyFrames, totalFrames: total, frameScale, rotationAt: stagePart.rotationAt,
      probe: input.probeFootage!, resolvePath: input.resolvePath,
    })
    : null;
  if (videoClips) {
    overlay.push(videoClips.node);
    for (const asset of videoClips.assets) {
      if (!ctx.extras.assets.some((a) => a.id === asset.id)) ctx.extras.assets.push(asset);
    }
    for (const file of videoClips.files) {
      if (!ctx.extras.files.some((f) => f.path === file.path)) ctx.extras.files.push(file);
    }
  }

  // When video clips sit over the stage, lift a stage fade or wipe right above them so it covers both stage and footage while
  // keeping cards, titles and chrome on top. Without video clips, emit the stage transition directly as before.
  const liftedTransition = videoClips && transition && !transition.coverTitles ? overlayTransitionNode(transition, format, width, height, total) : null;
  if (liftedTransition) overlay.push(liftedTransition);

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
  const hasVisibleOverlayClip = Boolean(film.overlayClips?.some((c) => !lanes.isHidden(c.layerId ?? layerIdForOverlayKind(c.kind))));
  if (hasVisibleOverlayClip && !input.probeImage) throw new Error("the film has overlay clips, and the emitter was given no way to read their images");
  const overlayClips = hasVisibleOverlayClip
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

  for (const [i, title] of (titles ?? []).entries()) {
    const { text, fromFrame, toFrame, glyphTracks, color } = title;
    const fontSize = title.size * Math.min(width, height);
    const h = fontSize * 1.2;
    overlay.push({
      kind: "text", id: `effect-title-${i}`, text, color, font: sansId(600), align: "center",
      lineHeight: 1.2, letterSpacing: 0, tracks: [], visible: { fromFrame, toFrame }, glyphTracks,
      placement: { [format]: { x: (title.x - 0.5) * width, y: title.y * height - h / 2, w: width, h, fontSize } },
    });
  }
  const chromeStart = overlay.length;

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
  // Shutter samples must end before the first sharp overlay. Keep the historical paint order otherwise.
  overlay.splice(shutter || film.cuts || transition?.coverTitles ? chromeStart : overlay.length, 0, {
    kind: "rect", id: "edge-hairline", radius: 0, tracks: [],
    stroke: { color: cssColor(theme.hairline), width: 1 },
    placement: { [format]: { x: 0.5, y: 0.5, w: width - 1, h: height - 1 } },
  });

  // The theme texture under a node-graph canvas (drawn in the `/7` underlay, pushed with the stage by the end card but not
  // drifted). Scene films on paper-fibers themes carry their paper grain at the base of the overlay (`scenePaper` above) so
  // it is not hidden behind the scene's opaque ground; blueprint and dot-grid stay node-graph-only.
  const rawTexture = allShotsHidden || film.scene ? null : themeTexture(theme, width, height, holdScale, last);
  const texture = rawTexture && stageOpacityTrack
    ? {
        ...rawTexture,
        node: { kind: "group" as const, id: "underlay-visibility", x: 0, y: 0, scale: 1, rotation: 0, tracks: stageOpacityTrack, children: [rawTexture.node] },
      }
    : rawTexture;

  const audio = resolveAudio(film, delivery, input.probeFootage);
  // A device drawn as its own SVG in a card puts an svg node in the overlay, which `/8` allows (a strict superset of `/7`);
  // footage puts a video node there, which `/9` adds (a strict superset of `/8`).
  const footage = ctx.extras.assets.some((a) => a.kind === "video");
  const overlaySvg = ctx.extras.assets.length > 0;
  // An image overlay (overlay clip or scene paper grain) puts an image node in the overlay, which `/11` adds (a strict superset of `/10`).
  const overlayImage = overlayClips !== null || scenePaper !== null;
  // A footage hero in an inset or anchored panel is clipped to it by a group clip, which `/12` adds (a strict superset of `/11`).
  const clipped = hasGroupClip(overlay);
  // A lit Three stage carries the stage3d node's `lit` look, which `/13` adds (a strict superset of `/12`).
  const lit = stageNodes.some((n) => n.kind === "stage3d" && n.lit !== undefined);
  const schema = film.cuts || transition?.coverTitles !== undefined ? RENDER_IR_VERSION_14 : lit ? RENDER_IR_VERSION_13 : clipped ? RENDER_IR_VERSION_12 : overlayImage ? RENDER_IR_VERSION_11 : stagePart.schema === RENDER_IR_VERSION_10 ? RENDER_IR_VERSION_10 : footage ? RENDER_IR_VERSION_9 : overlaySvg ? RENDER_IR_VERSION_8 : texture ? RENDER_IR_VERSION_7 : film.effects ? RENDER_IR_VERSION_EFFECTS : stagePart.schema;
  const ir: RenderIr = {
    schema,
    film: { id: film.id, fps, durationFrames: total },
    scene: stagePart.sceneSize,
    formats: { [format]: { width, height } },
    background: ctx.tokens.canvas,
    assets: [...stagePart.assets, ...(texture ? [texture.asset] : []), ...ctx.extras.assets, ...audio.assets],
    camera: stagePart.camera,
    ...(shutter ? { shutter } : {}),
    ...(film.cuts ? { cuts: film.cuts } : {}),
    ...(particles ? { particles } : {}),
    ...(transition && (!videoClips || transition.coverTitles) ? { transition } : {}),
    // Every document from `/7` on carries the underlay list (empty when there is no texture).
    ...(Number(schema.split("/")[1]) >= 7 ? { underlay: texture ? [texture.node] : [] } : {}),
    stage: stageNodes,
    overlay,
    audio: audio.clips,
  };
  return { ir, files: [...stagePart.files, ...(texture ? [texture.file] : []), ...ctx.extras.files], audioSources: audio.sources };
}

/** Whether any group in a node tree clips its children (a `/12` group clip). */
function hasGroupClip(nodes: Node[]): boolean {
  return nodes.some((n) => n.kind === "group" && (n.clip !== undefined || hasGroupClip(n.children)));
}

/**
 * Emits a fade or wipe transition as a full-frame overlay rectangle right above `video-clips` so stage transitions cover
 * imported footage as well as the drawn stage while staying under shot cards, titles and chrome (and inside 2D shutter).
 */
function overlayTransitionNode(
  transition: NonNullable<NonNullable<Film["effects"]>["transition"]>,
  format: NativeFormat,
  width: number,
  height: number,
  total: number,
): Node | null {
  const { kind, direction, startFrame, durationFrames, color } = transition;
  const end = startFrame + durationFrames;
  const base = { kind: "rect" as const, id: "effect-transition", fill: color, radius: 0, placement: { [format]: { x: 0, y: 0, w: width, h: height } } };
  if (direction === "in") {
    const toFrame = Math.min(total, end);
    if (toFrame <= 0) return null;
    if (startFrame >= total) return { ...base, visible: { fromFrame: 0, toFrame: total }, tracks: [] };
    const ratio = (toFrame - startFrame) / durationFrames;
    if (kind === "fade") {
      const keyframes = startFrame > 0
        ? [{ frame: 0, value: 1, ease: "hold" as const }, { frame: startFrame, value: 1, ease: "linear" as const }, { frame: toFrame, value: 1 - ratio }]
        : [{ frame: 0, value: 1, ease: "linear" as const }, { frame: toFrame, value: 1 - ratio }];
      return { ...base, visible: { fromFrame: 0, toFrame }, tracks: [{ property: "opacity", keyframes }] };
    }
    const keyframes = startFrame > 0
      ? [{ frame: 0, value: 0, ease: "hold" as const }, { frame: startFrame, value: 0, ease: "linear" as const }, { frame: toFrame, value: width * ratio }]
      : [{ frame: 0, value: 0, ease: "linear" as const }, { frame: toFrame, value: width * ratio }];
    return { ...base, visible: { fromFrame: 0, toFrame }, tracks: [{ property: "x", keyframes }] };
  }
  if (startFrame >= total) return null;
  const toFrame = Math.min(total, end);
  const ratio = (toFrame - startFrame) / durationFrames;
  if (kind === "fade") {
    return {
      ...base,
      visible: { fromFrame: startFrame, toFrame: total },
      tracks: [{ property: "opacity", keyframes: [{ frame: startFrame, value: 0, ease: "linear" }, { frame: toFrame, value: ratio }] }],
    };
  }
  return {
    ...base,
    visible: { fromFrame: startFrame, toFrame: total },
    tracks: [{ property: "x", keyframes: [{ frame: startFrame, value: -width, ease: "linear" }, { frame: toFrame, value: -width + width * ratio }] }],
  };
}

/** One build of a document, with the generated package files its stage needs (a node-graph film's canvas artwork) and the sound files its mix plays. */
interface Built {
  ir: RenderIr;
  files: PackageFile[];
  audioSources: ReturnType<typeof resolveAudio>["sources"];
}

/** The last frame the scene shows in a format: the story holds its last frame through the end card, and the scene its own. */
function sceneLastFrame(film: Film, format: NativeFormat, scene: Scene): number {
  const storyLast = Math.max(0, deliveryTimeline(film, format).storyFrames - 1);
  return Math.min(storyLast, scene.durationFrames - 1);
}

/** A prober that reads each source once: the answer of the first call is kept (a probe hashes files, and the layout runs twice). */
function memoBySrc<T>(probe: (src: string) => T): (src: string) => T {
  const probes = new Map<string, T>();
  return (src) => probes.get(src) ?? (probes.set(src, probe(src)), probes.get(src)!);
}

/** Computes the tightest `[fromFrame, toFrame)` span enclosing visible frames and whether any hidden gap sits inside it. */
function stage3dVisibleSpan(totalFrames: number, frameVisible: (f: number) => boolean): { visible?: { fromFrame: number; toFrame: number }; hasHiddenGap: boolean } {
  let first = -1;
  let last = -1;
  for (let f = 0; f < totalFrames; f++) {
    if (frameVisible(f)) {
      if (first < 0) first = f;
      last = f;
    }
  }
  if (first < 0) return { hasHiddenGap: false };
  let hasHiddenGap = false;
  for (let f = first + 1; f < last; f++) {
    if (!frameVisible(f)) {
      hasHiddenGap = true;
      break;
    }
  }
  const visible = first > 0 || last < totalFrames - 1 ? { fromFrame: first, toFrame: last + 1 } : undefined;
  return { visible, hasHiddenGap };
}

/** Normalizes drawn text inside a Render IR node tree to NFC so decomposed Unicode (e.g. e + U+0301) draws identically to precomposed letters. */
function normalizeNodeTreeNfc(nodes: Node[]): Node[] {
  return nodes.map((node): Node => {
    if (node.kind === "text") {
      const text = node.text.normalize("NFC");
      return text === node.text ? node : { ...node, text };
    }
    if (node.kind === "captions") {
      let changed = false;
      const words = node.words.map((w) => {
        const text = w.text.normalize("NFC");
        if (text !== w.text) changed = true;
        return text === w.text ? w : { ...w, text };
      });
      return changed ? { ...node, words } : node;
    }
    if (node.kind === "rail") {
      let changed = false;
      const chapters = node.chapters.map((c) => {
        const title = c.title.normalize("NFC");
        if (title !== c.title) changed = true;
        return title === c.title ? c : { ...c, title };
      });
      return changed ? { ...node, chapters } : node;
    }
    if (node.kind === "endCard") {
      const copy = {
        label: node.copy.label.normalize("NFC"),
        headline: node.copy.headline.normalize("NFC"),
        likeLabel: node.copy.likeLabel.normalize("NFC"),
        subscribeLabel: node.copy.subscribeLabel.normalize("NFC"),
        handle: node.copy.handle.normalize("NFC"),
      };
      return { ...node, copy };
    }
    if (node.kind === "group") {
      return { ...node, children: normalizeNodeTreeNfc(node.children) };
    }
    return node;
  });
}

/** Emits a validated Render IR for one format of a film and lists the package files it references. */
export function emitRenderIr(input: EmitInput): EmitResult {
  const reasons = nativeSupport(input.film, input.format);
  if (reasons.length) throw new NativeUnsupportedError(reasons);
  // Both layout passes below read each clip and image; each is probed (and hashed) once.
  if (input.probeFootage) input = { ...input, probeFootage: memoBySrc(input.probeFootage) };
  if (input.probeImage) input = { ...input, probeImage: memoBySrc(input.probeImage) };
  const threeScene = input.film.scene?.renderer === "three" ? input.film.scene : undefined;
  // The stage is evaluated once: both layout passes below share it.
  let stage3d: EmittedStage3d | undefined;
  if (threeScene) {
    const timeline = buildTimeline(input.film);
    const delivery = deliveryTimeline(input.film, input.format, { timeline });
    const storyLast = Math.max(0, delivery.storyFrames - 1);
    const lanes = filmLaneState(input.film);
    const shotVisible = (shot: Shot) => !lanes.isHidden(shot.layerId ?? CONVERTED_LAYER_IDS.animation);
    const allShotsHidden = timeline.length > 0 && timeline.every((t) => !shotVisible(t.shot));
    if (!allShotsHidden) {
      const someShotsHidden = timeline.some((t) => !shotVisible(t.shot));
      const frameVisible = (f: number) => shotVisible(shotAt(timeline, Math.min(f, storyLast)).shot);
      const { hasHiddenGap } = someShotsHidden ? stage3dVisibleSpan(delivery.totalFrames, frameVisible) : { hasHiddenGap: false };
      stage3d = hasHiddenGap
        ? emitStage3d(threeScene, storyLast + 1, { frameVisible })
        : emitStage3d(threeScene, sceneLastFrame(input.film, input.format, threeScene) + 1);
    }
  }
  const needsFallback = filmNeedsFallbackFont(input.film, input.svgSources);
  const fonts: MeasureFont[] = [
    ...SANS_WEIGHTS.map((w) => ({ id: sansId(w), path: input.resolvePath(NATIVE_FONT_FILES.sans), family: "Geist", weight: w })),
    ...MONO_WEIGHTS.map((w) => ({ id: monoId(w), path: input.resolvePath(NATIVE_FONT_FILES.mono), family: "JetBrains Mono", weight: w })),
    ...(usesSerif(input) ? [{ id: SERIF_FONT_ID, path: input.resolvePath(NATIVE_FONT_FILES.serif), family: SERIF, weight: 400 }] : []),
    ...(needsFallback ? FALLBACK_WEIGHTS.map((w) => ({ id: fallbackId(w), path: input.resolvePath(NATIVE_FONT_FILES.devanagari), family: FALLBACK_FAMILY, weight: w })) : []),
  ];
  // Layout is pure, so it runs once to collect what it measures, then again with the answers.
  // Normalize text to NFC before measuring so decomposed input (e.g. e + U+0301) gets the exact same widths as precomposed text.
  const runs = new Map<string, MeasureRun>();
  const queries = new Map<string, { font: string; size: number }>();
  const nfcRun = (r: MeasureRun): MeasureRun => {
    const text = r.text.normalize("NFC");
    return text === r.text ? r : { ...r, text };
  };
  const runKey = (r: MeasureRun) => JSON.stringify([r.text.normalize("NFC"), r.font, r.size, r.letterSpacing]);
  const queryKey = (font: string, size: number) => JSON.stringify([font, size]);
  build(
    input,
    (r) => (runs.set(runKey(r), nfcRun(r)), 1),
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
  const normalizedIr: RenderIr = {
    ...built.ir,
    ...(built.ir.underlay ? { underlay: normalizeNodeTreeNfc(built.ir.underlay) } : {}),
    stage: normalizeNodeTreeNfc(built.ir.stage),
    overlay: normalizeNodeTreeNfc(built.ir.overlay),
  };
  const checked = validateRenderIr(normalizedIr);
  if (!checked.ok) throw new Error(`the emitted Render IR is invalid: ${JSON.stringify(checked.error)}`);

  const normalizedFiles = built.files.map((file) => ("text" in file ? { ...file, text: file.text.normalize("NFC") } : file));
  const files: PackageFile[] = [
    { path: "fonts/Geist-latin.ttf", from: input.resolvePath(NATIVE_FONT_FILES.sans) },
    { path: "fonts/JetBrainsMono-latin.ttf", from: input.resolvePath(NATIVE_FONT_FILES.mono) },
    ...(usesSerif(input) ? [{ path: "fonts/SourceSerif4-Italic-latin.ttf", from: input.resolvePath(NATIVE_FONT_FILES.serif) }] : []),
    ...(needsFallback ? [{ path: "fonts/NotoSansDevanagari-devanagari.ttf", from: input.resolvePath(NATIVE_FONT_FILES.devanagari) }] : []),
    ...normalizedFiles,
  ];
  if (stage3d) files.push({ path: STAGE_MESH_PATH, bytes: stage3d.meshBytes });
  for (const a of built.audioSources) files.push({ path: a.path, from: input.resolvePath(a.source) });
  return { ir: checked.ir, files };
}
