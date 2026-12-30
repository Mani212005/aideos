/**
 * File Description: Test suite for a video package and its manifest, run against the
 * committed sample-explainer fixture (personal videos are gitignored, so tests never read them).
 * Verifies loading, schema conformance, layer conversion, and active film selection.
 * Inputs and outputs: sample-explainer video package fixture -> package validation test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { loadVideoPackage, getVideosDir } from "./videoPackageLoader";
import { dropLegacyFilmBlocks, parseFilm } from "../src/dl/schema";
import { validateFilmAudioAndAssets } from "../src/dl/validateFilm";
import { readActiveFilmId, readFilm, setActiveFilm } from "./pipeline/filmStore";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../src/dl/convertFilm";
import { validateLayeredFilm } from "../src/dl/validateLayeredFilm";

const SLUG = "sample-explainer";

// Loads the fixture package's film.json, the authoritative manifest.
function packageFilm() {
  const pkg = loadVideoPackage(SLUG);
  assert.ok(pkg, "the fixture package must load");
  return pkg.film;
}

// Verifies that the video package loader successfully discovers and loads sample-explainer.
test("Video Package: loads the sample-explainer package correctly", () => {
  const pkg = loadVideoPackage(SLUG);
  assert.ok(pkg, "Expected loadVideoPackage to return a valid package for sample-explainer");
  assert.strictEqual(pkg.slug, SLUG);
  assert.strictEqual(pkg.film.id, SLUG);
  assert.strictEqual(pkg.film.fps, 30);
  assert.strictEqual(pkg.film.accent, "#635BFF");
});

test("Video Package: selecting a film reads subsequent changes from film.json", () => {
  const file = path.join(getVideosDir(), SLUG, "film.json");
  const text = fs.readFileSync(file, "utf8");
  const edited = { ...JSON.parse(text), title: "Edited after selection" };
  try {
    setActiveFilm(SLUG);
    assert.deepEqual(readFilm(SLUG), dropLegacyFilmBlocks(JSON.parse(text)));
    fs.writeFileSync(file, JSON.stringify(edited));
    assert.deepEqual(readFilm(readActiveFilmId()!), dropLegacyFilmBlocks(edited));
  } finally {
    fs.writeFileSync(file, text);
  }
});

// Verifies that the film satisfies all schema requirements, pacing rules, and layout invariants.
test("Video Package: passes parseFilm and validateFilmAudioAndAssets with zero errors", () => {
  const film = parseFilm(packageFilm());
  assert.strictEqual(film.id, SLUG);

  // Validate audio assets and analytical AABB geometric constraints
  const validatedFilm = validateFilmAudioAndAssets(film);
  assert.ok(validatedFilm, "Expected validateFilmAudioAndAssets to succeed without throwing");
});

test("Video Package: converts to LayeredFilm and back losslessly", () => {
  const film = parseFilm(packageFilm());
  const layered = convertFilmToLayeredFilm(film);
  const validatedLayered = validateLayeredFilm(layered);
  assert.ok(validatedLayered, "Expected validateLayeredFilm to succeed on converted film");

  const roundtripped = convertLayeredFilmToFilm(layered);
  assert.strictEqual(roundtripped.id, film.id);
  assert.strictEqual(roundtripped.shots.length, film.shots.length);
  assert.strictEqual(roundtripped.chapters.length, film.chapters.length);
});

test("an unscoped validation and film selection leave the Studio library's active film intact", () => {
  const library = getVideosDir();
  const root = fs.mkdtempSync(path.join(library, ".other-project-"));
  const project = process.env.AIDEOS_PROJECT_ROOT;
  try {
    setActiveFilm(SLUG);
    fs.cpSync(path.resolve(__dirname, "../examples"), path.join(root, "examples"), { recursive: true });
    process.env.AIDEOS_PROJECT_ROOT = root;
    delete process.env.AIDEOS_VIDEOS_DIR;
    execFileSync(process.execPath, ["--import", "tsx", "scripts/ensure_generated.ts"], { cwd: path.resolve(__dirname, "..") });
    const other = readActiveFilmId();
    assert.ok(other && other !== SLUG);
    const result = execFileSync(process.execPath, ["--import", "tsx", "scripts/validate_film.ts"], {
      cwd: path.resolve(__dirname, ".."), encoding: "utf8",
    });
    assert.ok(result.includes(path.join(root, "examples", other, "film.json")), result);
    setActiveFilm(other);
    // Even an explicit Studio library pointing at the default videos folder has its own selection.
    process.env.AIDEOS_VIDEOS_DIR = path.join(root, "videos");
    fs.cpSync(path.join(library, SLUG), path.join(getVideosDir(), SLUG), { recursive: true });
    setActiveFilm(SLUG);
    delete process.env.AIDEOS_VIDEOS_DIR;
    setActiveFilm(other);
    process.env.AIDEOS_VIDEOS_DIR = path.join(root, "videos");
    assert.equal(readActiveFilmId(), SLUG);
  } finally {
    process.env.AIDEOS_VIDEOS_DIR = library;
    if (project === undefined) delete process.env.AIDEOS_PROJECT_ROOT;
    else process.env.AIDEOS_PROJECT_ROOT = project;
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.equal(readActiveFilmId(), SLUG);
  assert.deepEqual(readFilm(SLUG), packageFilm());
});
