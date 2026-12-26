/**
 * File Description: Behavior tests of the 3D stage's contracts and of a scene film in the editor: the projector agrees with three's own camera in both crops, a Three stage names every broken rule and what it misses, a scene that still names characters says they were removed, and the scene survives the editor's layers, save and reload.
 * Inputs and outputs: a designed scene film without characters and synthetic scenes -> observable projection, validation and save outcomes.
 * Used by: npm run test:journeys and the CI journeys job.
 */
import "../testSupport/fixtureVideosDir";
import test from "node:test";
import assert from "node:assert/strict";
import { OrthographicCamera, Vector3 } from "three";
import { parseFilm, type Film } from "../../src/dl/schema";
import { readFilm } from "../pipeline/filmStore";
import { writeFixtureFilm as writeFilm } from "../testSupport/writeFixtureFilm";
import { validateScene } from "../../src/dl/scene/validateScene";
import { validateStageSvgResources } from "../../src/dl/scene/validateStage";
import { applyStageCamera, projectStagePoint, stageViewport } from "../../src/dl/scene/projection";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import type { Scene } from "../../src/dl/scene/types";

// Reads the designed scene fixture with its narration, as the editor opens it.
function sceneFilm(): Film {
  return structuredClone(readFilm("speculative-decoding-designed")!);
}

// Every message the scene validator gives, as one text.
const messages = (scene: Scene): string => validateScene(scene).errors.map((e) => e.message).join("\n");

test("projection agrees with actual orthographic camera matrices in both crops, including rotation and zoom", () => {
  for (const [width, height] of [[1920, 1080], [1080, 1920]]) for (const pose of [{ center: { x: 960, y: 960 }, zoom: 1, rotation: 0 }, { center: { x: 810, y: 910 }, zoom: 1.4, rotation: 21 }]) {
    const vp = stageViewport(width, height), cam = new OrthographicCamera(-vp.halfWidth / pose.zoom, vp.halfWidth / pose.zoom, vp.halfHeight / pose.zoom, -vp.halfHeight / pose.zoom, 0.1, 10000);
    cam.position.set(pose.center.x - 960, 960 - pose.center.y, 2000); cam.rotation.z = pose.rotation * Math.PI / 180; cam.updateMatrixWorld(true);
    for (const p of [{ x: 0, y: 420 }, { x: 1920, y: 1500 }, { x: 420, y: 0 }, { x: 1500, y: 1920 }, { x: 960, y: 960 }]) {
      const v = new Vector3(p.x - 960, 960 - p.y, 0).project(cam), projected = projectStagePoint(p, pose, width, height);
      assert.ok(Math.abs(projected.x - (v.x + 1) * width / 2) < 1e-8);
      assert.ok(Math.abs(projected.y - (1 - v.y) * height / 2) < 1e-8);
    }
  }
});

test("the runtime camera projects a point where the shared projector puts it, in both crops", () => {
  for (const [width, height] of [[1920, 1080], [1080, 1920]]) for (let i = 1; i <= 25; i++) {
    const pose = { center: { x: 960 - i, y: 960 + i }, zoom: 1 + i / 30, rotation: i * 2 }, camera = new OrthographicCamera();
    applyStageCamera(camera, pose, width, height);
    const p = { x: 700 + i * 20, y: 1200 - i * 9 }, seen = new Vector3(p.x - 960, 960 - p.y, i * 3).project(camera), projected = projectStagePoint(p, pose, width, height);
    assert.ok(Math.abs(projected.x - (seen.x + 1) * width / 2) < 1e-8);
    assert.ok(Math.abs(projected.y - (1 - seen.y) * height / 2) < 1e-8);
  }
});

test("a Three stage names each broken rule, and a missing plane file", () => {
  const scene = { ...sceneFilm().scene, renderer: "three" } as Scene;
  assert.match(messages(scene), /no 3D object to draw/);
  assert.match(messages({ ...scene, treatment: "dots-v1" }), /incompatible dots resources/);
  assert.match(messages({ ...scene, treatment: "dots-v1", lit: { backdropDepth: 200, softness: 0.5, shadowStrength: 0.5 } }), /lit look draws only cel-v1 stages/);
  assert.match(messages({ ...scene, treatments: [{ startFrame: 30, endFrame: 20, treatment: "cel-v1" }] }), /spans must be ordered/);
  assert.match(messages({ ...scene, renderer: "svg", treatment: "cel-v1" }), /requires renderer three/);
  const sources = Object.fromEntries([scene.background, ...scene.props].flatMap((a) => a.svgSource ? [[a.svgSource, "<svg/>"]] : []));
  assert.deepEqual(validateStageSvgResources(scene, sources), []);
  assert.match(validateStageSvgResources(scene, {}).join("\n"), /missing SVG resource/);
});

test("a film that still names characters is refused with a message that says they were removed", () => {
  const film = sceneFilm();
  for (const field of ["cast", "performances"]) {
    const old = { ...film, scene: { ...film.scene, renderer: "three", [field]: [{ id: "iona", kind: "character" }] } };
    assert.throws(() => parseFilm(old), /characters were removed from aideos/, field);
    assert.match(messages(old.scene as unknown as Scene), /characters were removed from aideos/, field);
  }
});

test("editor layer conversion, save and reload keep the identical compiled scene", () => {
  const film = sceneFilm();
  writeFilm(film.id, convertLayeredFilmToFilm(convertFilmToLayeredFilm(film), film));
  assert.deepEqual(readFilm(film.id)!.scene, film.scene);
});

test("hidden scene and muted narration flags survive save/reload without stripping the stage", () => {
  const film = sceneFilm(), layered = convertFilmToLayeredFilm(film);
  const sceneLane = layered.clips.find((c) => c.kind === "animation")!.layerId;
  const voiceLane = layered.clips.find((c) => c.kind === "audio")!.layerId;
  const changed = { ...layered, layers: layered.layers.map((l) => ({ ...l, hidden: l.id === sceneLane, muted: l.id === voiceLane })) };
  writeFilm(film.id, convertLayeredFilmToFilm(changed, film));
  const loaded = readFilm(film.id)!;
  assert.deepEqual(loaded.scene, film.scene);
  const reopened = convertFilmToLayeredFilm(loaded);
  assert.equal(reopened.layers.find((l) => l.id === sceneLane)!.hidden, true);
  assert.equal(reopened.layers.find((l) => l.id === voiceLane)!.muted, true);
  const muted = { ...reopened, clips: reopened.clips.map((c) => c.layerId === voiceLane ? { ...c, volume: 0 } : c) };
  const renderFilm = convertLayeredFilmToFilm(muted, loaded);
  assert.equal(renderFilm.voiceover?.volume, 0);
  assert.deepEqual(renderFilm.scene, film.scene);
});
