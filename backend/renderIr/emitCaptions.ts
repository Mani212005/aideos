/**
 * File Description: The captions and the chapter rail of the Render IR emitter: the kinetic captions node (the spoken words plus the end card's line, the owner-resolved placement as one span per shot where it changes) and the rail's chapters (one per film chapter, spanning the shots the timeline assigns to it).
 * Inputs and outputs: a film, a format, the delivery timeline and the story's length -> the captions node (or null when captions are off or have no words) and the rail's chapter spans.
 * Used by: backend/renderIr/emit.ts (build).
 */
import { type Film } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, filmLaneState } from "../../src/dl/convertFilm";
import { filmCaptionsOff } from "../../src/dl/productionControls";
import { type TimedShot } from "../../src/dl/camera";
import type { CaptionWord } from "../../src/dl/captionPhrases";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { resolveCaptionPlacement } from "../../src/dl/captionPlacement";
import { subtitleFontSize } from "../../src/dl/fullScreenHeroLayout";
import { type Node } from "./schema";
import { cssColor } from "./irValues";
import { sansId } from "./emitCard";
import { FORMAT_SIZE, type NativeFormat } from "./emitTypes";

/** The Geist weight of the captions, frozen in the native goldens: KineticSubtitles asked for 700, but Chrome drew the heaviest loaded face (600). */
const CAPTION_FONT_WEIGHT = 600;

/**
 * The kinetic captions node (Film.tsx's `KineticSubtitles`): the spoken words plus the end card's line, the white,
 * accent and card colours the component defaults to, and the owner-resolved placement as one span per shot where
 * the resolved placement changes (it is read at a phrase's first word, as `captionPlacementAt` does). Null when
 * the film has captions off or no words. Line breaking and the card are the native evaluator's job.
 */
export function captionsNode(film: Film, format: NativeFormat, timeline: TimedShot[], cardWords: CaptionWord[], accent: string, total: number): Node | null {
  if (filmCaptionsOff(film) || filmLaneState(film).isHidden(CONVERTED_LAYER_IDS.subtitles)) return null;
  const words = [...captionWordsForFilm(film), ...cardWords].filter((w) => w.startFrame < total).map((w) => ({ text: w.text, startFrame: w.startFrame, endFrame: Math.min(total, Math.max(1, w.endFrame)) }));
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
    ...((film.captionSize ?? "usual") === "usual" ? {} : { fitWords: true }),
    font: sansId(CAPTION_FONT_WEIGHT),
    color: "#FFFFFF",
    highlightColor: accent,
    backgroundColor: cssColor("rgba(10, 15, 29, 0.88)"),
    words,
    placement: { [format]: { fontSize: subtitleFontSize(width, height, film.captionSize), spans } },
  };
}

/** The rail's chapters: one per film chapter, spanning the shots the timeline assigns to it. */
export function railChapters(film: Film, timeline: TimedShot[], storyFrames: number) {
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
