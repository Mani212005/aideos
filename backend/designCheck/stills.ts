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
import fs from "node:fs";
import { parseFilm } from "../../src/dl/schema";
import { FPS } from "../sceneKit";
import { midShotPicks, renderReviewStills, type StillPick } from "../sceneKit/reviewStills";
import { resolvePackageDir } from "../videoPackageLoader";

const REPO_ROOT = repositoryRoot;

// Renders a film's review stills into .frames/<id>/ and returns that directory.
export async function renderFilmReviewStills(filmId: string, scale = 0.5): Promise<string> {
  const film = parseFilm(JSON.parse(fs.readFileSync(path.join(resolvePackageDir(filmId), "film.json"), "utf8")));
  const fps = film.fps ?? FPS;
  const spans = new Map<string, { from: number; to: number }>();
  let cursor = 0;
  for (const shot of film.shots) {
    const to = Math.round(cursor + shot.dur * fps);
    spans.set(shot.id, { from: cursor, to });
    cursor = to;
  }
  const picks: StillPick[] = midShotPicks(spans, "Long");
  const ids = [...spans.keys()];
  const reelIds = [...new Set([ids[0], ids[Math.floor(ids.length / 2)], ids[ids.length - 1]])];
  reelIds.forEach((id, i) => {
    const span = spans.get(id)!;
    picks.push({ composition: "Reel", frame: Math.round(span.from + (span.to - span.from) * 0.55), name: `reel-${i + 1}-${id}` });
  });

  return renderReviewStills(film, picks, path.join(REPO_ROOT, ".frames", filmId), scale);
}
