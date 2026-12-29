/**
 * File Description: Tests that films made before the MetaphorViewer and CharacterBeat blocks were
 * retired still open: parsing drops those block kinds, keeps every other block in order, and turns a
 * shot that held nothing else into a bare-canvas shot, while new content can no longer name them.
 * Inputs and outputs: legacy film fixtures with retired blocks -> schema migration test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { blockSchema, dropLegacyFilmBlocks, filmSchema, LEGACY_BLOCK_KINDS, parseFilm, shotSchema } from "../src/dl/schema";
import { validateFilmAudioAndAssets } from "../src/dl/validateFilm";
import { designSpecSchema } from "./designSpec/spec";
import { convertFilmToLayeredFilm } from "../src/dl/convertFilm";
import { validateLayeredFilm } from "../src/dl/validateLayeredFilm";
import { getVideosDir } from "./videoPackageLoader";
import { resolveRenderTarget } from "./renderArgs";
import { readFilm } from "./pipeline/filmStore";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";

// Lists the block kinds of every shot, so a test can compare whole films at a glance.
function blockKinds(film: { shots: Array<{ blocks?: Array<{ c: string }> }> }): string[][] {
  return film.shots.map((shot) => (shot.blocks ?? []).map((block) => block.c));
}

test("legacy blocks: a film that still names CharacterBeat parses with those blocks dropped", () => {
  const raw = loadFixtureFilm("fixture-canvas-a");
  const before = blockKinds(raw);
  assert.ok(before.flat().includes("CharacterBeat"), "the fixture must carry a legacy block to test the drop");

  const film = parseFilm(raw);
  const expected = before.map((kinds) => kinds.filter((kind) => !(LEGACY_BLOCK_KINDS as readonly string[]).includes(kind)));
  assert.deepEqual(blockKinds(film), expected, "every other block survives, in order");
  assert.equal(film.shots.length, raw.shots.length);
});

test("legacy blocks: a shot whose only block was retired becomes a bare-canvas shot", () => {
  const shot = shotSchema.parse({
    id: "s1",
    dur: 4,
    stage: "anchor",
    look: "n1",
    move: "cut",
    blocks: [{ c: "MetaphorViewer", metaphorType: "liquid-bucket" }],
  });
  assert.equal(shot.stage, "none");
  assert.deepEqual(shot.blocks, []);
});

test("legacy blocks: a shot with a retired block next to a headline keeps its stage", () => {
  const shot = shotSchema.parse({
    id: "s1",
    dur: 4,
    stage: "frame",
    look: "n1",
    blocks: [{ c: "TextReveal", text: "Speed has a price" }, { c: "CharacterBeat", characterId: "astronaut", poses: [] }],
  });
  assert.equal(shot.stage, "frame");
  assert.deepEqual(blockKinds({ shots: [shot] }), [["TextReveal"]]);
});

test("legacy blocks: the studio's direct filmSchema parse opens an old film too", () => {
  const raw = loadFixtureFilm("fixture-canvas-b");
  const result = filmSchema.safeParse(raw);
  assert.ok(result.success, result.success ? "" : result.error.issues.map((issue) => issue.message).join("; "));
  assert.ok(!blockKinds(result.data).flat().includes("CharacterBeat"));
});

test("legacy blocks: the editor timeline opens an old film it received unparsed", () => {
  // GET /api/films/:id sends film.json as stored, so the timeline's layered model sees the raw blocks.
  const raw = loadFixtureFilm("fixture-canvas-c");
  const layered = convertFilmToLayeredFilm(raw);
  assert.doesNotThrow(() => validateLayeredFilm(layered));
});

test("legacy blocks: the store and renderer open an old film without retired blocks", () => {
  const slug = "legacy-blocks-package";
  const pkgDir = path.join(getVideosDir(), slug);
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify({ ...loadFixtureFilm("fixture-canvas-a"), id: slug }));
  try {
    const read = readFilm(slug);
    assert.ok(read, "the package must read");
    const kinds = blockKinds(read).flat();
    assert.ok(kinds.includes("TextReveal") && !kinds.some((kind) => (LEGACY_BLOCK_KINDS as readonly string[]).includes(kind)));

    assert.deepEqual(resolveRenderTarget(slug).film, read);
  } finally {
    fs.rmSync(pkgDir, { recursive: true, force: true });
  }
  assert.equal(readFilm(slug), null);
  assert.throws(() => resolveRenderTarget(slug), /No film found/);
});

test("legacy blocks: new content cannot name a retired block", () => {
  for (const kind of LEGACY_BLOCK_KINDS) {
    assert.equal(blockSchema.safeParse({ c: kind }).success, false, `${kind} is no longer a block`);
  }
});

test("legacy shot and stageProfile fields are stripped on parse/read and no longer fail validation", () => {
  const raw = loadFixtureFilm("fixture-canvas-a");
  const legacyFilm = {
    ...raw,
    stageProfile: "kinetic-launch",
    shots: raw.shots.map((shot, i) => ({
      ...shot,
      inSec: i * 4,
      ground: { color: "#111111", label: "dark" },
      metaphor: "clock-gears",
      speed: 1.25,
    })),
  };
  const parsed = validateFilmAudioAndAssets(legacyFilm);
  assert.equal("stageProfile" in parsed, false, "parseFilm strips stageProfile");
  for (const key of ["inSec", "ground", "metaphor", "speed"]) {
    assert.equal(key in parsed.shots[0], false, `parseFilm strips shot.${key}`);
  }
  const unparsed = dropLegacyFilmBlocks(legacyFilm) as Record<string, unknown>;
  assert.equal("stageProfile" in unparsed, false, "dropLegacyFilmBlocks strips stageProfile");
  const unparsedShot = (unparsed.shots as Array<Record<string, unknown>>)[0];
  for (const key of ["inSec", "ground", "metaphor", "speed"]) {
    assert.equal(key in unparsedShot, false, `dropLegacyFilmBlocks strips shot.${key}`);
  }

  const parsedDesign = designSpecSchema.parse({
    brief: { concept: "Legacy design with stageProfile" },
    stageProfile: "kinetic-launch",
    assets: [],
    clips: [],
  });
  assert.equal("stageProfile" in parsedDesign, false, "designSpecSchema strips legacy stageProfile");
});
