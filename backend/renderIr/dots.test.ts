/**
 * File Description: Behavioural tests of the dots-v1 treatment on a 3D prop stage (`aideos.render/2`, without characters): the binary mesh file carries point sample fields and line segments and refuses their defects; `buildDots` and `emitStage3dObjects` carry paper materials, ink colour inversion, light-fill preservation, frozen Poisson sample fields, prop edge lines, treatment groups and spans; a cel-only stage emits none of the dots fields; and the Render IR validator refuses incomplete dots fields, wrong part kinds, invalid spans and removed character face materials.
 * Inputs and outputs: synthetic Three.js prop geometry and short mesh parts -> asserted IR values, mesh round-trip bytes and refusals.
 * Used by: npm test (Node test runner).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BoxGeometry, Color, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshToonMaterial } from "three";
import { celRamp, inkMaterial } from "../../src/dl/scene/stageMaterials";
import { buildDots, DOT_TREATMENT } from "../../src/dl/scene/materials/dots";
import { sampleDotSurface } from "../../src/dl/scene/materials/dotSamples";
import { stageTreatmentAt } from "../../src/dl/scene/materials/treatment";
import { emitStage3dObjects, type StageObjectEntry } from "./emitStage3d";
import { decodeMesh, encodeMesh, MeshFileError, type MeshPartData } from "./mesh";
import { RENDER_IR_VERSION_2, type MeshAsset, type Stage3dNode } from "./schema";
import { parseRenderIr } from "./validate";

/** Builds a 3D prop with a dark toon body, an ink outline and a light-fill badge (which stays white paper without dots). */
function buildDottedProp(id = "crate", propEdges = true): { entry: StageObjectEntry; body: Mesh; badge: Mesh; dispose: () => void } {
  const ramp = celRamp();
  const root = new Group();
  root.name = "placement";

  const bodyGeo = new BoxGeometry(1.5, 1.5, 1.5);
  bodyGeo.clearGroups();
  const bodyMat = new MeshToonMaterial({ color: 0x2e4a7d, gradientMap: ramp });
  const body = new Mesh(bodyGeo, bodyMat);
  body.name = "body";
  root.add(body);

  const inkMat = inkMaterial(0.04, 0x101018);
  const bodyInk = new Mesh(bodyGeo, inkMat);
  bodyInk.name = "bodyInk";
  body.add(bodyInk);

  const badgeGeo = new BoxGeometry(0.4, 0.4, 0.1);
  badgeGeo.clearGroups();
  const badgeMat = new MeshBasicMaterial({ color: 0xf4f1ea, side: DoubleSide });
  const badge = new Mesh(badgeGeo, badgeMat);
  badge.name = "badge";
  badge.position.set(0, 0, 0.8);
  root.add(badge);

  return {
    entry: { id, root, treatment: "dots-v1", propEdges },
    body,
    badge,
    dispose: () => {
      bodyGeo.dispose();
      badgeGeo.dispose();
      bodyMat.dispose();
      inkMat.dispose();
      badgeMat.dispose();
      ramp.dispose();
    },
  };
}

/** Wraps a stage3d node and mesh asset into a complete Render IR document. */
function wrapIr(node: Stage3dNode, mesh: MeshAsset, durationFrames = 120) {
  return {
    schema: RENDER_IR_VERSION_2,
    film: { id: "dots-prop-test", fps: 30, durationFrames },
    scene: { width: 1920, height: 1920 },
    formats: { long: { width: 1920, height: 1080 } },
    background: "#0B0D10",
    assets: [mesh],
    camera: {
      centerX: [{ frame: 0, value: 960 }],
      centerY: [{ frame: 0, value: 960 }],
      zoom: [{ frame: 0, value: 1 }],
      rotation: [{ frame: 0, value: 0 }],
    },
    stage: [node],
    overlay: [],
    audio: [],
  };
}

test("the mesh file carries a point sample field and line segments, and refuses their defects", () => {
  const triangle: MeshPartData = { id: "tri", positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: Uint32Array.from([0, 1, 2]) };
  const points: MeshPartData = { id: "tri.dots", kind: "points", positions: Float32Array.from([0.25, 0.25, 0, 0.5, 0.25, 0]), normals: Float32Array.from([0, 0, 1, 0, 0, 1]), ranks: Float32Array.from([0.125, 0.875]), indices: new Uint32Array(0) };
  const lines: MeshPartData = { id: "tri.edges", kind: "lines", positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(0), indices: new Uint32Array(0) };
  const asset: MeshAsset = {
    kind: "mesh", id: "m", path: "meshes/m.mesh",
    parts: [
      { id: "tri", vertices: 3, indices: 3, uv: false },
      { id: "tri.dots", kind: "points", vertices: 2, indices: 0, uv: false },
      { id: "tri.edges", kind: "lines", vertices: 4, indices: 0, uv: false },
    ],
  };
  const bytes = encodeMesh([triangle, points, lines]);
  assert.deepEqual(decodeMesh(bytes, asset), [triangle, points, lines]);
  assert.equal(bytes.length, 8 + 4 + 3 * 12 + 4 * (3 * 6 + 3) + 4 * (2 * 7) + 4 * (4 * 3));

  assert.throws(() => decodeMesh(bytes, { ...asset, parts: [asset.parts[0], { ...asset.parts[1], kind: undefined, indices: 0 }, asset.parts[2]] }), (e: unknown) => e instanceof MeshFileError && /the file's part is points, the IR's is triangles/.test(e.message));
  assert.throws(() => encodeMesh([{ ...points, indices: Uint32Array.from([0]) }]), /a points part has no indices/);
  assert.throws(() => encodeMesh([{ ...points, ranks: Float32Array.from([0.5]) }]), /one rank per point/);
  assert.throws(() => encodeMesh([{ ...lines, positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0]) }]), /whole segments/);
  const flagged = bytes.slice();
  new DataView(flagged.buffer).setUint32(12 + 12 + 8, 48, true);
  assert.throws(() => decodeMesh(flagged, asset), /name two kinds/);
});

test("the point and line parts match the fixture the Rust reader decodes", () => {
  const dir = path.resolve(__dirname, "../../native/aideos-render-ir/fixtures/mesh");
  const spec = JSON.parse(fs.readFileSync(path.join(dir, "dots-parts.json"), "utf8")) as { asset: MeshAsset; parts: Array<{ id: string; kind?: "points" | "lines"; positions: number[]; normals: number[]; ranks?: number[]; indices: number[] }> };
  const bytes = new Uint8Array(fs.readFileSync(path.join(dir, "dots-parts.mesh")));
  const parts: MeshPartData[] = spec.parts.map((p) => ({ id: p.id, ...(p.kind ? { kind: p.kind } : {}), positions: Float32Array.from(p.positions), normals: Float32Array.from(p.normals), ...(p.ranks ? { ranks: Float32Array.from(p.ranks) } : {}), indices: Uint32Array.from(p.indices) }));
  assert.deepEqual(encodeMesh(parts), bytes);
  assert.deepEqual(decodeMesh(bytes, spec.asset), parts);
});

test("buildDots swaps paper and ink materials cleanly, preserves light fills, and restores on dispose", () => {
  const prop = buildDottedProp("toggle", true);
  const origBodyMat = prop.body.material;
  const origBadgeMat = prop.badge.material;
  const dots = buildDots(prop.entry.root, true);
  try {
    dots.setEnabled(true, 1080);
    assert.notEqual(prop.body.material, origBodyMat);
    assert.equal((prop.body.material as MeshBasicMaterial).color.getHex(), DOT_TREATMENT.paper);
    assert.equal((prop.badge.material as MeshBasicMaterial).color.getHex(), 0xffffff);
    dots.setEnabled(false, 1080);
    assert.equal(prop.body.material, origBodyMat);
    assert.equal(prop.badge.material, origBadgeMat);
  } finally {
    dots.dispose();
    assert.equal(prop.body.material, origBodyMat);
    assert.equal(prop.body.children.filter((c) => c.name.endsWith("-dots")).length, 0);
    prop.dispose();
  }
});

test("stageTreatmentAt resolves span override, then group override, then scene default", () => {
  const scene = { treatment: "cel-v1" as const, treatments: [{ startFrame: 30, endFrame: 60, treatment: "dots-v1" as const }] };
  assert.equal(stageTreatmentAt(scene, 10), "cel-v1");
  assert.equal(stageTreatmentAt(scene, 30), "dots-v1");
  assert.equal(stageTreatmentAt(scene, 59), "dots-v1");
  assert.equal(stageTreatmentAt(scene, 60), "cel-v1");
  assert.equal(stageTreatmentAt(scene, 10, "dots-v1"), "dots-v1");
  assert.equal(stageTreatmentAt(scene, 30, "cel-v1"), "dots-v1", "a span wins over the group's own look on the same frame");
});

test("a dotted prop emits paper, inverted ink, frozen Poisson sample field, edge lines and treatment spans", () => {
  const dotted = buildDottedProp("crate", true);
  const celOnly = buildDottedProp("stand", false);
  celOnly.entry.treatment = "cel-v1";
  try {
    const emitted = emitStage3dObjects([dotted.entry, celOnly.entry], 10, {
      treatment: "cel-v1",
      spans: [{ startFrame: 4, endFrame: 8, treatment: "cel-v1" }],
    });
    const doc = wrapIr(emitted.node, emitted.mesh, 10);
    const parsed = parseRenderIr(JSON.stringify(doc));
    assert.ok(parsed.ok, JSON.stringify(parsed.ok ? "" : parsed.error));

    const stage = emitted.node;
    const parts = decodeMesh(emitted.meshBytes, emitted.mesh);
    assert.deepEqual(stage.groups, [{ id: "crate", treatment: "dots-v1" }]);
    assert.deepEqual(stage.spans, [{ startFrame: 4, endFrame: 8, treatment: "cel-v1" }]);
    assert.equal(stage.treatment, "cel-v1");

    const paper = new Color(DOT_TREATMENT.paper);
    const bodyDrawable = stage.drawables.find((d) => d.id === "crate.mesh.body")!;
    assert.equal(bodyDrawable.group, "crate");
    assert.ok(bodyDrawable.dots);
    assert.equal(bodyDrawable.dots.material.kind, "basic");
    assert.deepEqual(bodyDrawable.dots.material.color, paper.toArray());
    // The tone is one minus the mean of the lightest and darkest linear channel of the body colour 0x2e4a7d: a dark fill gets dense dots.
    const linear = (byte: number) => ((byte / 255 + 0.055) / 1.055) ** 2.4;
    assert.ok(Math.abs(bodyDrawable.dots.samples!.tone - (1 - (linear(0x7d) + linear(0x2e)) / 2)) < 1e-6, String(bodyDrawable.dots.samples!.tone));
    assert.ok(bodyDrawable.dots.edges && bodyDrawable.dots.edges.color.join() === "1,1,1");

    // Sample positions and ranks match the deterministic surface sampler bit for bit.
    const expected = sampleDotSurface(dotted.body.geometry);
    const sampleData = parts.find((p) => p.id === bodyDrawable.dots!.samples!.part)!;
    assert.deepEqual(sampleData.positions, expected.getAttribute("position").array);
    assert.deepEqual(sampleData.ranks, expected.getAttribute("rank").array);

    // The edge lines are the box's twelve edges, each between two corners.
    const edges = parts.find((p) => p.id === bodyDrawable.dots!.edges!.part)!.positions;
    assert.equal(edges.length, 12 * 2 * 3);
    assert.ok(edges.every((v) => Math.abs(v) === 0.75), "every end point is a corner of the box");

    const badgeDrawable = stage.drawables.find((d) => d.id === "crate.mesh.badge")!;
    assert.equal(badgeDrawable.dots?.material.kind, "basic");
    assert.deepEqual(badgeDrawable.dots?.material.color, [1, 1, 1]);
    assert.equal(badgeDrawable.dots?.samples, undefined, "light fills carry no dots");

    const inkDrawable = stage.drawables.find((d) => d.id === "crate.mesh.bodyInk")!;
    assert.equal(inkDrawable.dots?.material.kind, "ink");
    assert.deepEqual(inkDrawable.dots?.material.color, [1, 1, 1]);

    // Stand was cel-only and never switched, so it carries no dots look.
    for (const d of stage.drawables.filter((x) => x.id.startsWith("stand."))) {
      assert.equal(d.dots, undefined);
      assert.equal(d.group, undefined);
      assert.ok(Number.isInteger(d.order));
    }

    // Two emits produce identical IR and mesh bytes.
    const again = emitStage3dObjects([dotted.entry, celOnly.entry], 10, {
      treatment: "cel-v1",
      spans: [{ startFrame: 4, endFrame: 8, treatment: "cel-v1" }],
    });
    assert.equal(JSON.stringify(again.node), JSON.stringify(stage));
    assert.deepEqual(again.meshBytes, emitted.meshBytes);
  } finally {
    dotted.dispose();
    celOnly.dispose();
  }
});

test("a cel-only prop stage emits none of the dots fields", () => {
  const prop = buildDottedProp("plain", false);
  prop.entry.treatment = "cel-v1";
  try {
    const emitted = emitStage3dObjects([prop.entry], 4, { treatment: "cel-v1" });
    const text = JSON.stringify(emitted.node);
    for (const field of ['"dots"', '"groups"', '"spans"', '"group"', '"order"']) {
      assert.ok(!text.includes(field), `a cel document says ${field}`);
    }
    assert.ok(decodeMesh(emitted.meshBytes, emitted.mesh).every((p) => p.kind === undefined));
  } finally {
    prop.dispose();
  }
});

test("the validator refuses bad dots references, incomplete orders and invalid spans", () => {
  const prop = buildDottedProp("crate", true);
  try {
    const emitted = emitStage3dObjects([prop.entry], 10, { treatment: "dots-v1" });
    const good = wrapIr(emitted.node, emitted.mesh, 10);
    const issues = (edit: (stage: Stage3dNode) => void): Array<[string, string]> => {
      const doc = structuredClone(good);
      edit(doc.stage[0]);
      const parsed = parseRenderIr(JSON.stringify(doc));
      assert.equal(parsed.ok, false);
      return parsed.ok ? [] : parsed.error.kind === "invalid_document" ? parsed.error.issues.map((i) => [i.code, i.path] as [string, string]) : [];
    };
    const sampled = emitted.node.drawables.findIndex((d) => d.dots?.samples);
    assert.deepEqual(issues((s) => { s.drawables[sampled].group = "nobody"; }), [["unknown_group", `/stage/0/drawables/${sampled}/group`]]);
    assert.deepEqual(issues((s) => { s.drawables[sampled].dots!.samples!.part = s.drawables[0].part; }).map((i) => i[0]), ["part_kind_mismatch"]);
    assert.deepEqual(issues((s) => { delete s.drawables[1].order; }).map((i) => i[0]), ["dots_incomplete"]);
    assert.deepEqual(issues((s) => { delete s.drawables[sampled].group; }).map((i) => i[0]), ["dots_incomplete"]);
    assert.deepEqual(issues((s) => { s.spans = [{ startFrame: 4, endFrame: 4, treatment: "cel-v1" }]; }).map((i) => i[0]), ["invalid_span"]);
    assert.deepEqual(issues((s) => { s.spans = [{ startFrame: 0, endFrame: 26_000_000, treatment: "cel-v1" }]; }).map((i) => i[0]), ["invalid_span"]);
    assert.deepEqual(issues((s) => { s.groups = [...s.groups!, s.groups![0]]; }).map((i) => i[0]), ["duplicate_stage3d_id"]);
  } finally {
    prop.dispose();
  }
});
