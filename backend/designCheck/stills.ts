/**
 * File Description: Review stills for the design check.
 * Renders one wide-cut still just past the middle of every shot plus the reel at the first, middle and
 * last shots. A film the native renderer draws gets them from `aideos-render` on its emitted Render IR (no
 * browser starts). A film it refuses keeps the Remotion route: the bundle is pointed at the film and then
 * whichever film was active is restored, so checking a design never changes what the studio or the CLI
 * renders by default.
 * Inputs and outputs: video package slug -> rendered review PNG stills across wide and reel formats.
 * Used by: backend/cli.ts.
 */

import { REPO_ROOT as repositoryRoot } from "../paths";

import path from "node:path";
import fs from "node:fs";
import { parseFilm } from "../../src/dl/schema";
import { readActiveFilmSource, restoreActiveFilmSource, setActiveFilm } from "../pipeline/filmStore";
import { FPS } from "../sceneKit";
import { midShotPicks, renderNativeReviewStills, renderReviewStills, type StillPick } from "../sceneKit/reviewStills";
import { resolvePackageDir } from "../videoPackageLoader";

const REPO_ROOT = repositoryRoot;

// Names the first refusals of the native renderer and counts the rest, so a film with dozens of reasons stays readable.
function summarizeRefusals(refusals: string[]): string {
  const unique = [...new Set(refusals)];
  return unique.length <= 3 ? unique.join("; ") : `${unique.slice(0, 3).join("; ")}; and ${unique.length - 3} more`;
}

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

  const outDir = path.join(REPO_ROOT, ".frames", filmId);
  const refusals = await renderNativeReviewStills(film, picks, outDir, scale);
  if (refusals === null) return outDir;
  console.log(`[design-check] ${filmId}: stills on Remotion, the native renderer does not draw it (${summarizeRefusals(refusals)})`);
  const previous = readActiveFilmSource();
  setActiveFilm(filmId);
  try {
    return await renderReviewStills(picks, outDir, scale);
  } finally {
    restoreActiveFilmSource(previous);
  }
}
