/**
 * File Description: Tests that older saved films carrying retired blocks (MetaphorViewer, CharacterBeat,
 * non-hero or still-image AnalogyInset), dead AnalogyInset fields, cameraAngle "top-down", legacy theme
 * keys (fontFamily, videoType, storyStyle), retired shot fields (inSec, ground, metaphor, speed), or
 * film-level legacy fields (endCard, stageProfile) still open cleanly while new content cannot write them.
 * Inputs and outputs: legacy film fixtures with retired blocks -> schema migration test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { blockSchema, cameraAngleSchema, dropLegacyFilmBlocks, filmSchema, LEGACY_BLOCK_KINDS, parseFilm, shotSchema } from "../src/dl/schema";
import { validateFilmAudioAndAssets } from "../src/dl/validateFilm";
import { designSpecSchema } from "./designSpec/spec";
import { convertFilmToLayeredFilm } from "../src/dl/convertFilm";
import { validateLayeredFilm } from "../src/dl/validateLayeredFilm";
import { getVideosDir } from "./videoPackageLoader";
import { resolveRenderTarget } from "./renderArgs";
import { readFilm } from "./pipeline/filmStore";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";
import { emitRenderIr } from "./renderIr/emit";
import { fakeMeasurer, nativeSceneFilm, NATIVE_SVG_SOURCES } from "./testSupport/nativeSceneFilm";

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

  const noHeroResult = blockSchema.safeParse({ c: "AnalogyInset", caption: "No hero flag", src: "videos/demo/clip.mp4" });
  assert.equal(noHeroResult.success, false);
  if (!noHeroResult.success) {
    assert.match(noHeroResult.error.issues[0]?.message ?? "", /imagery\/exhibit/);
  }
  assert.equal(blockSchema.safeParse({ c: "AnalogyInset", caption: "Hero false", src: "videos/demo/clip.mp4", fullScreenHero: false }).success, false);

  const stillResult = blockSchema.safeParse({ c: "AnalogyInset", caption: "Still image", src: "videos/demo/photo.png", fullScreenHero: true });
  assert.equal(stillResult.success, false);
  if (!stillResult.success) {
    assert.match(stillResult.error.issues[0]?.message ?? "", /imagery\/exhibit/);
  }

  // Design briefs validate blocks directly via blockSchema and refuse both retired AnalogyInset forms for new work.
  for (const retired of [
    { c: "AnalogyInset", caption: "No hero flag" },
    { c: "AnalogyInset", caption: "Still image", src: "videos/demo/photo.png", fullScreenHero: true },
  ]) {
    const brief = designSpecSchema.safeParse({
      brief: "Test design brief",
      assets: [],
      clips: [],
      shots: { "s-1": { blocks: [retired] } },
    });
    assert.equal(brief.success, false, "designSpecSchema must refuse retired AnalogyInset forms");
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

test("AnalogyInset: a whole saved film with non-hero and still-image AnalogyInsets opens through parseFilm and the layered-film path", () => {
  const base = parseFilm(loadFixtureFilm("fixture-canvas-a"));
  const rawLegacyFilm = {
    ...base,
    shots: [
      // Retired form 1: no src, no fullScreenHero (sole block -> shot becomes bare canvas stage "none").
      { ...base.shots[0], stage: "frame", blocks: [{ c: "AnalogyInset", caption: "Legacy placeholder inset" }] },
      // Retired form 2: fullScreenHero: true with a still-image src alongside a headline (retired block drops, headline & stage stay).
      {
        ...base.shots[1],
        stage: "frame",
        blocks: [
          { c: "AnalogyInset", caption: "Legacy still picture", src: "videos/demo/still.png", fullScreenHero: true },
          { c: "TextReveal", text: "Headline stays", size: "headline" },
        ],
      },
      // Valid full-screen video hero with dead legacy fields -> survives with dead fields stripped.
      {
        ...base.shots[2],
        stage: "frame",
        blocks: [{
          c: "AnalogyInset",
          caption: "Valid video hero",
          src: "videos/demo/clip.mp4",
          fullScreenHero: true,
          framesDir: "videos/demo/frames",
          totalFrames: 90,
          delayFrames: 5,
        }],
      },
      ...base.shots.slice(3),
    ],
  };

  // 1. Direct parseFilm and filmSchema paths.
  const parsed = parseFilm(rawLegacyFilm);
  assert.equal(parsed.shots[0].stage, "none");
  assert.deepEqual(parsed.shots[0].blocks, []);
  assert.equal(parsed.shots[1].stage, "frame");
  assert.deepEqual(blockKinds({ shots: [parsed.shots[1]] }), [["TextReveal"]]);
  assert.deepEqual(parsed.shots[2].blocks, [{
    c: "AnalogyInset",
    caption: "Valid video hero",
    src: "videos/demo/clip.mp4",
    fullScreenHero: true,
  }]);
  assert.equal(filmSchema.safeParse(rawLegacyFilm).success, true);

  // 2. Layered-film path (unparsed raw film as Studio serves it to the timeline).
  const layered = convertFilmToLayeredFilm(rawLegacyFilm as unknown as typeof base);
  const validated = validateLayeredFilm(layered);
  const animClips = validated.clips.filter((c) => c.kind === "animation").sort((a, b) => a.position - b.position);
  assert.equal(animClips[0].payload.stage, "none");
  assert.deepEqual(animClips[0].payload.blocks, []);
  assert.equal(animClips[1].payload.stage, "frame");
  assert.deepEqual(animClips[1].payload.blocks.map((b) => b.c), ["TextReveal"]);
  assert.deepEqual(animClips[2].payload.blocks, [{
    c: "AnalogyInset",
    caption: "Valid video hero",
    src: "videos/demo/clip.mp4",
    fullScreenHero: true,
  }]);
});

test("legacy cameraAngle: top-down is removed from active options while older films open as flat", () => {
  assert.equal(cameraAngleSchema.safeParse("top-down").success, false);
  assert.equal((cameraAngleSchema.options as readonly string[]).includes("top-down"), false);
  const legacyFilm = readFilm("node-graph-top-down");
  assert.ok(legacyFilm, "the legacy node-graph-top-down fixture must still open");
  assert.equal(legacyFilm.theme?.cameraAngle, "flat");
  const legacyShot = shotSchema.parse({ id: "s1", dur: 4, stage: "none", look: "n1", move: "cut", cameraAngle: "top-down" });
  assert.equal(legacyShot.cameraAngle, "flat");
});

test("legacy theme fields: fontFamily, videoType and storyStyle are stripped on parse and read", () => {
  const raw = loadFixtureFilm("fixture-canvas-a");
  const withLegacyTheme = {
    ...raw,
    theme: { ...raw.theme, fontFamily: "inter", videoType: "explainer", storyStyle: "script-metaphor" },
  };
  const parsed = parseFilm(withLegacyTheme);
  for (const key of ["fontFamily", "videoType", "storyStyle"]) {
    assert.equal(key in (parsed.theme ?? {}), false, `parseFilm strips ${key}`);
    assert.equal(key in ((dropLegacyFilmBlocks(withLegacyTheme).theme ?? {}) as Record<string, unknown>), false, `dropLegacyFilmBlocks strips ${key}`);
  }
  assert.equal(parsed.theme?.background, raw.theme?.background);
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

test("combined legacy film: all retired film, theme, shot, and AnalogyInset fields normalize identically across parse, read, and layered conversion", () => {
  const raw = loadFixtureFilm("fixture-canvas-a");
  const combinedLegacy = {
    ...raw,
    endCard: { headline: "Subscribe", cta: "Watch next", durationSec: 4 },
    stageProfile: "kinetic-launch",
    theme: {
      ...raw.theme,
      cameraAngle: "top-down",
      fontFamily: "inter",
      videoType: "explainer",
      storyStyle: "script-metaphor",
    },
    shots: raw.shots.map((shot, i) => ({
      ...shot,
      cameraAngle: "top-down",
      inSec: i * 4,
      ground: { color: "#111111", label: "dark" },
      metaphor: "clock-gears",
      speed: 1.25,
      blocks: i === 0
        ? [{ c: "AnalogyInset", caption: "Retired still", src: "videos/demo/still.png", fullScreenHero: true }, ...shot.blocks]
        : shot.blocks,
    })),
  };

  const parsed = parseFilm(combinedLegacy);
  const unparsed = dropLegacyFilmBlocks(combinedLegacy) as Record<string, unknown>;
  assert.equal("endCard" in parsed, false);
  assert.equal("stageProfile" in parsed, false);
  assert.equal("endCard" in unparsed, false);
  assert.equal("stageProfile" in unparsed, false);
  assert.equal(parsed.theme?.cameraAngle, "flat");
  assert.equal((unparsed.theme as Record<string, unknown>).cameraAngle, "flat");
  for (const key of ["fontFamily", "videoType", "storyStyle"]) {
    assert.equal(key in (parsed.theme ?? {}), false);
    assert.equal(key in (unparsed.theme as Record<string, unknown>), false);
  }
  for (const key of ["inSec", "ground", "metaphor", "speed"]) {
    assert.equal(key in parsed.shots[0], false);
    assert.equal(key in (unparsed.shots as Array<Record<string, unknown>>)[0], false);
  }
  assert.equal(parsed.shots[0].cameraAngle, "flat");
  assert.equal((unparsed.shots as Array<Record<string, unknown>>)[0].cameraAngle, "flat");
  assert.deepEqual(parsed.shots[0].blocks, parseFilm(raw).shots[0].blocks);

  const layered = validateLayeredFilm(convertFilmToLayeredFilm(parsed));
  assert.equal(layered.theme?.cameraAngle, "flat");

  // Picture-result parity: emitting Render IR from a legacy film carrying all five retired field sets matches the clean film identically.
  const baseScene = nativeSceneFilm();
  const cleanFilm = parseFilm({ ...baseScene, theme: { ...baseScene.theme, cameraAngle: "flat" } });
  const legacySceneFilm = parseFilm({
    ...baseScene,
    endCard: { headline: "Subscribe", cta: "Watch next", durationSec: 4 },
    stageProfile: "kinetic-launch",
    theme: {
      ...baseScene.theme,
      cameraAngle: "top-down",
      fontFamily: "inter",
      videoType: "explainer",
      storyStyle: "script-metaphor",
    },
    shots: baseScene.shots.map((shot, i) => ({
      ...shot,
      cameraAngle: "top-down",
      inSec: i * 4,
      ground: { color: "#111111", label: "dark" },
      metaphor: "clock-gears",
      speed: 1.25,
      blocks: i === 0
        ? [{ c: "AnalogyInset", caption: "Retired still", src: "videos/demo/still.png", fullScreenHero: true }, ...shot.blocks]
        : shot.blocks,
    })),
  });
  const cleanIr = emitRenderIr({ film: cleanFilm, format: "long", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` }).ir;
  const legacyIr = emitRenderIr({ film: legacySceneFilm, format: "long", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` }).ir;
  assert.deepEqual(legacyIr, cleanIr, "legacy film with all retired fields emits the exact same Render IR as the clean film");
});
