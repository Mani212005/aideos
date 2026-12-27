/**
 * File Description: Says which shots still wait for footage. A shot that plays a clip somebody pinned (an asset of the film) waits for nothing, so no export is refused for it and the Studio generates nothing over it.
 * Inputs and outputs: a film and its package on disk -> the shots without footage.
 * Used by: backend/renderJob.ts, backend/server/routes/broll.ts.
 */
import fs from "node:fs";
import path from "node:path";
import type { Film, Shot } from "../src/dl/schema";
import { resolvePackageDir, resolveRepoAssetPath } from "./videoPackageLoader";

const generatedClip = (filmId: string, shotId: string): string => path.join(resolvePackageDir(filmId), "footage", `${shotId}.mp4`);

// Whether the shot plays a clip that is on disk and is not the generated one of this shot.
function playsOwnClip(filmId: string, shot: Shot): boolean {
  return shot.blocks.some((block) => {
    if (block.c !== "AnalogyInset" || !block.src) return false;
    const file = resolveRepoAssetPath(block.src);
    return fs.existsSync(file) && path.resolve(file) !== path.resolve(generatedClip(filmId, shot.id));
  });
}

/** The shots that need footage and have none yet. */
export function shotsAwaitingFootage(film: Film): Shot[] {
  return film.shots.filter((shot) => shot.needsFootage && !fs.existsSync(generatedClip(film.id, shot.id)) && !playsOwnClip(film.id, shot));
}
