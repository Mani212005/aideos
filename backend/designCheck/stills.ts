/**
 * File Description: Review stills for the design check.
 * Renders one wide-cut still just past the middle of every shot plus the reel at the first, middle and
 * last shots, from `aideos-render` on the film's emitted Render IR (no browser starts). A film the native
 * renderer cannot draw gets no stills: the render throws, naming why. The active film is never touched.
 * Inputs and outputs: video package slug -> rendered review PNG stills across wide and reel formats.
 * Used by: backend/cli.ts.
 */

import { REPO_ROOT as repositoryRoot } from "../paths";

import path from "node:path";
import { buildTimeline } from "../../src/dl/camera";
import { parseFilm, type Film } from "../../src/dl/schema";
import { readFilm } from "../pipeline/filmStore";
import { midShotPicks, renderReviewStills, type StillPick } from "../sceneKit/reviewStills";

const REPO_ROOT = repositoryRoot;

// Renders a film's review stills into .frames/<id>/ and returns that directory.
export async function renderFilmReviewStills(filmId: string): Promise<string> {
  const stored = readFilm(filmId);
  if (!stored) throw new Error(`No film found for ${filmId}`);
  const film = parseFilm(stored);
  return renderReviewStills(film, reviewStillPicks(film), path.join(REPO_ROOT, ".frames", filmId));
}

// Select the wide and reel frames before starting the native renderer.
export function reviewStillPicks(film: Film): StillPick[] {
  const spans = new Map(buildTimeline(film).map(({ shot, from, to }) => [shot.id, { from, to }]));
  const picks: StillPick[] = midShotPicks(spans);
  const ids = [...spans.keys()];
  const reelIds = [...new Set([ids[0], ids[Math.floor(ids.length / 2)], ids[ids.length - 1]])];
  reelIds.forEach((id, i) => {
    const span = spans.get(id)!;
    picks.push({ composition: "Reel", frame: Math.round(span.from + (span.to - span.from) * 0.55), name: `reel-${i + 1}-${id}` });
  });
  return picks;
}
