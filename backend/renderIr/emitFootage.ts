/**
 * File Description: Footage in the Render IR emitter (native Phase 2 steps P2.7 and P2.7c): which shots hold a footage hero (the full-screen AnalogyInset `footageWiring.ts` wires a finished B-roll or an imported clip into) on a `frame` or `anchor` stage, why a hero form is not drawn natively (a hero on an `inset` stage is not a valid film), the panel Film.tsx's `Stage` gives the hero at a film frame (the whole frame, or the anchored panel growing from its seed, with its open and close fade), how Blink lays out and pixel-snaps that panel and the hero's `object-fit: cover` frame image inside it (LayoutUnit arithmetic and pixel snapping), which source frame Remotion's `<OffthreadVideo>` shows at a film frame (its time, then the compositor's nearest presentation time), and the video asset a probed clip becomes. Pure functions; the clip's probe comes from the caller.
 * Inputs and outputs: shots, films, timelines, frame sizes and a clip's probe -> refusal reasons, the hero block, the hero's panel at a frame, pixel-snapped panel and media rects, source frame indices and the `/9` video asset.
 * Used by: backend/renderIr/emit.ts (nativeSupport and the text cards), backend/renderIr/emitClipLanes.ts (footage sound), backend/nativeRenderer.ts (the probe's shape), backend/renderIr/emitFootage.test.ts.
 */

import type { Block, Film, Shot } from "../../src/dl/schema";
import { resolveCaptionPlacement } from "../../src/dl/captionPlacement";
import { camAt, lookBox, projectBox, type TimedShot } from "../../src/dl/camera";
import type { Format } from "../../src/dl/fullScreenHeroLayout";
import { easeExpo, frames, MS } from "../../src/dl/motion";
import type { Asset } from "./schema";

/** The AnalogyInset block. */
export type AnalogyInsetBlock = Extract<Block, { c: "AnalogyInset" }>;

/** What the emitter needs to know about a clip, read from the file by the caller (backend/nativeRenderer.ts `probeFootage`). */
export interface FootageProbe {
  /** The file's sha256, the pin the renderer checks. */
  sha256: string;
  /** Coded size in pixels. */
  width: number;
  height: number;
  /** Presentation timestamps of every frame, sorted, in the stream's time base. */
  pts: number[];
  /** The stream's time base as [numerator, denominator]. */
  timeBase: [number, number];
  /** The colour conversion Remotion's compositor applies to it. */
  color: { matrix: "bt601" | "bt709"; range: "limited" | "full" };
  /** Whether the file holds a sound track, which Remotion mixes into the film wherever an `<OffthreadVideo>` plays it unmuted (P2.7b). */
  sound: boolean;
}

/** Reads a clip's probe by its repo-relative path; throws when the clip cannot be drawn natively (the caller's refusal). */
export type FootageProber = (repoRelative: string) => FootageProbe;

/** Remotion's test for a video source (`devices.tsx` AnalogyInset `isVideo`). */
const VIDEO_SRC = /\.(mp4|webm|mov)$/i;

/** The full-screen AnalogyInset of a shot (Film.tsx `hasHero`), if any. */
export function heroBlockOf(shot: Shot): AnalogyInsetBlock | undefined {
  return shot.blocks.find((b): b is AnalogyInsetBlock => b.c === "AnalogyInset" && Boolean(b.fullScreenHero));
}

/** The stages a footage hero is drawn natively on: the frame panel (P2.7) and the anchored panel (P2.7c). */
const HERO_STAGES: ReadonlySet<string> = new Set(["frame", "anchor"]);

/** Whether a shot holds a footage hero the native renderer draws: a full-screen AnalogyInset playing a video file on a `frame` or `anchor` stage. */
export function isFootageHeroShot(shot: Shot): boolean {
  const hero = heroBlockOf(shot);
  return HERO_STAGES.has(shot.stage) && hero !== undefined && footageHeroBlockReasons(hero).length === 0 && shot.blocks.filter((b) => b.c === "AnalogyInset").length === 1;
}

/** Why a full-screen AnalogyInset block is not a footage hero drawn natively (empty when it is one). */
function footageHeroBlockReasons(b: AnalogyInsetBlock): string[] {
  const reasons: string[] = [];
  if (b.framesDir) reasons.push("a full-screen AnalogyInset played from a frames directory is not drawn natively yet");
  else if (!b.src) reasons.push("a full-screen AnalogyInset with no source is not drawn natively yet");
  else if (!VIDEO_SRC.test(b.src)) reasons.push("a full-screen AnalogyInset showing a still image is not drawn natively yet");
  if (b.delayFrames) reasons.push("a full-screen AnalogyInset that starts after its shot does is not measured against Remotion yet");
  return reasons;
}

/**
 * Why a shot's AnalogyInset blocks keep the film off the native renderer, or none. Film.tsx draws a full-screen AnalogyInset
 * that plays a video over its whole panel: the frame on a `frame` stage (P2.7) and the anchored panel on an `anchor` stage
 * (P2.7c); nothing of a `none` stage is drawn (P2.5e) except the frames-directory hero, which `Dynamic3DHeroOverlay` draws on any
 * stage. A hero on an `inset` stage is not a valid film (the film schema keeps the inset region for one device or counter, so
 * Remotion refuses the film too) and stays refused. Every other AnalogyInset form stays on Remotion. The hero's caption is set
 * in the panel from its left margin, so one that would wrap in the narrowest panel the shot shows is not measured.
 */
export function analogyInsetReasons(film: Film, timeline: TimedShot[], t: TimedShot, format: Format, labelFontSize: number, marginLeft: number, size: { width: number; height: number }): string[] {
  const shot = t.shot;
  const insets = shot.blocks.filter((b): b is AnalogyInsetBlock => b.c === "AnalogyInset");
  if (insets.length === 0) return [];
  if (insets.some((b) => b.fullScreenHero && b.framesDir && !b.src)) return [`shot ${shot.id}: a full-screen AnalogyInset played from a frames directory is not drawn natively yet`];
  if (shot.stage === "none") return [];
  const hero = heroBlockOf(shot);
  if (!hero) return [`shot ${shot.id}: an AnalogyInset that is not full-screen is not drawn natively yet`];
  if (insets.length > 1) return [`shot ${shot.id}: more than one AnalogyInset in a shot is not drawn natively yet`];
  const reasons = footageHeroBlockReasons(hero).map((r) => `shot ${shot.id}: ${r}`);
  if (shot.stage === "inset") reasons.push(`shot ${shot.id}: a footage hero on a stage "inset" panel is not a valid film (the film schema keeps the inset region for one device or counter, never a full-screen hero), so Remotion cannot render it either`);
  else if (!HERO_STAGES.has(shot.stage)) reasons.push(`shot ${shot.id}: a footage hero on a stage "${shot.stage}" panel is not drawn natively yet`);
  if (reasons.length > 0 && !HERO_STAGES.has(shot.stage)) return reasons;
  // The caption is one uppercase JetBrains Mono line (0.6 em advance plus 0.14 em letter spacing per glyph) set from the
  // panel's left margin; one that would wrap at the panel's edge in any frame of the shot is not measured.
  const captionWidth = hero.caption.length * (0.6 + 0.14) * labelFontSize;
  let panelWidth = Infinity;
  for (let f = t.from; f < t.to; f++) panelWidth = Math.min(panelWidth, heroPanelAt(film, timeline, t, f, size).rect.w);
  if (captionWidth > panelWidth - marginLeft) reasons.push(`shot ${shot.id}: a footage hero caption about ${Math.round(captionWidth)} px wide would wrap in its ${Math.round(panelWidth)} px panel, which is not measured against Remotion yet`);
  if (heroCaptionSide(film, format, shot.id) === undefined) reasons.push(`shot ${shot.id}: a footage hero caption that moves between the top and bottom margins is not measured against Remotion yet`);
  return reasons;
}

/** A rectangle in render pixels. */
export interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The panel a footage hero fills at one film frame: its box in render pixels (Film.tsx's unsnapped `left`, `top`, `width`, `height`) and the panel's opacity. */
export interface HeroPanel {
  rect: PanelRect;
  opacity: number;
}

/** Film.tsx's `CLOSE_MS`: how long a panel takes to close at the end of its shot. */
const PANEL_CLOSE_MS = 420;

/**
 * The panel Film.tsx's `Stage` gives a footage hero's shot at a film frame (`hasHero`): the whole frame on a `frame` stage; on an
 * `anchor` stage a panel that grows from its seed (a scene film: the frame
 * shrunk by 4% each side; a node-graph film: the box of the nodes the shot looks at, projected through the camera at the
 * shot's last frame) to the whole frame with the ease-out-expo `open` over the camera move and back over the shot's last
 * 420 ms (`close`). Off a cut (a `cut` move, the first shot or a `frame` stage) the panel's opacity is
 * `min(1, 1.4 * open) * (1 - close)`. Past the shot's last frame (the last shot, held under the end card) the panel stays as
 * Film.tsx froze it.
 */
export function heroPanelAt(film: Film, timeline: TimedShot[], t: TimedShot, frame: number, size: { width: number; height: number }): HeroPanel {
  const shot = t.shot;
  const { width, height } = size;
  const target = { x: 0, y: 0, w: width, h: height };
  const f = Math.min(frame, t.to - 1);
  const isCut = shot.move === "cut" || t.index === 0 || shot.stage === "frame";
  const openFrames = frames(MS.move, film.fps);
  const closeFrames = frames(PANEL_CLOSE_MS, film.fps);
  const open = isCut ? 1 : easeExpo((f - t.from) / openFrames);
  const close = isCut ? 0 : easeExpo((f - (t.to - closeFrames)) / closeFrames);
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const opacity = isCut ? 1 : clamp01(open * 1.4) * (1 - clamp01(close));
  if (shot.stage !== "anchor") return { rect: target, opacity };
  const seed = film.scene
    ? { x: target.x + target.w * 0.04, y: target.y + target.h * 0.04, w: target.w * 0.92, h: target.h * 0.92 }
    : projectBox(lookBox(film, shot), camAt(film, timeline, t.to - 1, size), size);
  const grow = clamp01(open) * (1 - clamp01(close));
  const mix = (a: number, b: number) => a + (b - a) * grow;
  return { rect: { x: mix(seed.x, target.x), y: mix(seed.y, target.y), w: mix(seed.w, target.w), h: mix(seed.h, target.h) }, opacity };
}

/**
 * Which margin the hero caption sits in (`getFullScreenHeroLayout`): the bottom one when the burned-in caption card sits in
 * the top half of the frame, else the top one. Film.tsx reads the card's placement at the active caption phrase's first
 * word, which may lie in the shot before; undefined when the two shots disagree (the side could change mid-shot).
 */
export function heroCaptionSide(film: Film, format: "long" | "reel", shotId: string): "top" | "bottom" | undefined {
  if (film.subtitles === false || film.captions === "off") return "top";
  const side = (id: string) => (resolveCaptionPlacement(film, format, id).y < 0.5 ? "bottom" : "top");
  const here = side(shotId);
  const index = film.shots.findIndex((s) => s.id === shotId);
  const before = index > 0 ? film.shots[index - 1].id : undefined;
  if (before !== undefined && side(before) !== here) return undefined;
  return here;
}

/** One Blink LayoutUnit is 1/64 px; values here are raw counts of it. */
const LU = 64;

/** A CSS pixel length as Blink stores it: a LayoutUnit count, truncated (`LayoutUnit(float)`). */
function toLU(px: number): number {
  return Math.trunc(px * LU);
}

/** Blink's `LayoutUnit::Round()`: the raw value plus half a unit, floored to whole pixels. */
function luRound(raw: number): number {
  return Math.floor((raw + LU / 2) / LU);
}

/** Blink's `SnapSizeToPixel`: a size snapped against its location's fraction, so the snapped box's far edge is the rounded far edge. */
function snapSize(size: number, location: number): number {
  const fraction = location % LU;
  return luRound(fraction + size) - luRound(fraction);
}

/** Blink's `ToPixelSnappedRect` of a box given in render pixels (laid out in LayoutUnits first): the box a panel paints and clips to. */
export function snappedPanelRect(r: PanelRect): PanelRect {
  const x = toLU(r.x), y = toLU(r.y);
  return { x: luRound(x), y: luRound(y), w: snapSize(toLU(r.w), x), h: snapSize(toLU(r.h), y) };
}

/**
 * Where Blink paints an `object-fit: cover` image with `object-position: 50% 45%` in a container of the given size at the
 * given origin (render pixels, laid out in LayoutUnits): `LayoutSize::FitToAspectRatio` grows the container to the image's
 * aspect in LayoutUnits (multiply, then divide, each truncated), the position is the percentage of the leftover space (a float
 * truncated to LayoutUnits) from the container's origin, and `ImagePainter` paints into the pixel-snapped rect
 * (`ToPixelSnappedRect`: location rounded, size snapped against the location's fraction).
 */
export function heroMediaRect(containerW: number, containerH: number, imageW: number, imageH: number, originX = 0, originY = 0): PanelRect {
  const cw = toLU(containerW), ch = toLU(containerH), iw = imageW * LU, ih = imageH * LU;
  const mul = (a: number, b: number) => Math.trunc((a * b) / LU);
  const div = (a: number, b: number) => Math.trunc((a * LU) / b);
  const widthScale = cw / iw, heightScale = ch / ih;
  // Grow: keep the axis whose scale is larger, derive the other.
  const [w, h] = widthScale > heightScale ? [cw, div(mul(cw, ih), iw)] : [div(mul(ch, iw), ih), ch];
  const offset = (available: number, percent: number) => Math.trunc(Math.fround((available / LU) * percent / 100) * LU);
  const x = toLU(originX) + offset(cw - w, 50), y = toLU(originY) + offset(ch - h, 45);
  return { x: luRound(x), y: luRound(y), w: snapSize(w, x), h: snapSize(h, y) };
}

/**
 * The source frame `<OffthreadVideo>` shows `relativeFrame` frames into its Sequence (playback rate 1, no trim): its time is
 * the frame over the film's fps (Remotion's `getExpectedMediaFrameUncorrected`), and the compositor picks the frame whose
 * presentation time is nearest that time in the stream's time base (truncated), the later one on a tie, the last frame past
 * the end. Measured against the compositor at 12.5, 15, 16, 24 and 29.97 fps.
 */
export function sourceFrameAt(probe: FootageProbe, relativeFrame: number, fps: number): number {
  const seconds = Math.max(0, relativeFrame / fps);
  const position = Math.trunc((seconds * probe.timeBase[1]) / probe.timeBase[0]);
  const pts = probe.pts;
  // The first frame at or after the position, then the nearer of it and the one before (ties to the later).
  let lo = 0, hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid] < position) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= pts.length) return pts.length - 1;
  if (lo === 0) return 0;
  return position - pts[lo - 1] < pts[lo] - position ? lo - 1 : lo;
}

/** Where a clip is staged inside the render package: by its pinned sha256 (and its extension), so a clip used twice is staged once. */
export function footagePackagePath(sha256: string, src: string): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(src)?.[1]?.toLowerCase() ?? "mp4";
  return `footage/${sha256}.${ext}`;
}

/** The `/9` video asset of a probed clip. */
export function footageAsset(id: string, probe: FootageProbe, src: string): Extract<Asset, { kind: "video" }> {
  return { kind: "video", id, path: footagePackagePath(probe.sha256, src), sha256: probe.sha256, width: probe.width, height: probe.height, frameCount: probe.pts.length, color: probe.color };
}
