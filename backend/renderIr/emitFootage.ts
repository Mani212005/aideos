/**
 * File Description: Footage in the Render IR emitter (native Phase 2 step P2.7): which shots hold a full-screen footage hero (the AnalogyInset `footageWiring.ts` wires a finished B-roll or an imported clip into), why a hero form is not drawn natively yet, where Blink paints the hero's `object-fit: cover` frame image (LayoutUnit arithmetic and pixel snapping), which source frame Remotion's `<OffthreadVideo>` shows at a film frame (its time, then the compositor's nearest presentation time), and the video asset a probed clip becomes. Pure functions; the clip's probe comes from the caller.
 * Inputs and outputs: shots, films, frame sizes and a clip's probe -> refusal reasons, the hero block, a pixel-snapped media rect, source frame indices and the `/9` video asset.
 * Used by: backend/renderIr/emit.ts (nativeSupport and the text cards), backend/renderIr/emitClipLanes.ts (footage sound), backend/nativeRenderer.ts (the probe's shape), backend/renderIr/emitFootage.test.ts.
 */

import type { Block, Film, Shot } from "../../src/dl/schema";
import { resolveCaptionPlacement } from "../../src/dl/captionPlacement";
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

/** Whether a shot holds a footage hero the native renderer draws: a full-screen AnalogyInset playing a video file on a `frame` stage. */
export function isFootageHeroShot(shot: Shot): boolean {
  const hero = heroBlockOf(shot);
  return shot.stage === "frame" && hero !== undefined && footageHeroBlockReasons(hero).length === 0 && shot.blocks.filter((b) => b.c === "AnalogyInset").length === 1;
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
 * that plays a video over the whole frame on a `frame` stage (P2.7); nothing of a `none` stage is drawn (P2.5e) except the
 * frames-directory hero, which `Dynamic3DHeroOverlay` draws on any stage. Every other AnalogyInset form stays on Remotion.
 */
export function analogyInsetReasons(film: Film, shot: Shot, format: "long" | "reel", labelFontSize: number, marginLeft: number, width: number): string[] {
  const insets = shot.blocks.filter((b): b is AnalogyInsetBlock => b.c === "AnalogyInset");
  if (insets.length === 0) return [];
  if (insets.some((b) => b.fullScreenHero && b.framesDir && !b.src)) return [`shot ${shot.id}: a full-screen AnalogyInset played from a frames directory is not drawn natively yet`];
  if (shot.stage === "none") return [];
  const hero = heroBlockOf(shot);
  if (!hero) return [`shot ${shot.id}: an AnalogyInset that is not full-screen is not drawn natively yet`];
  if (insets.length > 1) return [`shot ${shot.id}: more than one AnalogyInset in a shot is not drawn natively yet`];
  const reasons = footageHeroBlockReasons(hero).map((r) => `shot ${shot.id}: ${r}`);
  if (shot.stage !== "frame") reasons.push(`shot ${shot.id}: a footage hero on a stage "${shot.stage}" panel is not measured against Remotion yet`);
  // The caption is one uppercase JetBrains Mono line (0.6 em advance plus 0.14 em letter spacing per glyph) set from the
  // left margin; one that would wrap at the frame edge is not measured.
  const captionWidth = hero.caption.length * (0.6 + 0.14) * labelFontSize;
  if (captionWidth > width - marginLeft) reasons.push(`shot ${shot.id}: a footage hero caption about ${Math.round(captionWidth)} px wide would wrap, which is not measured against Remotion yet`);
  if (heroCaptionSide(film, format, shot.id) === undefined) reasons.push(`shot ${shot.id}: a footage hero caption that moves between the top and bottom margins is not measured against Remotion yet`);
  return reasons;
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

/** Blink's `LayoutUnit::Round()`: the raw value plus half a unit, floored to whole pixels. */
function luRound(raw: number): number {
  return Math.floor((raw + LU / 2) / LU);
}

/**
 * Where Blink paints an `object-fit: cover` image with `object-position: 50% 45%` in a container at (0, 0) of the given
 * size: `LayoutSize::FitToAspectRatio` grows the container to the image's aspect in LayoutUnits (multiply, then divide,
 * each truncated), the position is the percentage of the leftover space (a float truncated to LayoutUnits), and
 * `ImagePainter` paints into the pixel-snapped rect (`ToPixelSnappedRect`: location rounded, size snapped against the
 * location's fraction).
 */
export function heroMediaRect(containerW: number, containerH: number, imageW: number, imageH: number): { x: number; y: number; w: number; h: number } {
  const cw = containerW * LU, ch = containerH * LU, iw = imageW * LU, ih = imageH * LU;
  const mul = (a: number, b: number) => Math.trunc((a * b) / LU);
  const div = (a: number, b: number) => Math.trunc((a * LU) / b);
  const widthScale = containerW / imageW, heightScale = containerH / imageH;
  // Grow: keep the axis whose scale is larger, derive the other.
  const [w, h] = widthScale > heightScale ? [cw, div(mul(cw, ih), iw)] : [div(mul(ch, iw), ih), ch];
  const offset = (available: number, percent: number) => Math.trunc(Math.fround((available / LU) * percent / 100) * LU);
  const x = offset(cw - w, 50), y = offset(ch - h, 45);
  const snapSize = (size: number, location: number) => {
    const fraction = location % LU;
    return luRound(fraction + size) - luRound(fraction);
  };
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
