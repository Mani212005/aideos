/**
 * File Description: Loads the small hand-trimmed film fixtures in test_fixtures/films. Tests use
 * these instead of anyone's real videos, which are gitignored and absent on a fresh clone.
 * Inputs and outputs: none -> loaded film fixtures from test_fixtures/films/.
 * Used by: backend test suites.
 */

import fs from "node:fs";
import path from "node:path";
import type { Film } from "../../src/dl/schema";

const FILMS_DIR = path.resolve(__dirname, "../../test_fixtures/films");

/** Reads test_fixtures/films/<name>.json as a Film, unvalidated so a test sees exactly what is on disk. */
export function loadFixtureFilm(name: string): Film {
  return JSON.parse(fs.readFileSync(path.join(FILMS_DIR, `${name}.json`), "utf8")) as Film;
}

/** A fixture film with a 20 s voiceover and no music or sound effects. */
export function silentFilm(): Film {
  return { ...loadFixtureFilm("fixture-canvas-a"), voiceover: { src: "voiceover.wav", volume: 1, durationSec: 20 } };
}
