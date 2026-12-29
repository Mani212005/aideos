/**
 * File Description: Test suite for the declarative custom SVG animation engine (A-1 through A-17; A-2, the serializer round trip, went with the unused serializer; A-9, the React SVG transform string builder, went with SceneView; A-16, the Remotion entry point, went with Remotion).
 * Covers the SVG document parser, timeline validation and compilation, hold-and-evolve continuity,
 * staggered staged entry, draw-on reveals, native Render IR emission with per-instance stage nodes,
 * byte-for-byte emission determinism and compiled
 * opacity winning over an authored opacity attribute. The opt-in native frame strip lives in
 * backend/live/svgAnimation.live.ts.
 * Inputs and outputs: SVG animation clips and easing curves -> test assertions.
 * Used by: npm test.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { SvgAnimationTimeline } from "../../src/dl/scene/svgAnimation";
import {
  applySvgEasing,
  compileSvgTimeline,
  validateSvgTimeline,
} from "../../src/dl/scene/svgAnimation";
import {
  collectSvgElementIds,
  parseSvgDocument,
} from "../../src/dl/scene/svgDocument";
import { elementOpacity } from "../../src/dl/scene/visibility";
import { compileScene } from "../../src/dl/scene/compile";
import { emitRenderIr } from "../renderIr/emit";
import { sampleTrack } from "../renderIr/emitTracks";
import type { Keyframe, Node } from "../renderIr/schema";
import { fakeMeasurer } from "../testSupport/nativeSceneFilm";
import { validateSceneWithNodeAssets } from "./validateSceneNode";
import { loadSceneAssets } from "./loadSceneAssets";

import { DIAGRAM_SVG, makeDemoFilm, makeDemoScene, makeDemoTimeline } from "../testSupport/svgAnimation";

// A-1: The parser turns real SVG into an addressable tree and rejects malformed markup.
test("A-1: parseSvgDocument builds an addressable tree and rejects malformed markup", () => {
  const doc = parseSvgDocument(fs.readFileSync(DIAGRAM_SVG, "utf8"));

  assert.equal(doc.viewBox, "-300 -200 600 400");
  assert.equal(doc.preserveAspectRatio, "xMidYMid meet");

  const ids = collectSvgElementIds(doc);
  for (const expected of ["node-input", "node-model", "node-output", "edge-in-model", "edge-model-out", "token", "caption"]) {
    assert.ok(ids.includes(expected), `Document must declare id "${expected}"`);
  }

  const node = doc.children.find((child) => child.attrs.id === "node-model");
  assert.ok(node, "the tree must hold the declared id");
  assert.equal(node!.tag, "g");
  assert.equal(node!.children[0].tag, "rect");
  assert.equal(node!.children[1].text, "model");

  assert.throws(() => parseSvgDocument('<svg viewBox="0 0 10 10"><g><rect x="1" y="1" /></svg>'), /SVG_PARSE_ERROR/);
  assert.throws(() => parseSvgDocument('<svg viewBox="0 0 10 10"><g></rect></g></svg>'), /SVG_PARSE_ERROR/);
  assert.throws(() => parseSvgDocument("<div>not svg</div>"), /SVG_PARSE_ERROR/);
});

// A-3: The project's ease-out-expo curve is the default, and eases behave at the boundaries.
test("A-3: applySvgEasing implements ease-out-expo as the default curve", () => {
  assert.equal(applySvgEasing(undefined, 0), 0);
  assert.equal(applySvgEasing(undefined, 1), 1);
  assert.equal(applySvgEasing("expoOut", 0.5), applySvgEasing(undefined, 0.5));

  // Ease-out-expo has already covered most of the distance at the halfway point, which is the
  // whole reason the design language picked it (see src/dl/motion.ts).
  assert.ok(applySvgEasing("expoOut", 0.5) > 0.8, "expoOut must be well past halfway at t=0.5");
  assert.equal(applySvgEasing("linear", 0.5), 0.5);
  assert.equal(applySvgEasing("hold", 0.99), 0);
  assert.equal(applySvgEasing("hold", 1), 1);

  // Monotonic and clamped: no overshoot, because overshoot implies mass.
  let previous = -1;
  for (let i = 0; i <= 20; i++) {
    const value = applySvgEasing("expoOut", i / 20);
    assert.ok(value >= previous, "expoOut must be monotonically increasing");
    assert.ok(value >= 0 && value <= 1, `expoOut must stay within [0, 1], got ${value}`);
    previous = value;
  }
});

// A-4: A compiled timeline is dense, frame-indexed, and reaches its authored end values.
test("A-4: compileSvgTimeline produces dense per-frame element state", () => {
  const compiled = compileSvgTimeline(makeDemoTimeline(), { durationFrames: 120 });

  assert.equal(compiled.frames.length, 120);
  assert.equal(compiled.frames[0]["node-input"].opacity, 0);
  assert.equal(compiled.frames[119]["node-input"].opacity, 1);
  assert.equal(compiled.frames[0]["token"].translateX, 0);
  assert.equal(compiled.frames[119]["token"].translateX, 290);
  assert.equal(compiled.frames[0]["edge-in-model"].drawOn, 0);
  assert.equal(compiled.frames[119]["edge-in-model"].drawOn, 1);
});

// A-5: Motion is continuous, not a cut: values change on most frames and never jump.
test("A-5: animated values move continuously rather than snapping between states", () => {
  const compiled = compileSvgTimeline(makeDemoTimeline(), { durationFrames: 120 });

  const tokenX = compiled.frames.map((f) => f["token"].translateX);
  const distinct = new Set(tokenX).size;
  assert.ok(distinct > 30, `Token travel must be genuinely animated, got ${distinct} distinct positions`);

  let maxStep = 0;
  for (let f = 1; f < tokenX.length; f++) {
    maxStep = Math.max(maxStep, Math.abs(tokenX[f] - tokenX[f - 1]));
  }
  // The whole 290px travel spans 45 frames, so a single frame may never cover a quarter of it.
  assert.ok(maxStep < 290 / 4, `Token motion must be smooth, largest single-frame step was ${maxStep}`);

  const opacity = compiled.frames.map((f) => f["node-input"].opacity);
  for (let f = 1; f < opacity.length; f++) {
    assert.ok(Math.abs(opacity[f] - opacity[f - 1]) <= 0.35, `Opacity jumped at frame ${f}`);
  }
});

// A-6: Order defines stagger: a later target in a clip lands later.
test("A-6: staged entry staggers by target order", () => {
  const compiled = compileSvgTimeline(makeDemoTimeline(), { durationFrames: 120 });

  const firstFullyVisible = (id: string) => compiled.frames.findIndex((f) => f[id].opacity >= 1);
  const input = firstFullyVisible("node-input");
  const model = firstFullyVisible("node-model");
  const output = firstFullyVisible("node-output");

  assert.ok(input < model, `node-input (${input}) must land before node-model (${model})`);
  assert.ok(model < output, `node-model (${model}) must land before node-output (${output})`);
  assert.equal(model - input, 8, "Stagger must be exactly the authored staggerFrames");
});

// A-7: A clip that has not started must not overwrite the value another clip is holding.
test("A-7: element state holds and evolves rather than resetting between clips", () => {
  const compiled = compileSvgTimeline(makeDemoTimeline(), { durationFrames: 120 });
  const scaleAt = (f: number) => compiled.frames[f]["node-model"].scaleX;

  // model-pulse runs 62..74 and model-settle runs 74..90. Before the pulse the node must sit at
  // its rest scale, not at the settle clip's start value.
  assert.equal(scaleAt(0), 1, "node-model must rest at scale 1 before its pulse starts");
  assert.equal(scaleAt(61), 1);
  assert.ok(scaleAt(70) > 1.05, `Pulse must be visible mid-clip, got ${scaleAt(70)}`);
  assert.ok(Math.abs(scaleAt(119) - 1) < 1e-6, "Pulse must settle back to rest scale");

  // The token holds its final position after its travel clip ends rather than snapping back.
  assert.equal(compiled.frames[119]["token"].translateX, 290);
});

// A-8: Validation rejects the timelines that would render wrong or ambiguously.
test("A-8: validateSvgTimeline rejects dangling targets, bad spans and ambiguous overlaps", () => {
  const durationFrames = 60;

  const dangling = validateSvgTimeline(
    { timelineId: "t", clips: [{ clipId: "c1", targets: ["does-not-exist"], property: "opacity", from: 0, to: 1, startFrame: 0, durationFrames: 10 }] },
    { durationFrames, availableElementIds: ["node-input"] },
  );
  assert.equal(dangling.length, 1);
  assert.match(dangling[0].message, /does not exist in the asset's SVG document/);

  const pastEnd = validateSvgTimeline(
    { timelineId: "t", clips: [{ clipId: "c1", targets: ["a"], property: "opacity", from: 0, to: 1, startFrame: 55, durationFrames: 20 }] },
    { durationFrames },
  );
  assert.ok(pastEnd.some((e) => /past the scene length/.test(e.message)));

  const overlap = validateSvgTimeline(
    {
      timelineId: "t",
      clips: [
        { clipId: "c1", targets: ["a"], property: "scale", from: 1, to: 2, startFrame: 0, durationFrames: 30 },
        { clipId: "c2", targets: ["a"], property: "scaleX", from: 1, to: 3, startFrame: 10, durationFrames: 20 },
      ],
    },
    { durationFrames },
  );
  assert.ok(overlap.some((e) => /overlaps clip "c1"/.test(e.message)), "Overlapping clips on one property must be rejected");

  const badRange = validateSvgTimeline(
    { timelineId: "t", clips: [{ clipId: "c1", targets: ["a"], property: "opacity", from: 0, to: 4, startFrame: 0, durationFrames: 10 }] },
    { durationFrames },
  );
  assert.ok(badRange.some((e) => /within \[0, 1\]/.test(e.message)));

  const duplicates = validateSvgTimeline(
    {
      timelineId: "t",
      clips: [
        { clipId: "same", targets: ["a"], property: "opacity", from: 0, to: 1, startFrame: 0, durationFrames: 10 },
        { clipId: "same", targets: ["b"], property: "opacity", from: 0, to: 1, startFrame: 0, durationFrames: 10 },
      ],
    },
    { durationFrames },
  );
  assert.ok(duplicates.some((e) => /Duplicate clipId/.test(e.message)));

  assert.throws(
    () =>
      compileSvgTimeline(
        { timelineId: "t", clips: [{ clipId: "c1", targets: ["nope"], property: "opacity", from: 0, to: 1, startFrame: 0, durationFrames: 10 }] },
        { durationFrames, availableElementIds: ["yes"] },
      ),
    /SVG_TIMELINE_VALIDATION_FAILED/,
  );
});

// A-10: A scene carrying a timeline compiles into per-frame element state on its entity.
test("A-10: compileScene threads custom animation onto the compiled entity", () => {
  const scene = makeDemoScene();
  const assets = loadSceneAssets(scene);
  const compiled = compileScene(scene, { assetElementIds: assets.elementIdsByAssetId, clockMs: 0 });

  const entityAt = (f: number) => compiled.frames[f].entities.find((e) => e.entityId === "diagram")!;
  assert.equal(entityAt(0).elementStates!["node-input"].opacity, 0);
  assert.equal(entityAt(119).elementStates!["node-input"].opacity, 1);
  assert.ok(entityAt(119).elementStates!["token"].translateX > 0);

  // A dangling target must fail the compile, not silently animate nothing.
  const broken = makeDemoScene();
  broken.props[0].animation!.clips[0].targets = ["node-that-does-not-exist"];
  assert.throws(
    () => compileScene(broken, { assetElementIds: assets.elementIdsByAssetId }),
    /SCENE_ANIMATION_COMPILE_FAILED/,
  );
});

// A-11: Node-side validation catches animation targets that the asset does not declare.
test("A-11: validateSceneWithNodeAssets rejects animation targets missing from the SVG", () => {
  const scene = makeDemoScene();
  assert.equal(validateSceneWithNodeAssets(scene).isValid, true);

  const broken = makeDemoScene();
  broken.props[0].animation!.clips.push({
    clipId: "ghost",
    targets: ["ghost-element"],
    property: "opacity",
    from: 0,
    to: 1,
    startFrame: 0,
    durationFrames: 10,
  });
  const result = validateSceneWithNodeAssets(broken);
  assert.equal(result.isValid, false);
  assert.ok(result.errors.some((e) => e.rule === 20 && /ghost-element/.test(e.message)));
});

// A-12: The native emitter preserves real asset artwork, separate per-instance nodes and draw-on tracks.
test("A-12: emitRenderIr emits real asset artwork with distinct per-instance nodes and draw-on tracks", () => {
  const scene = makeDemoScene();
  const assets = loadSceneAssets(scene);
  const emitted = emitRenderIr({
    film: makeDemoFilm(scene),
    format: "long",
    svgSources: assets.svgSources,
    measure: fakeMeasurer(),
    resolvePath: (p) => p,
  });

  // The artwork itself, not a placeholder.
  const svgFile = emitted.files.find((f) => f.path.endsWith(".svg") && "text" in f);
  assert.ok(svgFile && "text" in svgFile && svgFile.text.includes("one token, three stages"), "Asset text content must reach the render package");

  // Both instances of the same SVG asset are distinct stage nodes with unique ids.
  const svgNodes = emitted.ir.stage.filter((n): n is Extract<Node, { kind: "svg" }> => n.kind === "svg");
  assert.deepEqual(svgNodes.map((n) => n.id), ["asset-bg", "asset-diagram"]);
  assert.equal(svgNodes.length, new Set(svgNodes.map((n) => n.id)).size, "Stage nodes must have unique ids");

  // A draw-on reveal reaches the native element tracks and animates between 0 and 1 mid-clip.
  const diagramNode = svgNodes.find((n) => n.id === "asset-diagram")!;
  const drawTrack = diagramNode.elementTracks.find((t) => t.target === "edge-in-model" && t.property === "drawOn");
  assert.ok(drawTrack, "edge-in-model must emit a drawOn track");
  assert.equal(sampleTrack(drawTrack.keyframes as Keyframe[], 0), 0);
  const midDraw = sampleTrack(drawTrack.keyframes as Keyframe[], 32);
  assert.ok(midDraw > 0 && midDraw < 1, `Partly drawn edge must be between 0 and 1 at frame 32, got ${midDraw}`);
  assert.equal(sampleTrack(drawTrack.keyframes as Keyframe[], 70), 1);
});

// A-13: Compiling and emitting the same scene twice produces byte-identical output.
test("A-13: compilation and native Render IR emission are frame-driven and reproducible byte for byte", () => {
  const assets = loadSceneAssets(makeDemoScene());

  const first = compileScene(makeDemoScene(), { assetElementIds: assets.elementIdsByAssetId, clockMs: 0 });
  const second = compileScene(makeDemoScene(), { assetElementIds: assets.elementIdsByAssetId, clockMs: 0 });

  assert.equal(
    JSON.stringify(first),
    JSON.stringify(second),
    "A pinned-clock compile must be byte-identical across runs",
  );

  const emitOnce = () =>
    emitRenderIr({
      film: makeDemoFilm(makeDemoScene()),
      format: "long",
      svgSources: assets.svgSources,
      measure: fakeMeasurer(),
      resolvePath: (p) => p,
    });
  assert.equal(
    JSON.stringify(emitOnce()),
    JSON.stringify(emitOnce()),
    "Native Render IR emission must be byte-identical across runs",
  );

  // Different frames must actually differ, or "identical" would be meaningless.
  assert.notDeepEqual(first.frames[0], first.frames[70]);
});

// A-17: An authored opacity attribute and a clip that drives opacity must not fight each other.
test("A-17: only a clip that drives opacity may overwrite an authored opacity attribute", () => {
  const source = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    '  <circle id="hidden-dot" cx="50" cy="50" r="10" fill="#F5F5F5" opacity="0" />',
    '  <rect id="faint-sheen" x="0" y="0" width="30" height="30" fill="#F5F5F5" opacity="0.07" />',
    '  <circle id="plain-dot" cx="20" cy="50" r="10" fill="#F5F5F5" />',
    "</svg>",
  ].join("\n");
  const svgPath = "videos/opacity-test/visuals/test.svg";
  const doc = parseSvgDocument(source);

  // One timeline: the hidden dot is faded all the way in, the faint sheen is only translated.
  const timeline: SvgAnimationTimeline = {
    timelineId: "opacity-and-attribute",
    clips: [
      { clipId: "fade-in", targets: ["hidden-dot"], property: "opacity", from: 0, to: 1, startFrame: 0, durationFrames: 10 },
      { clipId: "sweep", targets: ["faint-sheen"], property: "translateX", from: 0, to: 40, startFrame: 0, durationFrames: 10 },
    ],
  };
  const compiled = compileSvgTimeline(timeline, { durationFrames: 12, availableElementIds: collectSvgElementIds(doc) });

  // Midway through the fade, hidden-dot has an animated opacity strictly between 0 and 1.
  const midOpacity = elementOpacity(compiled.frames[5]["hidden-dot"], 0);
  assert.ok(midOpacity > 0 && midOpacity < 1, `A mid-fade value must reach the element, got ${midOpacity}`);

  // Once faded to 1, opacityDriven keeps the animated value (1) instead of falling back to authored 0.
  assert.equal(compiled.frames[11]["hidden-dot"].opacityDriven, true);
  assert.equal(elementOpacity(compiled.frames[11]["hidden-dot"], 0), 1, "A fully faded-in element must stay visible");

  // The sheen's opacity is not driven at all, so its authored value survives being translated.
  assert.equal(compiled.frames[11]["faint-sheen"].opacityDriven, false);
  assert.equal(elementOpacity(compiled.frames[11]["faint-sheen"], 0.07), 0.07, "An undriven authored opacity must survive");

  // Native Render IR emits an opacity track only for the opacity-driven element, leaving faint-sheen and plain-dot untouched.
  const scene = makeDemoScene();
  scene.durationFrames = 12;
  scene.audioDurationMs = 400;
  scene.background = {
    assetId: "bg",
    svgSource: svgPath,
    layer: 0,
    position: { x: 0, y: 0 },
    scale: 1,
    rotation: 0,
    opacity: 0,
  };
  scene.props = [{
    assetId: "asset",
    svgSource: svgPath,
    layer: 1,
    position: { x: 0, y: 0 },
    scale: 1,
    rotation: 0,
    opacity: 1,
    animation: timeline,
  }];
  const emitted = emitRenderIr({
    film: makeDemoFilm(scene),
    format: "long",
    svgSources: { [svgPath]: source },
    measure: fakeMeasurer(),
    resolvePath: (p) => p,
  });
  const svgNode = emitted.ir.stage.find((n): n is Extract<Node, { kind: "svg" }> => n.kind === "svg" && n.id === "asset-asset")!;
  const opacityTargets = svgNode.elementTracks.filter((t) => t.property === "opacity").map((t) => t.target);
  assert.deepEqual(opacityTargets, ["hidden-dot"], "Only elements with an opacity clip emit an opacity track");
});
