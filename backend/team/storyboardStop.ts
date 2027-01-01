/**
 * File Description: What stands between an accepted voice (or voice-off script) and filming: mirrors backend/team/scriptStop.ts so the team and one-agent chat share one storyboard stop rule. Existing films, designed films, and raw-clip films are never stopped.
 * Inputs and outputs: a film id and format ("long" | "reel") -> StoryboardStop state and plain question for the owner.
 * Used by: backend/team/teamRunner.ts, backend/team/jobPrompt.ts, backend/mcp/designTools.ts, backend/server/routes/storyboard.ts, backend/studioChat/prompt.ts.
 */

import {
  STORYBOARD_SKIP_AFTER_FAILURES,
  type StoryboardFormat,
  type StoryboardStop,
} from "../../src/storyboard/storyboardTypes";
import { readPackageFilm } from "../pipeline/filmStore";
import { readReelFilm } from "../reelCut/store";
import { isDesigned } from "../scriptToFilm";
import {
  detectStaleFrames,
  hasStoryboardGate,
  readStoryboard,
} from "../storyboard/storyboardStore";

/** Decides which shape ("long" or "reel") a wish or film targets. */
export function activeStoryboardFormat(filmId: string, what = ""): StoryboardFormat {
  const film = readPackageFilm(filmId);
  const shortOnly = film?.production?.formats?.length === 1 && film.production.formats[0] === "reel";
  if (shortOnly) return "reel";
  return /\bshort\b|\breel\b|\btall\b/i.test(what) ? "reel" : "long";
}

/** Evaluates how the storyboard stop stands right now for one film and shape. */
export function storyboardStop(filmId: string, format: StoryboardFormat = "long"): StoryboardStop {
  const doc = readStoryboard(filmId, format);
  const stale = doc ? detectStaleFrames(filmId, format, doc) : undefined;
  const baseFrames = doc?.frames ?? [];
  const failures = doc?.failures ?? 0;
  const canSkip = failures >= STORYBOARD_SKIP_AFTER_FAILURES;

  const targetFilm = format === "reel" ? readReelFilm(filmId) : readPackageFilm(filmId);
  const alreadyDesigned = Boolean(targetFilm && isDesigned(targetFilm));
  const gated = hasStoryboardGate(filmId) && !alreadyDesigned;

  if (!gated) {
    return {
      format,
      required: false,
      needs: "ready",
      state: doc?.state ?? "idle",
      round: doc?.round ?? 1,
      ...(doc?.plannedCount ? { plannedCount: doc.plannedCount } : {}),
      drawnCount: baseFrames.length,
      ...(doc?.pendingRevisionIds ? { pendingRevisionIds: doc.pendingRevisionIds } : {}),
      failures,
      canSkip,
      ...(doc?.error ? { error: doc.error } : {}),
      ...(stale ? { stale } : {}),
      frames: baseFrames,
    };
  }

  const state = doc?.state ?? "idle";
  const needs: StoryboardStop["needs"] =
    state === "approved" || state === "skipped"
      ? "ready"
      : state === "review"
        ? "review"
        : "draw";

  return {
    format,
    required: true,
    needs,
    state,
    round: doc?.round ?? 1,
    ...(doc?.plannedCount ? { plannedCount: doc.plannedCount } : {}),
    drawnCount: baseFrames.length,
    ...(doc?.pendingRevisionIds ? { pendingRevisionIds: doc.pendingRevisionIds } : {}),
    failures,
    canSkip,
    ...(doc?.error ? { error: doc.error } : {}),
    ...(stale ? { stale } : {}),
    frames: baseFrames,
  };
}

/** The plain question shown when a team pauses for storyboard review. */
export function storyboardQuestion(stop: StoryboardStop): string {
  if (stop.round > 1) {
    return "The requested storyboard pictures are redrawn. Press a picture to say what should change, or press No changes, make the film.";
  }
  return "The storyboard is ready. Press a picture to say what should change, or press No changes, make the film.";
}
