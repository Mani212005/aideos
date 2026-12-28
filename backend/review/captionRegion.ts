/**
 * File Description: Prepares declared caption review rectangles from film words and output format, and evaluates Shorts/Reels HUD obstruction separately.
 * Inputs and outputs: film and output size -> sample-time card rectangle lookup and HUD-collision diagnostics.
 * Used by: measured review, criteria evaluation and Gemini deterministic OCR facts.
 */
import type { Film } from "../../src/dl/schema";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { buildCaptionPhrases, captionPhraseAtFrame } from "../../src/dl/captionPhrases";
import { buildTimeline, shotAt } from "../../src/dl/camera";
import {
  captionCardRect,
  resolveCaptionPlacement,
  resolveCaptionCardWidth,
} from "../../src/dl/captionPlacement";
import { captionFontSize, type CaptionRect } from "../../src/dl/fullScreenHeroLayout";
import { measureCaptionWords } from "./captionMeasurements";
import { THRESHOLDS } from "./thresholds";

/** Platform HUD obstruction zone names on 9:16 vertical reels/shorts. */
export type CaptionHudZone = "top-header" | "right-actions" | "bottom-info";

/** Diagnostic result of checking whether a caption rectangle overlaps Shorts/Reels platform HUD chrome. */
export interface CaptionHudCollision {
  collides: boolean;
  zones: CaptionHudZone[];
  maxOverlapShare: number;
}

// Evaluates whether a caption rectangle overlaps any 9:16 Shorts/Reels persistent platform HUD zone.
export function evaluateCaptionHudCollision(
  rect: CaptionRect | null | undefined,
  width: number,
  height: number,
  format: "long" | "reel",
): CaptionHudCollision {
  if (format !== "reel" || !rect || !(width > 0 && height > 0) || !(rect.w > 0 && rect.h > 0)) {
    return { collides: false, zones: [], maxOverlapShare: 0 };
  }
  const rx0 = Math.max(0, Math.min(1, rect.x / width));
  const ry0 = Math.max(0, Math.min(1, rect.y / height));
  const rx1 = Math.max(0, Math.min(1, (rect.x + rect.w) / width));
  const ry1 = Math.max(0, Math.min(1, (rect.y + rect.h) / height));
  const rectArea = Math.max(0, rx1 - rx0) * Math.max(0, ry1 - ry0);
  if (rectArea <= 0) return { collides: false, zones: [], maxOverlapShare: 0 };

  const hud = THRESHOLDS.captions.reelHudZones;
  const specs: Array<[CaptionHudZone, { left: number; right: number; top: number; bottom: number }]> = [
    ["top-header", hud.topHeader],
    ["right-actions", hud.rightActions],
    ["bottom-info", hud.bottomInfo],
  ];
  const zones: CaptionHudZone[] = [];
  let maxOverlapShare = 0;
  for (const [name, z] of specs) {
    const ix = Math.max(0, Math.min(rx1, z.right) - Math.max(rx0, z.left));
    const iy = Math.max(0, Math.min(ry1, z.bottom) - Math.max(ry0, z.top));
    const share = (ix * iy) / rectArea;
    if (share > 0.001) {
      zones.push(name);
      if (share > maxOverlapShare) maxOverlapShare = share;
    }
  }
  return { collides: zones.length > 0, zones, maxOverlapShare };
}
export type CaptionReviewRegion =
  | ((t: number) => ReturnType<typeof captionCardRect> | undefined)
  | { unavailable: string }
  | null
  | undefined;
// Checks whether any caption placement exists when review cannot select an output format.
export function hasCaptionPlacement(film: Film): boolean {
  return hasCaptionPlacementForFormat(film, "long") || hasCaptionPlacementForFormat(film, "reel");
}
// Checks whether a film or one of its shots declares placement for the rendered format.
export function hasCaptionPlacementForFormat(
  film: Film,
  format: "long" | "reel",
): boolean {
  return Boolean(
    film.captionPlacement?.[format] ||
      film.shots.some((shot) => shot.captionPlacement?.[format]),
  );
}
// Resolves at phrase start so review follows captions across a cut instead of jumping with the shot.
export function prepareCaptionReview(
  film: Film,
  width: number | undefined,
  height: number | undefined,
  measureWords = measureCaptionWords,
): CaptionReviewRegion {
  if (film.captions === "off" || film.subtitles === false) return null;
  if (!width || !height)
    return hasCaptionPlacement(film)
      ? { unavailable: "Output dimensions are required to review placed captions." }
      : undefined;
  const format = width < height ? "reel" : "long";
  if (!hasCaptionPlacementForFormat(film, format)) return undefined;
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  const fontSize = captionFontSize(width, height, film.captionSize);
  const words = captionWordsForFilm(film);
  const variableWidth = timeline.some(
    (timed) =>
      resolveCaptionCardWidth(resolveCaptionPlacement(film, format, timed.shot.id), width, format).fixed,
  );
  let widths: Record<string, number>;
  try {
    widths = variableWidth || (film.captionSize && film.captionSize !== "usual")
      ? measureWords(
        words.map((word) => word.text),
        fontSize,
      )
      : {};
  } catch (error) {
    return {
      unavailable: error instanceof Error ? error.message : String(error),
    };
  }
  const phrases = buildCaptionPhrases({
    words,
    fps: film.fps,
    size: film.captionSize,
    width,
    format,
    placementAt: (frame) =>
      resolveCaptionPlacement(film, format, shotAt(timeline, frame)?.shot.id),
    measure: (text) => widths[text],
  });
  // Returns the declared region for a sampled time; gaps use the shot's ghost card.
  return (t: number) => {
    const frame = Math.round(t * film.fps);
    const phrase = captionPhraseAtFrame(phrases, frame);
    const placement =
      phrase?.placement ??
      resolveCaptionPlacement(film, format, shotAt(timeline, frame)?.shot.id);
    return placement.source === "default"
      ? undefined
      : captionCardRect(format, width, height, placement, 2, film.captionSize);
  };
}
