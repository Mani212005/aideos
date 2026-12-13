/**
 * File Description: Tests for the blocking kit: deterministic scene validation, the canonical content hash, camera easing at known keyframes, the frame plan, and a real three.js render in headless Chrome (skipped where no Chrome is installed) whose output hash must repeat.
 * Inputs and outputs: the fixed fixture scene and edited copies of it -> assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import { findChromeBinary } from "../scene/chromeBinary";
import { easeExpo } from "../../src/dl/motion";
import { cameraPoseAt, planFrames } from "./camera";
import { fixtureScene } from "./fixtureScene";
import { sceneHash } from "./hash";
import { BlockingSceneError, renderBlockingScene } from "./render";
import { BLOCKING_LIMITS, canonicalJson, parseBlockingScene, type BlockingScene } from "./schema";

/** Parses the fixture after a change and returns the issue paths, or throws when it unexpectedly parses. */
function issuePaths(change: (scene: Record<string, any>) => void): string[] {
  const scene = fixtureScene() as Record<string, any>;
  change(scene);
  const parsed = parseBlockingScene(scene);
  assert.equal(parsed.ok, false, "the edited scene should be refused");
  return parsed.issues.map((issue) => issue.path);
}

/** The fixture scene, parsed. */
function parsedFixture(): BlockingScene {
  const parsed = parseBlockingScene(fixtureScene());
  assert.ok(parsed.ok, JSON.stringify(parsed.issues));
  return parsed.scene;
}

test("blocking schema: the fixture parses and every default is filled in", () => {
  const scene = parsedFixture();
  assert.equal(scene.shots[0].camera.keyframes[0].easing, "ease-out-expo");
  assert.equal(scene.shots[0].referenceSec, 0);
  assert.equal(scene.light.ambient.intensity, 0.7);
  assert.equal(scene.blocks[0].kind === "box" && scene.blocks[0].rotationYDeg, 0);
  assert.equal(scene.mannequins[0].height, 1.75);
});

test("blocking schema: names the path of every kind of mistake", () => {
  assert.ok(issuePaths((s) => { s.schema = "aideos.blocking/2"; }).includes("schema"));
  assert.ok(issuePaths((s) => { s.surprise = true; }).length > 0, "an unknown key is refused");
  assert.ok(issuePaths((s) => { s.blocks[1].color = "green"; }).includes("blocks.1.color"));
  assert.ok(issuePaths((s) => { s.blocks[1].id = "Bad Id"; }).includes("blocks.1.id"));
  assert.ok(issuePaths((s) => { s.blocks[2].id = "carpet"; }).includes("blocks.2.id"));
  assert.ok(issuePaths((s) => { s.mannequins[1].id = "king"; }).includes("mannequins.1.id"));
  assert.ok(issuePaths((s) => { s.shots[1].id = "push"; }).includes("shots.1.id"));
  assert.ok(issuePaths((s) => { s.size.width = 10; }).includes("size.width"));
  assert.ok(issuePaths((s) => { s.fps = 0; }).includes("fps"));
  assert.ok(issuePaths((s) => { s.mannequins[0].position = [0, 0, 9999]; }).includes("mannequins.0.position.2"));
  assert.ok(issuePaths((s) => { s.shots = []; }).includes("shots"));
});

test("blocking schema: refuses keyframes that do not start at 0, do not increase, or run past the shot", () => {
  assert.ok(issuePaths((s) => { s.shots[0].camera.keyframes[0].t = 0.1; }).includes("shots.0.camera.keyframes.0.t"));
  assert.ok(issuePaths((s) => { s.shots[0].camera.keyframes[1].t = 0; }).includes("shots.0.camera.keyframes.1.t"));
  assert.ok(issuePaths((s) => { s.shots[0].camera.keyframes[1].t = 9; }).includes("shots.0.camera.keyframes.1.t"));
  assert.ok(issuePaths((s) => { s.shots[0].referenceSec = 9; }).includes("shots.0.referenceSec"));
});

test("blocking schema: refuses a degenerate camera, an underground light and an over-long scene", () => {
  assert.ok(issuePaths((s) => { s.shots[1].camera.keyframes[0].lookAt = s.shots[1].camera.keyframes[0].position; }).includes("shots.1.camera.keyframes.0.lookAt"));
  assert.ok(issuePaths((s) => { s.shots[1].camera.keyframes[0] = { t: 0, position: [0, 10, 0], lookAt: [0, 0, 0] }; }).includes("shots.1.camera.keyframes.0.lookAt"), "straight down has no roll");
  assert.ok(issuePaths((s) => { s.light.direction = [0, 0, 0]; }).includes("light.direction"));
  assert.ok(issuePaths((s) => { s.light.direction = [1, -1, 0]; }).includes("light.direction"));
  assert.ok(issuePaths((s) => { s.fps = 60; s.shots[0].durationSec = 60; }).includes("shots"), `more than ${BLOCKING_LIMITS.maxFrames} frames is refused`);
});

test("blocking hash: one scene hash whatever the key order, and the fixture's hash is pinned", () => {
  const scene = parsedFixture();
  const reordered = parseBlockingScene(JSON.parse(JSON.stringify(fixtureScene(), (_key, value) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value))));
  assert.ok(reordered.ok);
  assert.equal(sceneHash(reordered.scene), sceneHash(scene));
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
  const moved = fixtureScene() as Record<string, any>;
  moved.mannequins[0].position = [-0.7, 0, -4];
  const movedScene = parseBlockingScene(moved);
  assert.ok(movedScene.ok);
  assert.notEqual(sceneHash(movedScene.scene), sceneHash(scene), "moving a mannequin changes the hash");
  assert.equal(sceneHash(scene), "bb752edd55857314ad06c17cdbe553e2308b1558ab4985611117c61413009828");
});

test("blocking camera: ease-out-expo holds the keyframes and is the film's EXPO curve in between", () => {
  const push = parsedFixture().shots[0];
  const [a, b] = push.camera.keyframes;
  assert.deepEqual(cameraPoseAt(push, 0).position, a.position);
  assert.deepEqual(cameraPoseAt(push, 0.5).position, b.position);
  assert.deepEqual(cameraPoseAt(push, 7).position, b.position, "the last keyframe holds");
  const middle = cameraPoseAt(push, 0.25).position;
  const amount = easeExpo(0.5);
  assert.ok(amount > 0.9, "ease-out-expo has covered over 90% of the move by the half-way time");
  for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(middle[axis] - (a.position[axis] + (b.position[axis] - a.position[axis]) * amount)) < 1e-12);
  assert.equal(cameraPoseAt(push, 0.25).fov, 50);
});

test("blocking camera: linear easing is linear, and a three-keyframe shot eases each leg from its own start", () => {
  const scene = fixtureScene() as Record<string, any>;
  scene.shots[0].durationSec = 2;
  scene.shots[0].camera.keyframes = [
    { t: 0, position: [0, 1, 10], lookAt: [0, 1, 0], easing: "linear" },
    { t: 1, position: [0, 1, 6], lookAt: [0, 1, 0], easing: "ease-out-expo" },
    { t: 2, position: [4, 1, 6], lookAt: [0, 1, 0] },
  ];
  const parsed = parseBlockingScene(scene);
  assert.ok(parsed.ok, JSON.stringify(parsed.issues));
  const shot = parsed.scene.shots[0];
  assert.deepEqual(cameraPoseAt(shot, 0.5).position, [0, 1, 8], "linear half-way");
  assert.deepEqual(cameraPoseAt(shot, 1).position, [0, 1, 6], "the second keyframe is reached exactly");
  const leg = cameraPoseAt(shot, 1.5).position;
  assert.ok(Math.abs(leg[0] - 4 * easeExpo(0.5)) < 1e-12 && leg[2] === 6, "the second leg eases with ease-out-expo");
});

test("blocking frame plan: the reference comes first, then one frame per 1/fps, frame n showing (n - 1) / fps", () => {
  const scene = parsedFixture();
  const plan = planFrames(scene, { sequence: true });
  assert.deepEqual(plan.map((e) => `${e.shotId}:${e.kind}:${e.number}`), ["push:reference:0", "push:frame:1", "push:frame:2", "close:reference:0", "close:frame:1"]);
  assert.deepEqual(plan.filter((e) => e.shotId === "push" && e.kind === "frame").map((e) => e.timeSec), [0, 0.25]);
  assert.equal(planFrames(scene, { sequence: false }).length, 2, "references only");
});

const CHROME = findChromeBinary() !== null;
const RENDER_FILM = "speculative-decoding-designed";

/** Removes every blocking render a test wrote under the fixture film. */
function cleanBlockingOutput(): void {
  fs.rmSync(path.join(TEST_VIDEOS_DIR, RENDER_FILM, "blocking"), { recursive: true, force: true });
}

test("blocking render: draws the references and sequence, and a second render of the same scene gives the same output hash", { skip: !CHROME && "no Chrome or Chromium installed" }, async () => {
  cleanBlockingOutput();
  try {
    const first = await renderBlockingScene(fixtureScene(), { film: RENDER_FILM });
    assert.ok(first.dir.endsWith(`test-hall-${first.sceneHash.slice(0, 12)}`), "the folder is named by the content hash");
    assert.equal(first.sequenceFrameCount, 3);
    assert.deepEqual(first.references.map((r) => r.shotId), ["push", "close"]);
    for (const reference of first.references) {
      const bytes = fs.readFileSync(reference.file);
      assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [96, 160]);
      assert.ok(bytes.length > 400, "not an empty picture");
    }
    assert.notEqual(first.references[0].sha256, first.references[1].sha256, "the two shots look different");
    const manifest = JSON.parse(fs.readFileSync(first.manifestFile, "utf8"));
    assert.equal(manifest.sceneHash, first.sceneHash);
    assert.equal(manifest.outputHash, first.outputHash);
    assert.deepEqual(manifest.cast, [{ id: "king", label: "the king", color: "#2c8a4f" }, { id: "archer", label: "the archer", color: "#d9a21b" }]);
    assert.equal(manifest.shots[0].frames.count, 2);
    const push1 = fs.readFileSync(path.join(first.dir, "frames", "push", "0001.png"));
    const push2 = fs.readFileSync(path.join(first.dir, "frames", "push", "0002.png"));
    assert.ok(!push1.equals(push2), "the camera moved between frames");
    assert.ok(push1.equals(fs.readFileSync(first.references[0].file)), "frame 1 at t 0 is the reference frame");

    const second = await renderBlockingScene(fixtureScene(), { film: RENDER_FILM });
    assert.equal(second.sceneHash, first.sceneHash);
    assert.equal(second.outputHash, first.outputHash, "the same scene draws the same pictures");
    assert.deepEqual(second.references.map((r) => r.sha256), first.references.map((r) => r.sha256));
  } finally {
    cleanBlockingOutput();
  }
});

test("blocking render: a moved mannequin draws different pictures, and --no-sequence draws only references", { skip: !CHROME && "no Chrome or Chromium installed" }, async () => {
  cleanBlockingOutput();
  try {
    const base = await renderBlockingScene(fixtureScene(), { film: RENDER_FILM, sequence: false });
    assert.equal(base.sequenceFrameCount, 0);
    assert.ok(!fs.existsSync(path.join(base.dir, "frames")), "no sequence was drawn");
    const edited = fixtureScene() as Record<string, any>;
    edited.mannequins[1].position = [0.2, 0, -3];
    const changed = await renderBlockingScene(edited, { film: RENDER_FILM, sequence: false });
    assert.notEqual(changed.sceneHash, base.sceneHash);
    assert.notEqual(changed.dir, base.dir);
    assert.notEqual(changed.references[1].sha256, base.references[1].sha256);
  } finally {
    cleanBlockingOutput();
  }
});

test("blocking render: an invalid scene or a missing film writes nothing", async () => {
  cleanBlockingOutput();
  const broken = fixtureScene() as Record<string, any>;
  broken.blocks[0].color = "red";
  await assert.rejects(renderBlockingScene(broken, { film: RENDER_FILM }), (err: unknown) => err instanceof BlockingSceneError && err.issues.some((i) => i.path === "blocks.0.color"));
  assert.ok(!fs.existsSync(path.join(TEST_VIDEOS_DIR, RENDER_FILM, "blocking")));
  await assert.rejects(renderBlockingScene(fixtureScene(), { film: "no-such-film-here" }), /there is no film "no-such-film-here"/);
  await assert.rejects(renderBlockingScene(fixtureScene(), { film: "Bad Film" }), /invalid film id/);
});
