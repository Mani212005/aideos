/**
 * File Description: A throwaway copy of the designed demo package, for tests that build a design again: copied under its own id with the film's paths pointed at the copy, and removed with its generated shadow module afterwards.
 * Inputs and outputs: a throwaway film id -> the copy's folder in the test videos folder; the same id -> the copy and its shadow removed and the artwork index regenerated.
 * Used by: backend/designSpec/motionRequests.test.ts, backend/designSpec/buildRecord.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { buildSvgSources } from "../scene/buildSvgSources";
import { TEST_VIDEOS_DIR } from "./fixtureVideosDir";

const ROOT = path.resolve(__dirname, "../..");
const SOURCE_ID = "speculative-decoding-designed";

/** The folder of a throwaway film. */
export function demoFolder(id: string): string {
  return path.join(TEST_VIDEOS_DIR, id);
}

/** Copies the designed demo (no sounds, no earlier build status, no separate look plan) under `id`, and points the paths of film.json and design/base-film.json at the copy. Returns its folder. */
export function copyDesignedDemo(id: string): string {
  const pkg = demoFolder(id);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.cpSync(path.join(TEST_VIDEOS_DIR, SOURCE_ID), pkg, { recursive: true, filter: (f) => !f.endsWith(".wav") && !f.endsWith("status.json") && !f.endsWith("look.json") });
  for (const name of ["film.json", "design/base-film.json"]) {
    const file = path.join(pkg, name);
    const text = fs.readFileSync(file, "utf8").split(`videos/${SOURCE_ID}/`).join(`videos/${id}/`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(text), id }));
  }
  return pkg;
}

/** Removes the throwaway package and its generated shadow module, and regenerates the committed artwork index without it. */
export function removeDemo(id: string): void {
  fs.rmSync(demoFolder(id), { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "src/dl/films", `${id}.ts`), { force: true });
  buildSvgSources();
}
