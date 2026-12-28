/**
 * File Description: Writes a film a test owns through the real film store, based on whatever is on disk at that moment,
 * so a test that only seeds or replaces its fixture does not have to carry the revision itself. A test about two writers
 * passes its own revision to the store instead.
 * Inputs and outputs: a slug, a Film and optional write options -> the film as written; a slug -> its package and film shadow removed.
 * Used by: tests and journeys that seed a film package.
 */

import fs from "node:fs";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { FILMS_DIR } from "../pipeline/generatedFiles";
import { readPackageRevision, writeFilm, type WriteFilmOptions } from "../pipeline/filmStore";
import { getVideosDir } from "../videoPackageLoader";

// Writes a fixture film over the one on disk.
export function writeFixtureFilm(slug: string, film: Film, options: Partial<WriteFilmOptions> = {}): Film {
  return writeFilm(slug, film, { owner: false, baseRev: readPackageRevision(slug)?.rev ?? null, ...options });
}

// Removes a throwaway package and the film shadow writeFilm made for it.
export function removeFilmPackage(slug: string): void {
  fs.rmSync(path.join(getVideosDir(), slug), { recursive: true, force: true });
  fs.rmSync(path.join(FILMS_DIR, `${slug}.ts`), { force: true });
}
