/**
 * File Description: What stands between an accepted voice (or voice-off script) and filming: mirrors backend/team/scriptStop.ts so the team and one-agent chat share one storyboard stop rule. Existing films, designed films, and raw-clip films are never stopped.
 * Inputs and outputs: a film id and format ("long" | "reel") -> StoryboardStop state and plain question for the owner.
 * Used by: backend/team/teamRunner.ts, backend/team/jobPrompt.ts, backend/mcp/designTools.ts, backend/server/routes/storyboard.ts, backend/studioChat/prompt.ts.
 */

import {
  buildStoryboardSlots,
  missingStoryboardOrders,
} from "../../src/storyboard/storyboardSlots";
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
  plannedStoryboardScenes,
  readStoryboard,
} from "../storyboard/storyboardStore";

// Decides which shape ("long" or "reel") a wish or film targets when no explicit shape was passed.
function activeStoryboardFormat(filmId: string, what = ""): StoryboardFormat {
  const film = readPackageFilm(filmId);
  const formats = film?.production?.formats;
  const shortOnly = formats?.length === 1 && formats[0] === "reel";
  if (shortOnly) return "reel";
  const wideOnly = formats?.length === 1 && formats[0] === "long";
  if (wideOnly) return "long";
  const asksShort = /\bshort\b|\breel\b|\btall\b/i.test(what);
  const asksWide = /\bwide\b|\b16:9\b|\bboth\b/i.test(what);
  return asksShort && !asksWide ? "reel" : "long";
}

/** Resolves the shape for a caller (job or chat moment), always keeping single-format films on their chosen shape. */
export function resolveStoryboardFormat(
  filmId: string,
  preferred?: StoryboardFormat,
  what = "",
): StoryboardFormat {
  const film = readPackageFilm(filmId);
  const formats = film?.production?.formats;
  const shortOnly = formats?.length === 1 && formats[0] === "reel";
  if (shortOnly) return "reel";
  const wideOnly = formats?.length === 1 && formats[0] === "long";
  if (wideOnly) return "long";
  if (preferred === "long" || preferred === "reel") return preferred;
  return activeStoryboardFormat(filmId, what);
}

// Plain refusal message when a design build runs before the storyboard for that shape is approved.
function refusalForFormat(format: StoryboardFormat): string {
  const shape = format === "reel" ? "tall Short" : "wide film";
  return `Nothing was built: the owner has not approved the storyboard for the ${shape} yet. Draw the storyboard with aideos_storyboard_brief (format: "${format}"), aideos_write_storyboard_frame and aideos_finish_storyboard (format: "${format}"), then stop so the owner can review and approve it.`;
}

/**
 * Checks whether aideos_design_build must be refused because the storyboard is not yet approved.
 * Uses the calling job/chat shape when known; for a standalone caller without a job, respects the film's own shapes.
 */
export function storyboardBuildRefusal(filmId: string, callerFormat?: StoryboardFormat): string | null {
  const film = readPackageFilm(filmId);
  const formats = film?.production?.formats;
  const shortOnly = formats?.length === 1 && formats[0] === "reel";
  const wideOnly = formats?.length === 1 && formats[0] === "long";

  if (callerFormat) {
    const target: StoryboardFormat = shortOnly ? "reel" : callerFormat;
    const sb = storyboardStop(filmId, target);
    return sb.required && sb.needs !== "ready" ? refusalForFormat(target) : null;
  }

  if (shortOnly) {
    const sb = storyboardStop(filmId, "reel");
    return sb.required && sb.needs !== "ready" ? refusalForFormat("reel") : null;
  }
  if (wideOnly) {
    const sb = storyboardStop(filmId, "long");
    return sb.required && sb.needs !== "ready" ? refusalForFormat("long") : null;
  }

  // Both shapes (or unset): allow once either shape's storyboard is ready (approved/skipped/exempt).
  const longStop = storyboardStop(filmId, "long");
  const reelStop = storyboardStop(filmId, "reel");
  if (!longStop.required || longStop.needs === "ready") return null;
  if (!reelStop.required || reelStop.needs === "ready") return null;
  return refusalForFormat("long");
}

/** Evaluates how the storyboard stop stands right now for one film and shape. */
export function storyboardStop(
  filmId: string,
  format: StoryboardFormat = "long",
  options: { working?: boolean } = {},
): StoryboardStop {
  const doc = readStoryboard(filmId, format);
  const stale = doc ? detectStaleFrames(filmId, format, doc) : undefined;
  const baseFrames = doc?.frames ?? [];
  const plannedScenes = plannedStoryboardScenes(filmId, format);
  const failures = doc?.failures ?? 0;
  const canSkip = failures >= STORYBOARD_SKIP_AFTER_FAILURES;

  const targetFilm = format === "reel" ? readReelFilm(filmId) : readPackageFilm(filmId);
  const alreadyDesigned = Boolean(targetFilm && isDesigned(targetFilm));
  const gated = hasStoryboardGate(filmId) && !alreadyDesigned;

  const state = doc?.state ?? "idle";
  const slots = buildStoryboardSlots({
    state,
    frames: baseFrames,
    plannedCount: doc?.plannedCount,
    plannedScenes,
    working: options.working,
  });
  const missingOrders = missingStoryboardOrders(slots);

  if (!gated) {
    return {
      format,
      required: false,
      needs: "ready",
      state,
      round: doc?.round ?? 1,
      ...(doc?.plannedCount ? { plannedCount: doc.plannedCount } : {}),
      ...(plannedScenes.length > 0 ? { plannedScenes } : {}),
      ...(missingOrders.length > 0 ? { missingOrders } : {}),
      ...(options.working !== undefined ? { working: options.working } : {}),
      ...(doc?.updatedAt ? { updatedAt: doc.updatedAt } : {}),
      drawnCount: baseFrames.length,
      ...(doc?.pendingRevisionIds ? { pendingRevisionIds: doc.pendingRevisionIds } : {}),
      failures,
      canSkip,
      ...(doc?.error ? { error: doc.error } : {}),
      ...(stale ? { stale } : {}),
      frames: baseFrames,
    };
  }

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
    ...(plannedScenes.length > 0 ? { plannedScenes } : {}),
    ...(missingOrders.length > 0 ? { missingOrders } : {}),
    ...(options.working !== undefined ? { working: options.working } : {}),
    ...(doc?.updatedAt ? { updatedAt: doc.updatedAt } : {}),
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
    return "The changed pictures are ready. Is this storyboard correct now?";
  }
  return "Is this storyboard correct?";
}
