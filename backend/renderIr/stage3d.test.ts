/**
 * File Description: Behavioural tests of the 3D stage (`aideos.render/2` and `/13` `stage3d`) without characters: builds a small animated multi-part 3D prop (toon material with cel ramp, ink outline hull, basic flat material, polygonOffset, hierarchical parent-child channels, opt-in lit look), emits it through `emitStage3dObjects`, validates the full Render IR document, verifies bit-for-bit f32 vertex agreement between Three.js `Matrix4` and `poseStage3d`/`worldVertices`, checks deterministic output, and verifies removed character fields fail clearly.
 * Inputs and outputs: synthetic Three.js prop geometry + `emitStage3dObjects` -> validated IR, decoded mesh, posed vertices and refusal checks.
 * Used by: npm test (Node test runner).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodePng } from "../pictures/png";
import { BoxGeometry, DoubleSide, Group, type Light, Mesh, MeshBasicMaterial, MeshToonMaterial, Vector3 } from "three";
import { addCelLights, celRamp, inkMaterial } from "../../src/dl/scene/stageMaterials";
import { buildTimeline } from "../../src/dl/camera";
import { CONVERTED_LAYER_IDS, defaultTimelineLayers } from "../../src/dl/convertFilm";
import { emitStage3d, emitStage3dObjects, stage3dCarryReasons, type StageObjectEntry } from "./emitStage3d";
import { DOT_RESOURCE_HASH } from "../../src/dl/scene/rigs/registry";
import type { Scene } from "../../src/dl/scene/types";
import type { Film } from "../../src/dl/schema";
import { decodeMesh } from "./mesh";
import { emitRenderIr } from "./emit";
import { stageIr } from "../testSupport/stageIr";
import { nativeSceneFilm, NATIVE_SVG_SOURCES } from "../testSupport/nativeSceneFilm";
import { binaryMeasurer, nativeBinaryProblem, nativeRendererBinary, resolveRepoPath, stageRenderPackage } from "../nativeRenderer";
import { createPreviewEngine } from "../preview/previewEngine";
import { execFileSyncBounded } from "../proc";
import { poseStage3d, worldVertices } from "./stage3d";
import { parseRenderIr } from "./validate";

/** Builds an animated 3D prop fixture: base pedestal (toon + ink outline) with an articulated arm (basic + polygonOffset). */
function buildPropFixture(): { entry: StageObjectEntry; meshes: Mesh[]; dispose: () => void } {
  const ramp = celRamp();
  const root = new Group();
  root.name = "placement";
  root.position.set(15, -40, 0);
  root.scale.setScalar(80);

  const pivot = new Group();
  pivot.name = "pivot";
  pivot.position.set(0, 1.2, 0);
  root.add(pivot);

  const boxGeo = new BoxGeometry(1.4, 1.8, 1.0);
  boxGeo.clearGroups();
  const bodyMat = new MeshToonMaterial({ color: 0x3b6ea5, gradientMap: ramp });
  const body = new Mesh(boxGeo, bodyMat);
  body.name = "body";
  root.add(body);

  const inkMat = inkMaterial(0.04, 0x101018);
  const bodyInk = new Mesh(boxGeo, inkMat);
  bodyInk.name = "bodyInk";
  body.add(bodyInk);

  const finGeo = new BoxGeometry(1.8, 0.3, 0.2);
  finGeo.clearGroups();
  const finMat = new MeshBasicMaterial({ color: 0xf4f1ea, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const fin = new Mesh(finGeo, finMat);
  fin.name = "fin";
  pivot.add(fin);

  const poseAt = (frame: number) => {
    pivot.rotation.set(0, frame * 0.12, frame * 0.05);
    pivot.position.set(frame * 0.08, 1.2 + Math.sin(frame * 0.3) * 0.1, 0);
    fin.scale.setScalar(1 + frame * 0.04);
  };

  return {
    entry: { id: "beacon", root, poseAt },
    meshes: [body, bodyInk, fin],
    dispose: () => {
      boxGeo.dispose();
      finGeo.dispose();
      bodyMat.dispose();
      inkMat.dispose();
      finMat.dispose();
      ramp.dispose();
    },
  };
}

test("cel stage helpers build the three-band ramp, normal-extruded ink outline and key/fill lights", () => {
  const ramp = celRamp();
  const ink = inkMaterial(0.05, 0x112233);
  const lights = new Group();
  addCelLights(lights);
  try {
    assert.equal(ramp.image.width, 3);
    assert.deepEqual([...ramp.image.data as Uint8Array], [90, 90, 90, 255, 175, 175, 175, 255, 255, 255, 255, 255]);
    assert.equal(ink.uniforms.w.value, 0.05);
    assert.deepEqual(lights.children.map((light) => light.type), ["DirectionalLight", "AmbientLight"]);
    assert.deepEqual(lights.children[0].position.toArray(), [3, 6, 5]);
    assert.deepEqual(lights.children.map((light) => (light as Light).intensity), [2, Math.PI * 0.3]);
  } finally {
    ramp.dispose();
    ink.dispose();
  }
});

test("a 3D prop stage emits a valid aideos.render/2 document with toon, ink, basic and polygonOffset materials", () => {
  const fixture = buildPropFixture();
  try {
    const emitted = emitStage3dObjects([fixture.entry], 6);
    const doc = stageIr(emitted.node, emitted.mesh, 6);
    const parsed = parseRenderIr(JSON.stringify(doc));
    assert.ok(parsed.ok, JSON.stringify(parsed.ok ? "" : parsed.error));
    assert.deepEqual(parsed.ir, doc);
    assert.deepEqual(emitted.node.drawables.map((d) => d.material.kind).sort(), ["basic", "ink", "toon"]);
    assert.deepEqual(emitted.node.ramp, [90, 175, 255]);
    assert.deepEqual(emitted.node.lighting.directional.position, [3, 6, 5]);
    const fin = emitted.node.drawables.find((d) => d.id === "beacon.mesh.fin")!;
    assert.deepEqual(fin.material.polygonOffset, { factor: -2, units: -2 });
    const ink = emitted.node.drawables.find((d) => d.id === "beacon.mesh.bodyInk")!;
    assert.equal(ink.material.kind, "ink");
    if (ink.material.kind === "ink") {
      assert.equal(ink.material.width, 0.04);
      assert.equal(ink.material.side, "back");
    }
    // Two emits of identical objects produce byte-identical IR and mesh bytes.
    const second = emitStage3dObjects([fixture.entry], 6);
    assert.equal(JSON.stringify(second.node), JSON.stringify(emitted.node));
    assert.deepEqual(second.meshBytes, emitted.meshBytes);
  } finally {
    fixture.dispose();
  }
});

test("for every frame, IR-posed world vertices match Three.js matrixWorld bit for bit in f32", () => {
  const fixture = buildPropFixture();
  try {
    const frames = 8;
    const emitted = emitStage3dObjects([fixture.entry], frames);
    const parts = new Map(decodeMesh(emitted.meshBytes, emitted.mesh).map((p) => [p.id, p]));
    const point = new Vector3();
    let checked = 0;
    for (let f = 0; f < frames; f++) {
      fixture.entry.poseAt!(f);
      fixture.entry.root.updateMatrixWorld(true);
      const world = poseStage3d(emitted.node, f);
      for (const mesh of fixture.meshes) {
        const drawable = emitted.node.drawables.find((d) => d.id === `beacon.mesh.${mesh.name}`)!;
        const local = parts.get(drawable.part)!;
        const position = mesh.geometry.getAttribute("position");
        const expected = new Float32Array(position.count * 3);
        for (let i = 0; i < position.count; i++) {
          point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
          expected[i * 3] = point.x;
          expected[i * 3 + 1] = point.y;
          expected[i * 3 + 2] = point.z;
        }
        const got = worldVertices(world.get(drawable.node)!, local.positions);
        const a = new Uint32Array(got.buffer);
        const b = new Uint32Array(expected.buffer);
        const first = a.findIndex((bits, i) => bits !== b[i]);
        assert.equal(first, -1, `frame ${f} ${drawable.id}: component ${first} is ${got[first]}, Three has ${expected[first]}`);
        checked += position.count;
      }
    }
    assert.ok(checked > 500, `checked ${checked} vertices`);
  } finally {
    fixture.dispose();
  }
});

test("a 3D prop stage with the opt-in lit look emits a valid aideos.render/13 document", () => {
  const fixture = buildPropFixture();
  try {
    const emitted = emitStage3dObjects([fixture.entry], 4, {
      lit: { backdropDepth: 40, softness: 8, shadowStrength: 0.55, exposure: 1.1 },
    });
    assert.deepEqual(emitted.node.lit, {
      shadow: { catcherZ: -40, softness: 8, strength: 0.55 },
      toneMapping: "aces-filmic",
      exposure: 1.1,
    });
    const doc = stageIr(emitted.node, emitted.mesh, 4, true);
    const parsed = parseRenderIr(JSON.stringify(doc));
    assert.ok(parsed.ok, JSON.stringify(parsed.ok ? "" : parsed.error));
  } finally {
    fixture.dispose();
  }
});

test("emitStage3d builds all five primitive shapes with motion in cel, dots and lit looks", () => {
  const baseScene: Scene = {
    schemaVersion: "1.0.0",
    sceneId: "shapes-3d",
    fps: 30,
    durationFrames: 30,
    audioSource: "none",
    audioDurationMs: 1000,
    sceneSize: { w: 1920, h: 1920 },
    renderer: "three",
    treatment: "cel-v1",
    background: { assetId: "bg", svgSource: "bg.svg", position: { x: 960, y: 960 }, scale: 1, rotation: 0, opacity: 1 },
    props: [],
    actors: [],
    stageObjects: [
      { id: "cube", shape: "box", size: [200, 160, 140], color: "#4A78B8", position: { x: 760, y: 860, z: 0 }, rotation: { x: 15, y: 20, z: 0 }, motion: [{ property: "rotateY", from: 0, to: 90, startFrame: 0, durationFrames: 10, easing: "linear" }] },
      { id: "orb", shape: "sphere", size: [180, 180, 180], color: "#D96B43", position: { x: 960, y: 860, z: 20 }, rotation: { x: 0, y: 0, z: 0 }, motion: [{ property: "scale", from: 0.8, to: 1.1, startFrame: 0, durationFrames: 10 }] },
      { id: "pillar", shape: "cylinder", size: [120, 220, 120], color: "#3E966C", position: { x: 1160, y: 860, z: -10 }, rotation: { x: 10, y: 0, z: 0 } },
      { id: "spire", shape: "cone", size: [130, 200, 130], color: "#C99A2E", position: { x: 860, y: 1060, z: 0 }, rotation: { x: 0, y: 0, z: 12 } },
      { id: "ring", shape: "torus", size: [170, 48, 48], color: "#635BFF", position: { x: 1060, y: 1060, z: 10 }, rotation: { x: 25, y: 15, z: 0 }, motion: [{ property: "translateY", from: 0, to: -40, startFrame: 2, durationFrames: 8 }] },
    ],
  };

  assert.deepEqual(stage3dCarryReasons(baseScene), []);
  const cel = emitStage3d(baseScene, 12);
  const celDoc = stageIr(cel.node, cel.mesh, 12);
  assert.ok(parseRenderIr(JSON.stringify(celDoc)).ok);
  assert.equal(cel.node.treatment, "cel-v1");
  assert.equal(cel.node.drawables.length, 10, "five shapes each have body + smooth ink outline");
  assert.ok(cel.node.channels.length >= 3, "animated objects emit transform channels");
  const celAgain = emitStage3d(baseScene, 12);
  assert.equal(JSON.stringify(celAgain.node), JSON.stringify(cel.node));
  assert.deepEqual(celAgain.meshBytes, cel.meshBytes);

  const dotsScene: Scene = { ...baseScene, treatment: "dots-v1", treatmentResourceHash: DOT_RESOURCE_HASH };
  assert.deepEqual(stage3dCarryReasons(dotsScene), []);
  const dots = emitStage3d(dotsScene, 4);
  const dotsDoc = stageIr(dots.node, dots.mesh, 4);
  assert.ok(parseRenderIr(JSON.stringify(dotsDoc)).ok);
  assert.equal(dots.node.treatment, "dots-v1");
  assert.ok(dots.node.drawables.some((d) => d.dots?.samples), "dots-v1 emits Poisson sample fields");
  assert.ok(dots.node.drawables.some((d) => d.dots?.edges), "dots-v1 emits prop edge lines");

  const litScene: Scene = { ...baseScene, lit: { backdropDepth: 240, softness: 16, shadowStrength: 0.45, exposure: 1 } };
  assert.deepEqual(stage3dCarryReasons(litScene), []);
  const lit = emitStage3d(litScene, 4);
  const litDoc = stageIr(lit.node, lit.mesh, 4, true);
  assert.ok(parseRenderIr(JSON.stringify(litDoc)).ok);
  assert.deepEqual(lit.node.lit, {
    shadow: { catcherZ: -240, softness: 16, strength: 0.45 },
    toneMapping: "aces-filmic",
    exposure: 1,
  });
});

test("a scene carrying removed character fields is refused clearly saying characters were removed", () => {
  const reasons = stage3dCarryReasons({
    schemaVersion: "1.0.0",
    sceneId: "removed",
    fps: 30,
    durationFrames: 30,
    audioSource: "a.wav",
    audioDurationMs: 1000,
    sceneSize: { w: 1920, h: 1920 },
    renderer: "three",
    cast: [{ id: "iona" }],
    performances: [{ id: "p1" }],
    background: { assetId: "bg", svgSource: "bg.svg", position: { x: 960, y: 960 }, scale: 1, rotation: 0, opacity: 1 },
    props: [],
    actors: [],
  } as unknown as Parameters<typeof stage3dCarryReasons>[0]);
  assert.ok(reasons.some((r) => /characters were removed/i.test(r)), reasons.join("; "));
});

const nativeProblem = nativeBinaryProblem();

test("hiding a shot lane hides 3D objects in both Studio preview and native export across cel, dots and lit", { skip: nativeProblem ?? false, timeout: 120_000 }, async () => {
  const binary = nativeRendererBinary();
  const measure = binaryMeasurer(binary);
  const base = nativeSceneFilm({ theme: { background: "smooth-dark", accent: "#635BFF" }, captions: "off", subtitles: false });
  const hiddenLane = "layer-hidden-shot-3d";
  const midHiddenShots = base.shots.map((s, i) => ({
    ...s,
    blocks: [],
    ...(i === 1 ? { layerId: hiddenLane } : {}),
  }));
  const tl = buildTimeline({ ...base, shots: midHiddenShots });
  const visibleFrame = tl[0].from + 2;
  const hiddenFrame = tl[1].from + 2;
  const visibleAgainFrame = tl[2].from + 2;
  const allHiddenLayers = [
    ...defaultTimelineLayers().map((l) => (l.id === CONVERTED_LAYER_IDS.animation ? { ...l, hidden: true } : l)),
    { id: hiddenLane, number: 12, label: "Hidden Shot", locked: false, hidden: true, muted: false, height: 56 },
  ];
  const partialHiddenLayers = [
    ...defaultTimelineLayers(),
    { id: hiddenLane, number: 12, label: "Hidden Shot", locked: false, hidden: true, muted: false, height: 56 },
  ];

  const fixtureBgRel = "backend/testSupport/fixtures/packages/attention-arcs/visuals/canvas.svg";
  const fixtureSvgSources = {
    ...NATIVE_SVG_SOURCES,
    [fixtureBgRel]: fs.readFileSync(resolveRepoPath(fixtureBgRel), "utf8"),
  };

  const emitForTest = (film: Film, format: "long" | "reel") =>
    emitRenderIr({ film, format, svgSources: fixtureSvgSources, measure, resolvePath: resolveRepoPath, showRail: false });

  const exportFramePng = (film: Film, frame: number): Buffer => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-3d-hidden-"));
    try {
      const irPath = stageRenderPackage(emitForTest(film, "long"), tmp);
      const outPng = path.join(tmp, `frame-${frame}.png`);
      execFileSyncBounded(binary, [irPath, "--package", tmp, "--format", "long", "--frame", String(frame), "--out", outPng], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      return fs.readFileSync(outPng);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };

  const makeFilm = (look: "cel" | "dots" | "lit", layers: Film["layers"]): Film => ({
    ...base,
    shots: midHiddenShots,
    layers,
    scene: {
      ...base.scene!,
      renderer: "three",
      treatment: look === "dots" ? "dots-v1" : "cel-v1",
      ...(look === "dots" ? { treatmentResourceHash: DOT_RESOURCE_HASH } : {}),
      ...(look === "lit" ? { lit: { backdropDepth: 160, softness: 14, shadowStrength: 0.45, exposure: 1 } } : {}),
      background: { assetId: "bg-canvas", svgSource: fixtureBgRel, layer: 0, position: { x: 960, y: 960 }, scale: 1, rotation: 0, opacity: 1 },
      props: [],
      stageObjects: [
        { id: "hero-cube", shape: "box", size: [340, 340, 340], color: "#4A78B8", position: { x: 960, y: 960, z: 0 }, rotation: { x: 20, y: 30, z: 0 } },
      ],
    },
  });

  const decodeRgba = (png: Buffer): Buffer => Buffer.from(decodePng(png).rgba);

  const engine = createPreviewEngine({ binary, emit: emitForTest });
  try {
    // Baseline frame with the entire stage hidden (flat theme background only).
    const emptyBaseline = decodeRgba(exportFramePng(makeFilm("cel", allHiddenLayers), hiddenFrame));

    for (const look of ["cel", "dots", "lit"] as const) {
      const film = makeFilm(look, partialHiddenLayers);
      const session = await engine.openSession(film, "long");
      assert.equal(session.supported, true, `${look}: preview session failed: ${JSON.stringify(session)}`);
      if (!session.supported) continue;

      const previewVisible = decodeRgba((await engine.frame(session.session, visibleFrame, { encoding: "png" })).bytes);
      const previewHidden = decodeRgba((await engine.frame(session.session, hiddenFrame, { encoding: "png" })).bytes);
      const previewVisibleAgain = decodeRgba((await engine.frame(session.session, visibleAgainFrame, { encoding: "png" })).bytes);

      const exportVisible = decodeRgba(exportFramePng(film, visibleFrame));
      const exportHidden = decodeRgba(exportFramePng(film, hiddenFrame));
      const exportVisibleAgain = decodeRgba(exportFramePng(film, visibleAgainFrame));

      assert.ok(previewVisible.equals(exportVisible), `${look}: visible shot 0 preview must match export pixel-for-pixel`);
      assert.ok(previewHidden.equals(exportHidden), `${look}: hidden shot 1 preview must match export pixel-for-pixel`);
      assert.ok(previewVisibleAgain.equals(exportVisibleAgain), `${look}: visible shot 2 preview must match export pixel-for-pixel`);
      assert.ok(!previewVisible.equals(emptyBaseline), `${look}: visible shot 0 must draw the 3D object`);
      assert.ok(!previewVisibleAgain.equals(emptyBaseline), `${look}: visible shot 2 must draw the 3D object`);
      assert.ok(previewHidden.equals(emptyBaseline), `${look}: hidden shot 1 must hide 3D objects and shadows completely in preview`);
      assert.ok(exportHidden.equals(emptyBaseline), `${look}: hidden shot 1 must hide 3D objects and shadows completely in export`);
    }

    // Contiguous leading hidden shot uses stage3d.visible and hides shot 0 in both preview and export.
    const leadHiddenFilm: Film = {
      ...makeFilm("lit", partialHiddenLayers),
      shots: base.shots.map((s, i) => ({ ...s, blocks: [], ...(i === 0 ? { layerId: hiddenLane } : {}) })),
    };
    const leadSession = await engine.openSession(leadHiddenFilm, "long");
    assert.equal(leadSession.supported, true, `contiguous hidden shot preview failed: ${JSON.stringify(leadSession)}`);
    if (leadSession.supported) {
      const previewShot0 = decodeRgba((await engine.frame(leadSession.session, visibleFrame, { encoding: "png" })).bytes);
      const exportShot0 = decodeRgba(exportFramePng(leadHiddenFilm, visibleFrame));
      const previewShot1 = decodeRgba((await engine.frame(leadSession.session, hiddenFrame, { encoding: "png" })).bytes);
      const exportShot1 = decodeRgba(exportFramePng(leadHiddenFilm, hiddenFrame));
      assert.ok(previewShot0.equals(exportShot0), "contiguous hidden shot 0 preview must match export");
      assert.ok(previewShot0.equals(emptyBaseline), "contiguous hidden shot 0 must hide 3D objects and shadows");
      assert.ok(previewShot1.equals(exportShot1), "contiguous visible shot 1 preview must match export");
      assert.ok(!previewShot1.equals(emptyBaseline), "contiguous visible shot 1 must draw the 3D object");
    }
  } finally {
    await engine.close();
  }
});
