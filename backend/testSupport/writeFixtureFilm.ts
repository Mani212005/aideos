/**
 * File Description: Writes a film a test owns through the real film store, based on whatever is on disk at that moment,
 * so a test that only seeds or replaces its fixture does not have to carry the revision itself. A test about two writers
 * passes its own revision to the store instead.
 * Inputs and outputs: a slug, a Film and optional write options -> the film as written.
 * Used by: tests and journeys that seed a film package.
 */

import type { Film } from "../../src/dl/schema";
import { readStoredFilm, writeFilm, type WriteFilmOptions } from "../pipeline/filmStore";

// Writes a fixture film over the one on disk.
export function writeFixtureFilm(slug: string, film: Film, options: Partial<WriteFilmOptions> = {}): Film {
  return writeFilm(slug, film, { owner: false, baseRev: readStoredFilm(slug)?.rev ?? null, ...options });
}
