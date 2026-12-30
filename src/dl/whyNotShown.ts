/**
 * File Description: Says in plain words why a film cannot be shown: a part of it that this version cannot read, or chapters that no scene belongs to.
 * Inputs and outputs: a film, valid or not -> one or two sentences for its owner, or null when neither is the case.
 * Used by: editor/src/screens/EditStage.tsx, backend/preview/previewRoutes.ts, backend/renderIr/emitSupport.ts.
 */

import { buildTimeline } from "./camera";
import { minFilmSecAt, NARRATION_RATE } from "./pacingProfile";
import { filmSchema, filmUnderFloorMessage, type Film } from "./schema";

/** What the parts of a film are called for its owner; any other part keeps the name it has in the file. */
const PARTS: Record<string, string> = {
  audio: "the voice", audioClips: "the sounds", canvas: "the diagram", captionPlacement: "the place of the captions", captions: "the captions",
  chapters: "the chapters", layers: "the rows of the timeline", music: "the music", overlayClips: "the titles and pictures on top", scene: "the artwork",
  sfx: "the sounds", shots: "the scenes", soundtrack: "the music and sounds", subtitles: "the captions", theme: "the look", videoClips: "the video clips", voiceover: "the voice",
};

/** Names the chapters that no scene belongs to, or null when every chapter has one. */
export function chaptersWithoutScenes(film: Film): string | null {
  const covered = new Set(buildTimeline(film).map(({ chapter }) => Math.min(chapter, film.chapters.length - 1)));
  const empty = film.chapters.filter((_, i) => !covered.has(i));
  if (empty.length === 0) return null;
  return `${empty.length === 1 ? "This chapter has" : "These chapters have"} no scene: ${empty.map((title) => `"${title}"`).join(", ")}. A chapter begins where a scene starts with a cut.`;
}

/** Why a film cannot be shown, for its owner. */
export function whyNotShown(film: unknown): string | null {
  const read = filmSchema.safeParse(film);
  if (read.success) return chaptersWithoutScenes(read.data);
  const shortest = minFilmSecAt(NARRATION_RATE);
  if (read.error.issues.every(({ message }) => message === filmUnderFloorMessage(shortest))) return `The film is shorter than ${shortest} seconds.`;
  const parts = [...new Set(read.error.issues.map(({ path: [part] }) => (part === undefined ? "the whole file" : PARTS[String(part)] ?? `"${String(part)}"`)))];
  return `AIDeos cannot read ${parts.length === 1 ? "this part" : "these parts"} of the film: ${parts.join(", ")}. An older version may have written ${parts.length === 1 ? "it" : "them"}.`;
}
