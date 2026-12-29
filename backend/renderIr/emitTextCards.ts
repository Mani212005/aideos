/**
 * File Description: The text cards of the Render IR emitter: the blocks of a panel as flex items of its column, the text cards of every shot with a panel (a `frame` shot's blocks over a scrim band on a scene, an `inset` shot's panel and its blocks, an `anchor` shot's growing panel) and the footage heroes (a full-screen hero's video, scrim and caption, or one on an anchored panel), each visible while its shot is on screen.
 * Inputs and outputs: a card's layout context, the delivery timeline, the story's length and the film's total frames -> the nodes of every shot's cards in render pixels, with their entrances and the footage they place; a layout that was not measured is refused as unsupported.
 * Used by: backend/renderIr/emit.ts (build).
 */
import { type Block, type Shot } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, filmLaneState } from "../../src/dl/convertFilm";
import { filmCaptionsOff } from "../../src/dl/productionControls";
import { type TimedShot } from "../../src/dl/camera";
import { BACKGROUND_THEMES } from "../../src/dl/tokens";
import { captionCardRect, resolveCaptionPlacement } from "../../src/dl/captionPlacement";
import { getFullScreenHeroLayout } from "../../src/dl/fullScreenHeroLayout";
import { type Node } from "./schema";
import { hexAlpha, linearKeyframes, motionTrack } from "./irValues";
import { mathLayout, mathNodes } from "./emitMath";
import { blinkNormalLineHeight } from "./emitSerifFlow";
import { matrixGridLayout, matrixGridNode } from "./emitMatrixGrid";
import { distributionHeight, distributionNode, distributionNoteRefusal } from "./emitDistribution";
import { layoutColumn, type ColumnItem, type ColumnLayout } from "./emitColumn";
import { panelClipBox, panelFace, panelScrim, panelShadow } from "./emitPanel";
import { PANEL_GAP_GRID, stagePanelAt, type PanelRect, type StagePanel } from "../../src/dl/stagePanel";
import { isSimpleBlock, simpleBlockLayout, simpleBlockNode } from "./emitCards";
import { footageAsset, footagePackagePath, heroBlockOf, heroMediaRect, heroPanelAt, isFootageHeroShot, snappedPanelRect, sourceFrameAt } from "./emitFootage";
import { monoId, type LayoutCtx } from "./emitCard";
import { bodyLayout, bodyNodes } from "./emitBody";
import { textRevealLayout, textRevealNodes } from "./emitTextReveal";
import { statCounterHeight, statCounterNodes } from "./emitStatCounter";
import { tokenStripLayout, tokenStripNodes } from "./emitTokenStrip";
import { layerStackNodes } from "./emitLayerStack";
import { insetContentRect, insetMotion, insetPanel, panelContentBox, panelFrame, stageRect } from "./emitPanelLayout";
import { attentionArcsNodes, plotNodes, scaleBarNodes, vectorSpaceNodes } from "./emitSvgDevices";
import { NativeUnsupportedError } from "./emitTypes";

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

/**
 * The text cards of every shot with a panel: a `frame` shot's blocks (over a scrim band on a scene), an `inset` shot's panel and
 * its blocks, and an `anchor` shot's growing panel (anchorPanel), each visible while the shot is on screen.
 */
export function textCards(ctx: LayoutCtx, timeline: TimedShot[], storyFrames: number, total: number): Node[] {
  const cards: Node[] = [];
  const lanes = filmLaneState(ctx.film);
  const rect = stageRect(ctx);
  const canvas = ctx.tokens.canvas;
  for (const t of timeline) {
    const shot: Shot = t.shot;
    if (lanes.isHidden(shot.layerId ?? CONVERTED_LAYER_IDS.animation)) continue;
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
    const border = snappedPanelRect(run.panel.rect);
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
  const size = layout.label(14);
  const captions = !filmCaptionsOff(ctx.film);
  const heroLayout = getFullScreenHeroLayout({
    ...layout,
    labelHeight: size * 1.6,
    captionRect: captions ? captionCardRect(ctx.format, width, height, resolveCaptionPlacement(ctx.film, ctx.format, t.shot.id), 2, ctx.film.captionSize) : undefined,
  });
  const nodes: Node[] = [
    { kind: "rect", id: `${id}-ground`, fill: canvas, radius: 0, tracks: [], placement: full },
    { kind: "video", id: `${id}-video`, asset: assetId, frames, tracks: [], placement: { [ctx.format]: heroMediaRect(panel.w, panel.h, probe.width, probe.height, panel.x, panel.y) } },
    {
      // Each stop sits at a whole percent, as the hero's CSS gradient wrote it.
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
