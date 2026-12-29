/**
 * File Description: Unit tests for the Cinema Lens registry and Darkroom finishing presets.
 * Inputs and outputs: Built-in lens registry and darkroom preset IDs -> structure, lookup, and filtergraph assertions.
 * Used by: bun run test and CI test suite.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  applyDarkroomPass,
  buildDarkroomFiltergraph,
  getDarkroomPreset,
  getLens,
  isLensRegistered,
  listDarkroomPresets,
  listLenses,
  type DarkroomPassOptions,
  type DarkroomPassResult,
} from "./index";

test("lens registry exposes live-stage with valid 4-part folder structure", async () => {
  const lenses = listLenses();
  assert.deepEqual(
    lenses.map((l) => l.id),
    ["live-stage"],
  );
  assert.equal(isLensRegistered("live-stage"), true);
  assert.equal(isLensRegistered("painters-desk"), false);
  assert.equal(isLensRegistered("expressive-2d"), false);
  assert.equal(isLensRegistered("miniature-set"), false);
  assert.equal(isLensRegistered("nonexistent-lens"), false);
  assert.throws(() => getLens("nonexistent-lens"), /Unknown Lens/);

  for (const desc of lenses) {
    assert.equal(fs.existsSync(desc.playbookPath), true, `${desc.id} missing PLAYBOOK.md`);
    assert.equal(fs.existsSync(path.join(desc.folderPath, "kit")), true, `${desc.id} missing kit/`);
    assert.equal(fs.existsSync(path.join(desc.folderPath, "runner.ts")), true, `${desc.id} missing runner.ts`);
    assert.equal(fs.existsSync(desc.referencesDir), true, `${desc.id} missing references/`);
    const refs = fs.readdirSync(desc.referencesDir).filter((f) => f.endsWith(".json"));
    assert.ok(refs.length >= 2, `${desc.id} should ship at least 2 reference specs`);
  }
});

test("darkroom presets build portable filtergraphs and reject unknown presets", () => {
  const presets = listDarkroomPresets().map((p) => p.id);
  assert.deepEqual(presets, ["clean", "35mm-warm", "watercolor-paper", "noir-grain", "chalk-board"]);
  for (const id of presets) {
    const spec = getDarkroomPreset(id);
    assert.equal(spec.id, id);
    const vf = buildDarkroomFiltergraph(id);
    assert.ok(vf.includes("format=yuv420p"), `${id} filtergraph must end in yuv420p`);
  }
  assert.throws(() => getDarkroomPreset("not-a-preset"), /Unknown Darkroom preset/);
});

test("applyDarkroomPass rejects a missing input MP4 cleanly", async () => {
  const opts: DarkroomPassOptions = {
    inputMp4: "/nonexistent/aideos-darkroom-missing.mp4",
    outputMp4: "/nonexistent/aideos-darkroom-out.mp4",
    preset: "clean",
  };
  const run: Promise<DarkroomPassResult> = applyDarkroomPass(opts);
  await assert.rejects(run, /Darkroom input MP4 not found/);
});
