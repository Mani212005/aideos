/**
 * File Description: Comprehensive Validator for Generic Layered Films (Phase L-1).
 * Implements the 7 core validation rules:
 * Rule 1: Every clip.layerId resolves to an existing layer.
 * Rule 2: Every layer.number is a unique integer.
 * Rule 3: position >= 0, end >= start, derived duration > 0.
 * Rule 4: Two clips on the same layer may not overlap in time.
 * Rule 5: linkedClipId resolves to an existing clip and is symmetric.
 * Rule 6: Source file references are valid non-empty strings.
 * Rule 7: opacity in [0,1], volume in [0,2] (enforced by layeredFilmSchema).
 * Browser-safe by contract: this module is bundled into the studio (the AI edit Apply gesture runs it
 * in the page), so it must never import a Node built-in or read `process`. Whether a source file exists
 * on disk is a Node-only question answered by backend/timeline/layerAssetCheck.ts.
 * Inputs and outputs: LayeredFilm data structure -> validation error list for layers and clips.
 * Used by: backend/editPlanner/interpreter.ts, backend/editPlanner/validator.ts, backend/timeline/layerAssetCheck.ts, backend/timeline/layer_engine.ts (split piece ids), backend/timeline/layer_management.test.ts.
 */

import { EFFECTS_LANE_ID, layeredFilmSchema, type LayeredFilm, type Clip } from "./layeredSchema";

const OVERLAP_EPSILON_SEC = 0.005;

// The end a split adds to a clip id: "-a" (left) or "-b" (right) and the split's four-character mark, once per split.
const SPLIT_PIECE_SUFFIX = /(?:-[ab][0-9a-z]{4})+$/;

/** The id of one piece of a split clip: the clip's own id, "-a" for the left or "-b" for the right piece, and the split's four-character mark. */
export function splitPieceId(sourceId: string, half: "a" | "b", mark: string): string {
  return `${sourceId}-${half}${mark}`;
}

// The id of the clip a piece came from, through any number of splits; a clip that is no piece is its own origin.
export function splitOrigin(id: string): string {
  return id.replace(SPLIT_PIECE_SUFFIX, "");
}

/** One validation finding with a stable identity so edits can be compared against the film before the edit. */
export interface LayeredFilmProblem {
  /** Identity independent of shifted timestamps (rule, lane, and clip ids). */
  key: string;
  /** Overlap length in seconds for Rule 4 violations, so lengthening an existing overlap is caught. */
  overlapSec?: number;
  /** Human-readable violation message. */
  message: string;
}

/** Collects all structural rule violations (Rules 1-7) on an already-parsed layered film. */
function collectRuleProblems(film: LayeredFilm): LayeredFilmProblem[] {
  const problems: LayeredFilmProblem[] = [];

  // Rule 2: Every layer.number is a unique integer
  const layerNumbers = new Set<number>();
  const layerIds = new Set<string>();

  for (const layer of film.layers) {
    if (layerNumbers.has(layer.number)) {
      problems.push({
        key: `Rule 2:${layer.id}:${layer.number}`,
        message: `Rule 2 violation: duplicate layer.number ${layer.number} found on layer "${layer.id}"`,
      });
    }
    layerNumbers.add(layer.number);
    layerIds.add(layer.id);
  }

  // Rule 1 & Rule 3 & Rule 5 & Rule 7
  const clipMap = new Map<string, Clip>();
  for (const clip of film.clips) {
    clipMap.set(clip.id, clip);

    // Rule 1: Every clip.layerId resolves to an existing layer
    if (!layerIds.has(clip.layerId)) {
      problems.push({
        key: `Rule 1:${clip.id}:${clip.layerId}`,
        message: `Rule 1 violation: clip "${clip.id}" references nonexistent layerId "${clip.layerId}"`,
      });
    }

    // Rule 3: position >= 0 (enforced by layeredFilmSchema), end > start, derived duration > 0
    if (clip.end <= clip.start) {
      problems.push({
        key: `Rule 3:${clip.id}`,
        message: `Rule 3 violation: clip "${clip.id}" has invalid source range (start: ${clip.start}, end: ${clip.end})`,
      });
    }

    // Rule 6: Source file verification for video/audio/image clips
    if (clip.kind === "video" || clip.kind === "audio" || clip.kind === "image") {
      const src = (clip.payload as { src?: string })?.src;
      if (!src || typeof src !== "string" || src.trim().length === 0) {
        problems.push({
          key: `Rule 6:${clip.id}`,
          message: `Rule 6 violation: clip "${clip.id}" has empty source path`,
        });
      }
    }
  }

  // Rule 4: Two clips on the same layer may not overlap in time.
  // Sound effects are mixed, not cut, and films do not store each effect's length, so the effects lane allows overlap.
  const clipsByLayer = new Map<string, Clip[]>();
  for (const clip of film.clips) {
    if (clip.layerId === EFFECTS_LANE_ID) continue;
    const arr = clipsByLayer.get(clip.layerId) || [];
    arr.push(clip);
    clipsByLayer.set(clip.layerId, arr);
  }

  for (const [layerId, clips] of clipsByLayer.entries()) {
    // Sort clips by position
    const sorted = [...clips].sort((a, b) => a.position - b.position);
    for (let i = 0; i < sorted.length - 1; i++) {
      const c1 = sorted[i];
      const c2 = sorted[i + 1];
      const c1End = c1.position + (c1.end - c1.start);
      const c2End = c2.position + (c2.end - c2.start);
      const overlapSec = Math.min(c1End, c2End) - c2.position;
      // Disallow genuine overlap beyond 5ms float rounding epsilon
      if (overlapSec > OVERLAP_EPSILON_SEC) {
        // Pieces of split clips are keyed as the clips they came from, so cutting through an overlap the film already had makes no new problem.
        const pair = [splitOrigin(c1.id), splitOrigin(c2.id)].sort().join(":");
        problems.push({
          key: `Rule 4:${layerId}:${pair}`,
          overlapSec,
          message: `Rule 4 violation: clips "${c1.id}" [${c1.position}s..${c1End.toFixed(2)}s] and "${c2.id}" [${c2.position}s..] overlap on layer "${layerId}"`,
        });
      }
    }
  }

  // Rule 5: linkedClipId resolves to an existing clip and is symmetric
  for (const clip of film.clips) {
    if (clip.linkedClipId) {
      const partner = clipMap.get(clip.linkedClipId);
      if (!partner) {
        problems.push({
          key: `Rule 5:${clip.id}:missing:${clip.linkedClipId}`,
          message: `Rule 5 violation: clip "${clip.id}" references nonexistent linkedClipId "${clip.linkedClipId}"`,
        });
      } else if (partner.linkedClipId !== clip.id) {
        problems.push({
          key: `Rule 5:${clip.id}:asym:${partner.id}`,
          message: `Rule 5 violation: asymmetric link between "${clip.id}" and "${partner.id}"`,
        });
      }
    }
  }

  return problems;
}

/** Returns every schema or Rule 1-7 problem found on a layered film (empty array when valid). */
export function layeredFilmProblems(input: unknown): LayeredFilmProblem[] {
  const parseRes = layeredFilmSchema.safeParse(input);
  if (!parseRes.success) {
    return parseRes.error.issues.map((i) => ({
      key: `schema:${i.path.join(".")}:${i.code}`,
      message: `${i.path.join(".")}: ${i.message}`,
    }));
  }
  return collectRuleProblems(parseRes.data);
}

/**
 * Returns problems present after an edit that were not already present before it.
 * Matching is by identity (rule, lane, clip ids) so shifting an existing overlap in time does not look new;
 * a Rule 4 overlap on the same pair is still flagged if the edit makes it longer by more than 5 ms. Pieces of a
 * split clip count as the clip they came from, so the overlap of two pieces is the overlap their clips had.
 */
export function newLayeredFilmProblems(
  before: LayeredFilmProblem[],
  after: LayeredFilmProblem[],
): LayeredFilmProblem[] {
  // One key can stand for several problems (pieces of one split pair overlapping in several places): keep the longest overlap of each.
  const byKey = new Map<string, LayeredFilmProblem>();
  for (const p of before) {
    const prev = byKey.get(p.key);
    if (!prev || (p.overlapSec ?? 0) > (prev.overlapSec ?? 0)) byKey.set(p.key, p);
  }
  return after.filter((p) => {
    const prev = byKey.get(p.key);
    if (!prev) return true;
    if (p.overlapSec !== undefined && prev.overlapSec !== undefined) {
      return p.overlapSec > prev.overlapSec + OVERLAP_EPSILON_SEC;
    }
    return false;
  });
}

/** Validates a layered film structurally (Rules 1-7) and returns the parsed film, throwing on the first violation. */
export function validateLayeredFilm(input: unknown): LayeredFilm {
  const parseRes = layeredFilmSchema.safeParse(input);
  if (!parseRes.success) {
    throw new Error(`Invalid layered film schema:\n${parseRes.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  }

  const problems = collectRuleProblems(parseRes.data);
  if (problems.length > 0) {
    throw new Error(problems[0].message);
  }

  return parseRes.data;
}
