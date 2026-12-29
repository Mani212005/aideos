/**
 * File Description: Loads the small hand-trimmed film fixtures in backend/testSupport/fixtures/films. Tests use
 * these instead of anyone's real videos, which are gitignored and absent on a fresh clone.
 * Inputs and outputs: none -> loaded film fixtures from backend/testSupport/fixtures/films/.
 * Used by: backend test suites.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type test from "node:test";
import type { Film } from "../../src/dl/schema";
import { REPO_ROOT } from "../paths";
import { readFilm } from "../pipeline/filmStore";
import { getVideosDir } from "../videoPackageLoader";

const FILMS_DIR = path.resolve(__dirname, "./fixtures/films");
const PACKAGES_DIR = path.resolve(__dirname, "./fixtures/packages");
let fixtureCopyCount = 0;

/** Reads backend/testSupport/fixtures/films/<name>.json as a Film, unvalidated so a test sees exactly what is on disk. */
export function loadFixtureFilm(name: string): Film {
  return JSON.parse(fs.readFileSync(path.join(FILMS_DIR, `${name}.json`), "utf8")) as Film;
}

/** A fixture film with a 20 s voiceover and no music or sound effects. */
export function silentFilm(): Film {
  return { ...loadFixtureFilm("fixture-canvas-a"), voiceover: { src: "voiceover.wav", volume: 1, durationSec: 20 } };
}

/** Copies a fixture package into the throwaway videos directory under a fresh id and removes it after the test. */
export function filmFrom(t: test.TestContext, fixture: string, prefix: string): { id: string; pkg: string } {
  const id = `${prefix}-${process.pid}-${(fixtureCopyCount += 1)}`;
  const pkg = path.join(getVideosDir(), id);
  fs.cpSync(path.join(PACKAGES_DIR, fixture), pkg, { recursive: true });
  fs.rmSync(path.join(pkg, "visuals/generated"), { recursive: true, force: true });
  t.after(() => fs.rmSync(pkg, { recursive: true, force: true }));
  return { id, pkg };
}

/** Puts a copy of hello-scene, a film without a design, into the throwaway videos directory under the given film name; returns its folder. */
export function helloScene(film: string): string {
  const folder = path.join(getVideosDir(), film);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), folder, { recursive: true });
  const file = path.join(folder, "film.json");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/examples\/hello-scene\//g, `videos/${film}/`).replace('"id": "hello-scene"', `"id": "${film}"`));
  return folder;
}

/** The AnalogyInset sources of a shot in the film as stored. */
export function insetSources(id: string, shot: string): string[] {
  const stored = readFilm(id);
  assert.ok(stored);
  return (stored.shots.find((s) => s.id === shot)?.blocks ?? []).flatMap((b) => (b.c === "AnalogyInset" ? [String(b.src)] : []));
}
