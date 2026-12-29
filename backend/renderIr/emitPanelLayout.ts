/**
 * File Description: The panel and stage boxes of the Render IR emitter: the inset panel (its fill and hairline border), the frame a shot's panel is laid out in, the content box of a panel and the column box a shot's blocks are laid out in, where an inset panel's content is centred, the open and close motion of an inset panel, and a shot's text-card box.
 * Inputs and outputs: a card's layout context (or a layout, a format and a stage) and the timed shot -> the panel's nodes, boxes and opacity tracks in Render IR pixels.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport), backend/renderIr/emitTextCards.ts (the text cards), backend/renderIr/emitTokenStrip.ts and backend/renderIr/emitLayerStack.ts (panelColumnBox, for their width and height checks).
 */

import type { Shot } from "../../src/dl/schema";
import { filmCaptionsOff } from "../../src/dl/productionControls";
import type { TimedShot } from "../../src/dl/camera";
import { BACKGROUND_THEMES, type DLLayout } from "../../src/dl/tokens";
import { MS, frames } from "../../src/dl/motion";
import { getInsetRegion, getStageCardRect } from "../../src/dl/fullScreenHeroLayout";
import { CONTENT_FADE_START, panelPadding, stagePanelAt, type PanelFrame } from "../../src/dl/stagePanel";
import type { Node } from "./schema";
import { cssColor, motionTrack, rgbHex } from "./irValues";
import { type LayoutCtx } from "./emitCard";
import { FORMAT_SIZE, type NativeFormat } from "./emitTypes";

/**
 * The inset panel (Film.tsx `Stage` for an `inset` stage, P2.6a): the format's inset region as a CSS box with a 1 px hairline
 * border, filled with the theme's surface colour (CSS paints the background under the border), the border on its own band,
 * rounded by the card radius, no shadow. The render sizes it border-box (measured: its border box is exactly the region,
 * 1152 to 1823 on the long frame). Drawn on a cut shot.
 */
export function insetPanel(ctx: LayoutCtx, id: string): Node[] {
  const theme = BACKGROUND_THEMES[ctx.film.theme?.background ?? "paper-white"] ?? BACKGROUND_THEMES["paper-white"];
  const r = getInsetRegion(ctx.format, ctx.width, ctx.height);
  const radius = ctx.layout.radius.card;
  return [
    { kind: "rect", id: `${id}-panel`, fill: rgbHex(theme.surface), radius, tracks: [], placement: { [ctx.format]: { x: r.x, y: r.y, w: r.w, h: r.h } } },
    { kind: "rect", id: `${id}-panel-border`, radius: radius - 0.5, tracks: [], stroke: { color: cssColor(theme.hairline), width: 1 }, placement: { [ctx.format]: { x: r.x + 0.5, y: r.y + 0.5, w: r.w - 1, h: r.h - 1 } } },
  ];
}

/** The frame a shot's panel is laid out in (src/dl/stagePanel.ts): the format's size and the layout's margins. */
export function panelFrame(ctx: LayoutCtx): PanelFrame {
  return { width: ctx.width, height: ctx.height, format: ctx.format, margin: ctx.layout.margin };
}

/**
 * The content box of a panel whose border box is `border`: Film.tsx's inner column fills the panel inside its 1 px border,
 * border-box, so its content box is the box less the border and its padding on every side (a `frame` stage has neither: its
 * content box is its box).
 */
export function panelContentBox(border: { x: number; y: number; w: number; h: number }, stage: Shot["stage"], grid: number): { x: number; y: number; w: number; h: number } {
  if (stage === "frame") return border;
  const pad = panelPadding(stage, grid);
  return { x: border.x + 1 + pad, y: border.y + 1 + pad, w: border.w - 2 - 2 * pad, h: border.h - 2 - 2 * pad };
}

/**
 * The column box a shot's blocks are laid out in once its panel stands at its target (measured: an inset's counter is centred in
 * the region, as this gives): the stage card on a `frame` stage, the inset region less its border and 3 grid padding on an
 * `inset` stage, and the stage card less its border and 5 grid padding on an `anchor` stage. The width and height checks of
 * nativeSupport read it before anything is measured.
 */
export function panelColumnBox(layout: DLLayout, format: NativeFormat, stage: Shot["stage"], captions: boolean): { x: number; y: number; w: number; h: number } {
  const { width, height } = FORMAT_SIZE[format];
  const border = stage === "inset" ? getInsetRegion(format, width, height) : getStageCardRect(format, width, height, layout.margin, captions);
  return panelContentBox(border, stage, layout.grid);
}

/** Where an inset panel's content is centred: the inset region's content box. */
export function insetContentRect(ctx: LayoutCtx): { x: number; y: number; w: number; h: number } {
  return panelContentBox(getInsetRegion(ctx.format, ctx.width, ctx.height), "inset", ctx.layout.grid);
}

/**
 * The open and close of an inset panel on a shot that is not a cut (Film.tsx `Stage`, P2.6b, read from src/dl/stagePanel.ts):
 * the panel's opacity is `min(1, 1.4 * open) * (1 - close)`, `open` the ease-out-expo over the camera move from the shot's start
 * and `close` the same ease over the shot's last 420 ms; its content column fades in linearly from 55% of the move to its end, and
 * the blocks start their own entrance when that fade starts. Past the shot's last frame (the last shot, held under the end card)
 * the panel stays as Film.tsx froze it.
 */
export function insetMotion(ctx: LayoutCtx, timeline: TimedShot[], t: TimedShot): { panelTrack: ReturnType<typeof motionTrack>; contentTrack: ReturnType<typeof motionTrack>; contentStart: number } {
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

/** A shot's text-card box: the frame inside its margins (Film.tsx `Stage` for a `frame` stage). */
export function stageRect(ctx: LayoutCtx) {
  const captions = !filmCaptionsOff(ctx.film);
  return getStageCardRect(ctx.format, ctx.width, ctx.height, ctx.layout.margin, captions);
}
