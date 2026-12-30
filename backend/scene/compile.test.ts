/**
 * File Description: Test suite for the scene compiler.
 * Covers dense frame generation, layer sorting, deterministic compilation, the refusal of retired SVG sub-groups,
 * background transforms, dangling animation targets and camera holds.
 * Inputs and outputs: scene graph structures and keyframes -> compile output test assertions.
 * Used by: npm test.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "path";
import type { Scene } from "../../src/dl/scene/types";
import { compileScene } from "../../src/dl/scene/compile";

const TEST_SVG = path.resolve("backend/testSupport/fixtures/svg/test_prop.svg");

function makeValidScene(): Scene {
  return {
    schemaVersion: "1.0.0",
    sceneId: "scene-compile-test",
    fps: 30,
    durationFrames: 90, // 3.0s = 3000ms
    audioSource: "audio/segment-1.wav",
    audioDurationMs: 3000,
    sceneSize: { w: 1920, h: 1080 },
    background: {
      assetId: "bg-main",
      svgSource: TEST_SVG,
      layer: 0,
      position: { x: 0, y: 0 },
      scale: 1.0,
      rotation: 0,
      opacity: 1.0,
    },
    props: [
      {
        assetId: "prop-bicycle",
        svgSource: TEST_SVG,
        position: { x: 400, y: 800 },
        scale: 1.0,
        rotation: 0,
        opacity: 1.0,
      },
    ],
    actors: [],
  };
}

test("C-1: Compiling a valid scene produces exactly durationFrames entries", () => {
  const scene = makeValidScene();
  const compiled = compileScene(scene);
  assert.equal(compiled.frames.length, scene.durationFrames);
  assert.equal(compiled.frames[0].frame, 0);
  assert.equal(compiled.frames[89].frame, 89);
});

test("C-2: Every frame's entities array is sorted ascending by resolvedLayer", () => {
  const scene = makeValidScene();
  // A second prop authored after the first but higher up the frame, so authored order is not layer order.
  scene.props.push({ ...scene.props[0], assetId: "prop-kite", position: { x: 900, y: 200 } });
  const compiled = compileScene(scene);
  assert.deepEqual(compiled.frames[0].entities.map((e) => e.entityId), ["bg-main", "prop-kite", "prop-bicycle"]);

  for (const frame of compiled.frames) {
    let prevLayer = -Infinity;
    for (const entity of frame.entities) {
      assert.ok(
        entity.resolvedLayer >= prevLayer,
        `Frame ${frame.frame} entities are not sorted by layer: ${entity.resolvedLayer} < ${prevLayer}`,
      );
      prevLayer = entity.resolvedLayer;
    }
  }
});

// C-11: SVG sub-group rotation (D1) is retired (owner decision 2 of the Remotion removal, option A): compiling a scene that
// still carries one fails with the migration to a `rotate` animation clip, never silently without the motion.
test("C-11: a scene with a retired SVG sub-group fails to compile and names the migration", () => {
  const scene = makeValidScene();
  scene.props[0].subGroups = [{ elementId: "wheel-front", pivot: { x: 100, y: 100 }, degreesPerSecond: 360 }];
  assert.throws(() => compileScene(scene), /SCENE_VALIDATION_FAILED: \[Rule 15\] Asset "prop-bicycle": SVG sub-group rotation \(subGroups\) is retired: rotate the element with a linear "rotate" clip/);
});

// Regression C-15: A pinned clock makes the whole CompiledScene, meta included, reproducible.
test("C-15: compileScene with a pinned clock is byte-identical across runs", () => {
  const first = compileScene(makeValidScene(), { clockMs: 1_700_000_000_000 });
  const second = compileScene(makeValidScene(), { clockMs: 1_700_000_000_000 });

  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.meta.compiledAt, "2023-11-14T22:13:20.000Z");
  assert.equal(first.meta.compileTimeMs, 0);

  // Without a pinned clock the frames are still identical; only the diagnostic meta drifts.
  const live1 = compileScene(makeValidScene());
  const live2 = compileScene(makeValidScene());
  assert.equal(JSON.stringify(live1.frames), JSON.stringify(live2.frames));
});

// Regression C-16: A background's authored transform reaches the compiled frame.
test("C-16: background transform is compiled rather than dropped", () => {
  const scene = makeValidScene();
  scene.background.position = { x: 120, y: -40 };
  scene.background.scale = 1.5;
  scene.background.rotation = 12;
  scene.background.opacity = 0.8;

  const compiled = compileScene(scene);
  const bg = compiled.frames[0].entities.find((e) => e.entityId === "bg-main")!;

  assert.equal(bg.kind, "background");
  assert.deepEqual(bg.transform, { x: 120, y: -40, scale: 1.5, rotation: 12, opacity: 0.8 });
});

// Regression C-17: An animation clip naming an element the asset does not declare fails the compile.
test("C-17: dangling custom animation targets fail the compile loudly", () => {
  const scene = makeValidScene();
  scene.props[0].animation = {
    timelineId: "prop-spin-in",
    clips: [
      {
        clipId: "wheel-fade",
        targets: ["wheel-front"],
        property: "opacity",
        from: 0,
        to: 1,
        startFrame: 0,
        durationFrames: 20,
      },
    ],
  };

  const ok = compileScene(scene, { assetElementIds: { "prop-bicycle": ["wheel-front", "wheel-rear"] } });
  const prop = ok.frames[0].entities.find((e) => e.entityId === "prop-bicycle")!;
  assert.equal(prop.elementStates!["wheel-front"].opacity, 0);
  assert.equal(ok.frames[89].entities.find((e) => e.entityId === "prop-bicycle")!.elementStates!["wheel-front"].opacity, 1);

  scene.props[0].animation.clips[0].targets = ["wheel-that-is-not-there"];
  assert.throws(
    () => compileScene(scene, { assetElementIds: { "prop-bicycle": ["wheel-front", "wheel-rear"] } }),
    /SCENE_ANIMATION_COMPILE_FAILED/,
  );
});

// C-18: Camera hold intervals maintain exact position without Catmull-Rom overshoot
test("C-18: camera hold intervals maintain exact values without spline drift", () => {
  const scene = makeValidScene();
  scene.camera = {
    keyframes: [
      { frame: 0, center: { x: 100, y: 100 }, zoom: 1 },
      { frame: 30, center: { x: 500, y: 500 }, zoom: 2 },
      { frame: 60, center: { x: 500, y: 500 }, zoom: 2 },
      { frame: 89, center: { x: 900, y: 900 }, zoom: 1 },
    ],
  };

  const compiled = compileScene(scene);
  for (let f = 30; f <= 60; f++) {
    const cam = compiled.frames[f].camera!;
    assert.equal(cam.center.x, 500, `frame ${f} center.x was ${cam.center.x}`);
    assert.equal(cam.center.y, 500, `frame ${f} center.y was ${cam.center.y}`);
    assert.equal(cam.zoom, 2, `frame ${f} zoom was ${cam.zoom}`);
  }
});

// C-19: Prop scale and opacity tracks hold flat before the first key, after the last key, and never overshoot between keys.
test("C-19: prop scale and opacity tracks hold outside their keys and stay within bounds across intermediate turns", () => {
  for (const trackId of ["scale", "opacity"] as const) {
    const scene = makeValidScene();
    scene.durationFrames = 450;
    scene.audioDurationMs = 15_000;
    scene.props[0].tracks = [{ trackId, keyframes: [{ frame: 0, value: 1 }, { frame: 64, value: 0.1 }] }];
    const compiled = compileScene(scene);
    for (let f = 0; f < scene.durationFrames; f++) {
      const value = compiled.frames[f].entities.find((e) => e.entityId === "prop-bicycle")!.transform[trackId];
      assert.ok(value >= 0.1 && value <= 1, `${trackId} frame ${f} out of [0.1, 1]: ${value}`);
      if (f >= 64) assert.equal(value, 0.1, `${trackId} frame ${f} did not hold final key 0.1: ${value}`);
    }
  }

  // Leading hold and intermediate hold/turn must stay in bounds with zero overshoot.
  const turns = makeValidScene();
  turns.durationFrames = 120;
  turns.audioDurationMs = 4_000;
  turns.props[0].tracks = [
    { trackId: "scale", keyframes: [{ frame: 20, value: 0.1 }, { frame: 45, value: 1 }, { frame: 70, value: 0.05 }, { frame: 95, value: 0.05 }, { frame: 110, value: 1 }] },
    { trackId: "opacity", keyframes: [{ frame: 15, value: 0 }, { frame: 40, value: 1 }, { frame: 65, value: 1 }, { frame: 85, value: 0 }, { frame: 105, value: 1 }] },
  ];
  const compiledTurns = compileScene(turns);
  for (let f = 0; f < turns.durationFrames; f++) {
    const tr = compiledTurns.frames[f].entities.find((e) => e.entityId === "prop-bicycle")!.transform;
    assert.ok(tr.scale >= 0.05 && tr.scale <= 1, `scale frame ${f} overshot [0.05, 1]: ${tr.scale}`);
    assert.ok(tr.opacity >= 0 && tr.opacity <= 1, `opacity frame ${f} overshot [0, 1]: ${tr.opacity}`);
    if (f <= 20) assert.equal(tr.scale, 0.1);
    if (f >= 70 && f <= 95) assert.equal(tr.scale, 0.05);
    if (f <= 15) assert.equal(tr.opacity, 0);
    if (f >= 40 && f <= 65) assert.equal(tr.opacity, 1);
    if (f >= 105) assert.equal(tr.opacity, 1);
  }
});
