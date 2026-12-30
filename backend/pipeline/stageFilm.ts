/**
 * File Description: Shared film-remake helper for the look and design stages of runProduction:
 * carries authored soundtrack, music, legacy sfx, and own-recording voiceover versions across
 * script recompiles while preserving Studio edits through remakeFilm.
 * Inputs and outputs: slug, rebuilt Film, ownRecording flag, and progress callback -> remade Film and optional warning.
 * Used by: backend/pipeline/designStage.ts, backend/pipeline/lookStage.ts.
 */

import type { Film } from "../../src/dl/schema";
import { withoutBeatTiming } from "../beatTiming/record";
import { autoCheckpointFilm } from "../filmVersions/store";
import { BEFORE_REBUILD, readPackageFilm, remakeFilm } from "./filmStore";

/** Inputs for remaking a film during the look or design stage while keeping existing sound and edits. */
export interface RemakeStageFilmInput {
  slug: string;
  film: Film;
  ownRecording: boolean;
  onProgress: (message: string) => void;
}

/** Result of remaking a film: the persisted film and any pre-edit-record warning. */
export interface RemakeStageFilmResult {
  film: Film;
  warning?: string;
}

// Carries the existing film's authored soundtrack, music and legacy sfx onto a rebuilt film that lacks them.
function carryExistingSound(existing: Film | null | undefined, rebuilt: Film): void {
  existing = existing && withoutBeatTiming(existing);
  const controls = rebuilt.production;
  if (existing?.soundtrack && !existing.soundtrack.defaultScore) {
    rebuilt.soundtrack = {
      ...existing.soundtrack,
      ...(controls?.music === "off" ? { sections: [] } : {}),
      ...(controls?.sfx === "off" ? { sfx: [] } : {}),
      ...(controls?.voice === "off" ? { speech: [], speechSource: undefined, narrationPeakDb: undefined } : {}),
    };
  }
  if (controls?.music !== "off" && existing?.music && !rebuilt.music) rebuilt.music = existing.music;
  if (controls?.sfx !== "off" && existing?.sfx?.length && !rebuilt.sfx?.length) rebuilt.sfx = existing.sfx;
}

/**
 * Writes a film made anew from the script. Whatever was edited in the film on disk stays, also when
 * it was saved while this run was working; a clash stops the run and says so.
 */
export function remakeStageFilm(input: RemakeStageFilmInput): RemakeStageFilmResult {
  const { slug, film, ownRecording, onProgress } = input;
  const existing = readPackageFilm(slug);
  carryExistingSound(existing, film);
  // The Booth already versioned this WAV when the owner attached it. Recompiling its script keeps that cache key.
  if (ownRecording && existing?.voiceover?.version && film.voiceover?.src === existing.voiceover.src) {
    film.voiceover.version = existing.voiceover.version;
  }
  if (existing) {
    autoCheckpointFilm(slug, "Before rebuild");
  }
  const made = remakeFilm(slug, film);
  if (made.kept.length > 0) onProgress(`kept what was edited in the film: ${made.kept.join(", ")}`);
  const warning = made.guessed
    ? `This film was made before AIDeos kept a record of edits, so it cannot tell an edit to the pictures from the old design, and the new design replaces both.${made.replaced.length ? ` These differ from design/design.json: ${made.replaced.join(", ")}.` : ""} The film as it was is in videos/${slug}/${BEFORE_REBUILD}.`
    : undefined;
  return { film: made.film, ...(warning ? { warning } : {}) };
}
