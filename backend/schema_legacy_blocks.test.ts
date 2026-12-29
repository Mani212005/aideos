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
import { blockSchema, filmSchema, LEGACY_BLOCK_KINDS, parseFilm, shotSchema } from "../src/dl/schema";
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

test("AnalogyInset: strips dead legacy fields on parse, requires fullScreenHero: true and video src, and rejects inset stage", () => {
  const legacyShot = shotSchema.parse({
    id: "s-hero",
    dur: 4,
    stage: "frame",
    look: "n1",
    move: "cut",
    blocks: [{
      c: "AnalogyInset",
      caption: "Legacy hero clip",
      src: "videos/demo/footage/clip.mp4",
      fullScreenHero: true,
      framesDir: "videos/demo/frames",
      totalFrames: 120,
      delayFrames: 15,
    }],
  });
  assert.deepEqual(legacyShot.blocks, [{
    c: "AnalogyInset",
    caption: "Legacy hero clip",
    src: "videos/demo/footage/clip.mp4",
    fullScreenHero: true,
  }]);

  assert.equal(blockSchema.safeParse({ c: "AnalogyInset", caption: "No hero flag", src: "videos/demo/clip.mp4" }).success, false);
  assert.equal(blockSchema.safeParse({ c: "AnalogyInset", caption: "Hero false", src: "videos/demo/clip.mp4", fullScreenHero: false }).success, false);

  const stillResult = blockSchema.safeParse({ c: "AnalogyInset", caption: "Still image", src: "videos/demo/photo.png", fullScreenHero: true });
  assert.equal(stillResult.success, false);
  if (!stillResult.success) {
    assert.match(stillResult.error.issues[0]?.message ?? "", /imagery\/exhibit/);
  }

  for (const ext of ["mp4", "webm", "mov"]) {
    assert.equal(
      blockSchema.safeParse({ c: "AnalogyInset", caption: "Clip", src: `videos/demo/clip.${ext}`, fullScreenHero: true }).success,
      true,
      `${ext} clip must parse`,
    );
  }

  const base = parseFilm(loadFixtureFilm("fixture-canvas-a"));
  const insetAttempt = filmSchema.safeParse({
    ...base,
    shots: [
      { ...base.shots[0], stage: "inset", blocks: [{ c: "AnalogyInset", caption: "Hero clip", src: "videos/demo/clip.mp4", fullScreenHero: true }] },
      ...base.shots.slice(1),
    ],
  });
  assert.equal(insetAttempt.success, false, "AnalogyInset cannot sit in stage inset");
});
