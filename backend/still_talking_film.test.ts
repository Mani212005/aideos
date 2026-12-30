/**
 * File Description: Regression tests for the "Still Talking" video package.
 * Checks the committed fixture package (backend/testSupport/fixtures/packages/still-talking) rather than the builder
 * that made it: that the manifest parses,
 * that its scene passes the scene engine's node-side validation against the fixture's SVG assets,
 * that the film renders identically twice, that the narration
 * recorded in the manifest is the narration that was measured, and that the renderer gets the manifest.
 * Inputs and outputs: still-talking video package fixtures -> regression test assertions.
 * Used by: npm test.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import "./testSupport/fixtureVideosDir";
import { dropLegacyFilmBlocks, parseFilm } from "../src/dl/schema";
import type { Scene } from "../src/dl/scene/types";
import { validateSceneWithNodeAssets } from "./scene/validateSceneNode";
import { compileScene } from "../src/dl/scene/compile";
import { loadSceneAssets } from "./scene/loadSceneAssets";
import { emitRenderIr } from "./renderIr/emit";
import { fakeMeasurer } from "./testSupport/nativeSceneFilm";
import { resolveRenderTarget } from "./renderArgs";
import { BEATS } from "./testSupport/fixtures/stillTalking/beats";
import { getVideosDir } from "./videoPackageLoader";

const PACKAGE_DIR = path.join(getVideosDir(), "still-talking");

/** Reads the shipped manifest, which is the authoritative description of the film. */
function readFilm() {
  return parseFilm(JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, "film.json"), "utf8")));
}

test("still-talking: the manifest parses and its runsheet holds", () => {
  const film = readFilm();
  assert.equal(film.id, "still-talking");
  assert.equal(film.shots.length, BEATS.length);
  assert.ok(film.scene, "The film's canvas is a scene, so the manifest must carry one");

  // Every shot's spoken text is the beat sheet's narration, which is what the voiceover was
  // synthesized from. If these drift, the picture is cut to words nobody ever said.
  film.shots.forEach((shot, i) => {
    assert.equal(shot.id, BEATS[i].id);
    assert.equal(shot.scriptText, BEATS[i].narration);
  });

  // Shot durations are derived from the measured take, so they must add up to the voiceover.
  const totalSec = film.shots.reduce((sum, shot) => sum + shot.dur, 0);
  assert.ok(
    Math.abs(totalSec - (film.voiceover?.durationSec ?? 0)) < 0.05,
    `Shots run ${totalSec.toFixed(2)}s against a ${film.voiceover?.durationSec}s voiceover`,
  );
});

test("still-talking: the scene validates against its committed artwork", () => {
  const scene = readFilm().scene as unknown as Scene;
  const result = validateSceneWithNodeAssets(scene);
  assert.equal(
    result.isValid,
    true,
    result.errors.map((e) => `[Rule ${e.rule}] ${e.message}`).join("; "),
  );

  // Compiling with the assets' real element ids is what proves no clip drives a missing element.
  const assets = loadSceneAssets(scene);
  const compiled = compileScene(scene, { assetElementIds: assets.elementIdsByAssetId, clockMs: 0 });
  assert.equal(compiled.durationFrames, scene.durationFrames);
  assert.equal(compiled.frames.length, scene.durationFrames);
});

test("still-talking: the same frame compiles and emits identically twice", () => {
  const film = readFilm();
  const scene = film.scene as unknown as Scene;
  const assets = loadSceneAssets(scene);
  const options = { assetElementIds: assets.elementIdsByAssetId, clockMs: 0 };

  const first = compileScene(scene, options);
  const second = compileScene(scene, options);
  for (const frame of [0, 900, 1200, 2500, 4200]) {
    assert.deepEqual(first.frames[frame], second.frames[frame], `Frame ${frame} is not reproducible`);
  }

  // Byte for byte at the native emitter, not just at the compiler: this is the determinism contract.
  const emitOnce = () =>
    emitRenderIr({
      film,
      format: "long",
      svgSources: assets.svgSources,
      measure: fakeMeasurer(),
      resolvePath: (p) => p,
    });
  assert.equal(JSON.stringify(emitOnce()), JSON.stringify(emitOnce()), "Emitted Render IR is not reproducible");
});

test("still-talking: the renderer receives the film in the manifest", () => {
  const filmJson = fs.readFileSync(path.join(PACKAGE_DIR, "film.json"), "utf8");
  assert.deepEqual(resolveRenderTarget("still-talking").film, dropLegacyFilmBlocks(JSON.parse(filmJson)));
});
