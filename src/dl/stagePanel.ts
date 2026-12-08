/**
 * File Description: The one definition of a shot's stage panel (the box `Film.tsx`'s `Stage` draws a shot's blocks in), so the Remotion film view and the native Render IR emitter read the same geometry and timing: the panel's box at a film frame (the frame inside its margins on a `frame` or `anchor` stage, the format's inset region on an `inset` stage, the whole frame under a full-screen hero, and on an `anchor` stage off a cut a box that grows out of its seed and shrinks back into it), its opacity, when its content starts and how it fades in, and its chrome (border, corner, shadow, padding and the gap between its blocks).
 * Inputs and outputs: a film, its shot timeline, one timed shot, a film frame and the frame's size, format and margins -> the panel's state at that frame; a stage and a grid -> the panel's padding.
 * Used by: src/dl/Film.tsx (Stage), backend/renderIr/emit.ts (the text cards of the native renderer).
 */

import type { Block, Film, Shot } from "./schema";
import { camAt, lookBox, projectBox, type TimedShot } from "./camera";
import { easeExpo, frames, MS } from "./motion";
import { getInsetRegion, getStageCardRect, type Format } from "./fullScreenHeroLayout";

/** How long the panel takes to shrink back into its node. Exit beats entrance. */
export const PANEL_CLOSE_MS = 420;

/** The panel's drop shadow (CSS `box-shadow: 0 16px 40px rgba(0, 0, 0, 0.35)`), drawn on an `anchor` panel only. */
export const PANEL_SHADOW = { dx: 0, dy: 16, blur: 40, color: "rgba(0, 0, 0, 0.35)" } as const;

/** The gap between a panel's blocks, in grid units (its centred flex column). */
export const PANEL_GAP_GRID = 2.5;

/** The fraction of the camera move after which a panel's content starts fading in (it is in by the move's end). */
export const CONTENT_FADE_START = 0.55;

/** A box in render pixels. */
export interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The frame a panel is laid out in: its pixel size, its format and the layout's margins. */
export interface PanelFrame {
  width: number;
  height: number;
  format: Format;
  margin: { top: number; right: number; bottom: number; left: number };
}

/** A panel at one film frame. */
export interface StagePanel {
  /** The panel's border box, unsnapped (the `left`, `top`, `width` and `height` Film.tsx writes). */
  rect: PanelRect;
  /** The panel's own opacity: 1 on a cut, else `min(1, 1.4 * open) * (1 - close)`. */
  opacity: number;
  /** The content column's opacity: 1 on a cut or under a hero, else a linear fade over the last 45% of the camera move. */
  contentIn: number;
  /** The frame the panel's blocks start their own entrances on. */
  contentStart: number;
  /** A cut (a `cut` move, the film's first shot or a `frame` stage): the panel is drawn still, at its target box. */
  isCut: boolean;
  /** The shot holds a full-screen hero, so the panel is the whole frame with no chrome. */
  hasHero: boolean;
}

/** Whether a shot holds a full-screen hero plate (an AnalogyInset with `fullScreenHero`), which makes its panel the whole frame. */
export function shotHasHero(shot: Shot): boolean {
  return shot.blocks.some((b: Block) => b.c === "AnalogyInset" && Boolean(b.fullScreenHero));
}

/** Whether a shot's panel is drawn still (no open or close): a `cut` move, the film's first shot, or a `frame` stage. */
export function panelIsCut(t: TimedShot): boolean {
  return t.shot.move === "cut" || t.index === 0 || t.shot.stage === "frame";
}

/** The panel's content padding in pixels: none on a `frame` stage or under a hero, 3 grid on an inset, 5 grid otherwise. */
export function panelPadding(stage: Shot["stage"], hasHero: boolean, grid: number): number {
  if (stage === "frame" || hasHero) return 0;
  return grid * (stage === "inset" ? 3 : 5);
}

/** The box an `anchor` panel grows out of: a scene film's frame shrunk by 4% each side, or the box of the nodes the shot looks at under the camera at the shot's last frame. */
function anchorSeed(film: Film, timeline: TimedShot[], t: TimedShot, target: PanelRect, size: { width: number; height: number }): PanelRect {
  // A scene film has no visible node graph (its canvas is the scene), so a seed projected from the hidden nodes would grow the
  // panel from an empty spot; there the panel grows from its own centre instead.
  if (film.scene) return { x: target.x + target.w * 0.04, y: target.y + target.h * 0.04, w: target.w * 0.92, h: target.h * 0.92 };
  return projectBox(lookBox(film, t.shot), camAt(film, timeline, t.to - 1, size), size);
}

/**
 * The panel Film.tsx's `Stage` draws for a timed shot at a film frame (the caller passes the frame Film.tsx reads, which holds
 * the story's last frame through the end card). On a cut the panel holds its target box at full opacity. Off a cut its opacity
 * follows `open` (the ease-out-expo over the camera move from the shot's start) and `close` (the same ease over the shot's
 * last 420 ms), and an `anchor` panel's box also grows from its seed to its target with `open` and back with `close`.
 */
export function stagePanelAt(film: Film, timeline: TimedShot[], t: TimedShot, frame: number, size: PanelFrame): StagePanel {
  const shot = t.shot;
  const { width, height } = size;
  const openFrames = frames(MS.move, film.fps);
  const closeFrames = frames(PANEL_CLOSE_MS, film.fps);
  const isCut = panelIsCut(t);
  const open = isCut ? 1 : easeExpo((frame - t.from) / openFrames);
  const close = isCut ? 0 : easeExpo((frame - (t.to - closeFrames)) / closeFrames);

  // A shot containing a full-screen hero plate has no panel to speak of: the plate is the station, so it runs to the frame edge.
  const hasHero = shotHasHero(shot);
  const captions = film.subtitles !== false && film.captions !== "off";
  const target = hasHero ? { x: 0, y: 0, w: width, h: height } : getStageCardRect(size.format, width, height, size.margin, captions);
  // An inset device lives in the format's fixed region and shares the stage: the scene around it is neither dimmed nor covered.
  let rect: PanelRect = shot.stage === "inset" ? getInsetRegion(size.format, width, height) : target;
  const opacity = isCut ? 1 : Math.max(0, Math.min(1, open * 1.4)) * (1 - Math.max(0, Math.min(1, close)));

  if (shot.stage === "anchor") {
    const seed = anchorSeed(film, timeline, t, target, { width, height });
    const grow = Math.max(0, Math.min(1, open)) * (1 - Math.max(0, Math.min(1, close)));
    const mix = (a: number, b: number) => a + (b - a) * grow;
    rect = { x: mix(seed.x, target.x), y: mix(seed.y, target.y), w: mix(seed.w, target.w), h: mix(seed.h, target.h) };
  }

  const still = isCut || hasHero;
  const fadeFrom = t.from + openFrames * CONTENT_FADE_START;
  const fadeTo = t.from + openFrames;
  const contentIn = still ? 1 : Math.max(0, Math.min(1, (frame - fadeFrom) / (fadeTo - fadeFrom)));
  const contentStart = still ? t.from : t.from + Math.round(openFrames * CONTENT_FADE_START);
  return { rect, opacity, contentIn, contentStart, isCut, hasHero };
}
