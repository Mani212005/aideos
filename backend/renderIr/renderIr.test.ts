/**
 * File Description: Behavioural tests of the Render IR validator: it holds the TypeScript side to the shared fixture verdicts that the Rust loader is also tested against (native/aideos-render-ir/tests/fixtures.rs), checks the version rejection path, round-trips every valid example unchanged, and fails when any committed JSON Schema drifts from the zod source.
 * Inputs and outputs: native/aideos-render-ir/fixtures/** and the committed JSON Schema -> pass or fail.
 * Used by: npm test (found by glob), the CI unit job.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderIrSchemaFiles } from "./jsonSchema";
import { parseRenderIr, validateRenderIr } from "./validate";

const FIXTURES = path.resolve(__dirname, "../../native/aideos-render-ir/fixtures");

type Expected =
  | { kind: "not_json" }
  | { kind: "unsupported_version"; found: string }
  | { kind: "invalid_document"; issues: Array<{ code: string; path?: string }> };
const expectations = JSON.parse(fs.readFileSync(path.join(FIXTURES, "expectations.json"), "utf8")) as { valid: string[]; invalid: Record<string, Expected> };

// Reads one fixture file as text.
const read = (rel: string) => fs.readFileSync(path.join(FIXTURES, rel), "utf8");
// Lists a fixture folder as folder/name.json, sorted.
const listing = (folder: string) => fs.readdirSync(path.join(FIXTURES, folder)).map((f) => `${folder}/${f}`).sort();

test("every fixture file is listed in the shared expectations", () => {
  assert.deepEqual([...expectations.valid].sort(), listing("valid"));
  assert.deepEqual(Object.keys(expectations.invalid).sort(), listing("invalid"));
});

test("valid fixtures load", () => {
  for (const rel of expectations.valid) {
    const result = parseRenderIr(read(rel));
    assert.ok(result.ok, `${rel} should load: ${JSON.stringify(result.ok ? "" : result.error)}`);
  }
});

test("invalid fixtures are refused with the verdict the Rust loader also gives", () => {
  for (const [rel, want] of Object.entries(expectations.invalid)) {
    const result = parseRenderIr(read(rel));
    assert.ok(!result.ok, `${rel} should be refused`);
    assert.equal(result.error.kind, want.kind, rel);
    if (want.kind === "unsupported_version" && result.error.kind === "unsupported_version") {
      assert.equal(result.error.found, want.found, rel);
      assert.equal(result.error.supported, "aideos.render/1, aideos.render/2, aideos.render/3, aideos.render/4, aideos.render/5, aideos.render/6, aideos.render/7, aideos.render/8, aideos.render/9, aideos.render/10, aideos.render/11, aideos.render/12, aideos.render/13, aideos.render/14, aideos.render/15");
    }
    if (want.kind === "invalid_document" && result.error.kind === "invalid_document") {
      const structural = want.issues.every((i) => i.path === undefined);
      if (structural) {
        assert.ok(result.error.issues.every((i) => i.code === "schema"), rel);
      } else {
        const key = (i: { code: string; path?: string }) => `${i.code} ${i.path}`;
        assert.deepEqual(result.error.issues.map(key).sort(), want.issues.map(key).sort(), rel);
      }
    }
  }
});

test("only the exact supported version string is read, and the rest of the document is not consulted for another", () => {
  for (const found of ["aideos.render/0", "aideos.render/1.1", "aideos.render/16", "AIDEOS.RENDER/1", ""]) {
    const result = validateRenderIr({ schema: found });
    assert.ok(!result.ok && result.error.kind === "unsupported_version" && result.error.found === found, found);
  }
});

test("a missing or non-string schema field is an invalid document, not an unsupported version", () => {
  for (const doc of [{}, { schema: 1 }, [1], "aideos.render/1", null]) {
    const result = validateRenderIr(doc);
    assert.ok(!result.ok && result.error.kind === "invalid_document", JSON.stringify(doc));
  }
});

test("the golden example declares both formats and the scene pieces", () => {
  const result = parseRenderIr(read("valid/tiny-scene.json"));
  assert.ok(result.ok);
  const { ir } = result;
  assert.deepEqual(ir.formats, { long: { width: 1920, height: 1080 }, reel: { width: 1080, height: 1920 } });
  assert.equal(ir.film.durationFrames, 90);
  assert.ok(ir.camera);
  assert.deepEqual(ir.overlay.map((n) => n.kind), ["group", "rail", "captions", "endCard"]);
});

test("every committed Render IR schema matches its version in release order", () => {
  const files = renderIrSchemaFiles();
  const directory = path.resolve(FIXTURES, "../schema");
  const committed = fs.readdirSync(directory).filter((name) => /^aideos\.render\.\d+\.schema\.json$/.test(name));
  assert.deepEqual(files.map(([file]) => path.basename(file)).sort(), committed.sort());
  for (const [index, [file, text]] of files.entries()) {
    assert.equal(path.basename(file), `aideos.render.${index + 1}.schema.json`);
    assert.equal(fs.readFileSync(file, "utf8"), text, "run `npm run render-ir:schema`");
  }
});

test("the /2 example and every /1 example survive a JSON round trip unchanged, keeping their version", () => {
  for (const rel of expectations.valid) {
    const original = JSON.parse(read(rel)) as { schema: string };
    const first = validateRenderIr(original);
    assert.ok(first.ok, rel);
    assert.equal(first.ir.schema, original.schema, rel);
    const again = parseRenderIr(JSON.stringify(first.ir));
    assert.ok(again.ok, rel);
    assert.deepEqual(again.ir, first.ir, rel);
  }
  const stage = (JSON.parse(read("valid/stage3d-minimal.json")) as { schema: string }).schema;
  assert.equal(stage, "aideos.render/2");
});

test("a Render IR carrying removed character fields fails with a clear message", () => {
  const result = parseRenderIr(read("invalid/stage3d-characters-removed.json"));
  assert.ok(!result.ok && result.error.kind === "invalid_document");
  assert.ok(result.error.issues.length > 0);
  for (const issue of result.error.issues) {
    assert.equal(issue.code, "characters_removed");
    assert.match(issue.message, /characters were removed/i);
  }
});

test("a /13 document cannot carry /14 camera cuts", () => {
  const doc = { ...JSON.parse(read("valid/minimal-reel.json")), schema: "aideos.render/13", underlay: [] };
  const cuts = [{ at: 15, radiusFrames: 6, move: { kind: "whip-pan", direction: "left" } }];
  assert.equal(validateRenderIr(doc).ok, true);
  assert.equal(validateRenderIr({ ...doc, cuts }).ok, false);
  assert.equal(validateRenderIr({ ...doc, cuts, schema: "aideos.render/14" }).ok, true);
  assert.equal(validateRenderIr({ ...doc, cuts, schema: "aideos.render/15" }).ok, true);
});

test("aideos.render/15 narrows unreachable branches while /14 still reads older engine files", () => {
  const baseV15 = { ...JSON.parse(read("valid/minimal-reel.json")), schema: "aideos.render/15", underlay: [] };
  assert.equal(validateRenderIr(baseV15).ok, true);

  const checkNarrowed = (label: string, patch: Record<string, unknown>) => {
    const asV14 = { ...baseV15, schema: "aideos.render/14", ...patch };
    const asV15 = { ...baseV15, schema: "aideos.render/15", ...patch };
    assert.equal(validateRenderIr(asV14).ok, true, `${label}: /14 must still accept legacy shape`);
    assert.equal(validateRenderIr(asV15).ok, false, `${label}: /15 must refuse unreachable branch`);
  };

  // Non-linear camera and audio gainEnvelope eases.
  checkNarrowed("non-linear camera ease", {
    camera: {
      centerX: [{ frame: 0, value: 960, ease: "expoOut" }, { frame: 10, value: 900 }],
      centerY: [{ frame: 0, value: 960 }],
      zoom: [{ frame: 0, value: 1 }],
      rotation: [{ frame: 0, value: 0 }],
    },
  });
  checkNarrowed("non-linear audio gainEnvelope", {
    assets: [{ kind: "audio", id: "vo", path: "audio/vo.wav" }],
    audio: [{ id: "c1", asset: "vo", startFrame: 0, durationFrames: 30, sourceStartMs: 0, gain: 1, gainEnvelope: [{ frame: 0, value: 0, ease: "expoOut" }, { frame: 10, value: 1 }] }],
  });

  // Unreachable text.align = "right".
  checkNarrowed("text align right", {
    assets: [{ kind: "font", id: "f1", path: "fonts/f.ttf", family: "Geist", weight: 400 }],
    overlay: [{ kind: "text", id: "t1", text: "Hi", font: "f1", color: "#FFFFFF", align: "right", lineHeight: 1.2, letterSpacing: 0, tracks: [], placement: { reel: { x: 0, y: 0, w: 100, h: 40, fontSize: 20 } } }],
  });

  // Unreachable node-level scaleY on overlay group.
  checkNarrowed("group scaleY node track", {
    overlay: [{ kind: "group", id: "g1", x: 0, y: 0, scale: 1, rotation: 0, tracks: [{ property: "scaleY", keyframes: [{ frame: 0, value: 1 }] }], children: [] }],
  });

  // Unreachable visible/opacity on captions and opacity on rail.
  checkNarrowed("captions visible", {
    assets: [{ kind: "font", id: "f1", path: "fonts/f.ttf", family: "Geist", weight: 400 }],
    overlay: [{ kind: "captions", id: "cap", visible: { fromFrame: 0, toFrame: 10 }, font: "f1", color: "#FFFFFF", highlightColor: "#635BFF", backgroundColor: "#000000", words: [], placement: { reel: { fontSize: 40, spans: [{ fromFrame: 0, x: 0.5, y: 0.8 }] } } }],
  });
  checkNarrowed("rail opacity", {
    assets: [{ kind: "font", id: "f1", path: "fonts/f.ttf", family: "Geist", weight: 400 }],
    overlay: [{ kind: "rail", id: "r1", opacity: 0.5, font: "f1", ink: "#FFFFFF", labelColor: "#CCCCCC", accent: "#635BFF", trackColor: "#333333", scrim: "#000000", chapters: [{ title: "One", startFrame: 0, endFrame: 30 }], placement: { reel: { x: 0, y: 0, w: 100, h: 20, fontSize: 14, scrimHeight: 40 } } }],
  });

  // Unreachable video tracks / visible / opacity.
  checkNarrowed("video node track", {
    assets: [{ kind: "video", id: "v1", path: "footage/v.mp4", sha256: "a".repeat(64), width: 640, height: 360, frameCount: 30, color: { matrix: "bt709", range: "limited" } }],
    overlay: [{ kind: "video", id: "vn1", asset: "v1", frames: [{ frame: 0, value: 0 }], tracks: [{ property: "opacity", keyframes: [{ frame: 0, value: 1 }] }], placement: { reel: { x: 0, y: 0, w: 100, h: 100 } } }],
  });

  // Unreachable image.elementTracks uniform scale & spline ease.
  checkNarrowed("image elementTrack uniform scale", {
    assets: [{ kind: "image", id: "i1", path: "pictures/a.png", sha256: "a".repeat(64), width: 64, height: 64 }],
    stage: [{ kind: "image", id: "in1", asset: "i1", x: 0, y: 0, scale: 1, rotation: 0, layer: 0, width: 64, height: 64, element: "a", tracks: [], elementTracks: [{ target: "a", property: "scale", keyframes: [{ frame: 0, value: 1 }] }] }],
  });
  checkNarrowed("image elementTrack spline ease", {
    assets: [{ kind: "image", id: "i1", path: "pictures/a.png", sha256: "a".repeat(64), width: 64, height: 64 }],
    stage: [{ kind: "image", id: "in1", asset: "i1", x: 0, y: 0, scale: 1, rotation: 0, layer: 0, width: 64, height: 64, element: "a", tracks: [], elementTracks: [{ target: "a", property: "opacity", keyframes: [{ frame: 0, value: 0, ease: "spline" }, { frame: 10, value: 1 }] }] }],
  });

  // Unreachable stage3d basic base material, polygonOffset, opacity, and omitted mesh part kind.
  const stage3dBase = JSON.parse(read("valid/stage3d-minimal.json"));
  const v14Stage = { ...stage3dBase, schema: "aideos.render/14", underlay: [] };
  assert.equal(validateRenderIr(v14Stage).ok, true, "legacy stage3d /14 with omitted part kind, basic, double, and polygonOffset still validates");
  assert.equal(validateRenderIr({ ...v14Stage, schema: "aideos.render/15" }).ok, false, "/15 refuses legacy stage3d variants");
  const cleanV15Stage = {
    ...v14Stage,
    schema: "aideos.render/15",
    assets: v14Stage.assets.map((a: { kind: string; parts?: Array<Record<string, unknown>> }) =>
      a.kind === "mesh" ? { ...a, parts: a.parts!.map((p) => ({ ...p, kind: p.kind ?? "triangles" })) } : a,
    ),
    stage: v14Stage.stage.map((n: Record<string, unknown>) =>
      n.kind === "stage3d"
        ? {
            ...n,
            drawables: (n.drawables as Array<Record<string, unknown>>).map((d) => ({
              ...d,
              material: (d.material as { kind: string }).kind === "ink"
                ? { kind: "ink", color: [0.012, 0.01, 0.02], width: 0.04, side: "back" }
                : { kind: "toon", color: [0.46, 0.08, 0.03], side: "front" },
            })),
          }
        : n,
    ),
  };
  assert.equal(validateRenderIr(cleanV15Stage).ok, true, "stage3d /15 with explicit part kind and front toon / back ink validates");
  const missingPartKind = structuredClone(cleanV15Stage);
  delete (missingPartKind.assets[0].parts[0] as Record<string, unknown>).kind;
  assert.equal(validateRenderIr(missingPartKind).ok, false, "/15 requires explicit mesh part kind");
  const withBasicMat = structuredClone(cleanV15Stage);
  withBasicMat.stage[1].drawables[0].material = { kind: "basic", color: [1, 0, 0], side: "front" };
  assert.equal(validateRenderIr({ ...withBasicMat, schema: "aideos.render/14" }).ok, true);
  assert.equal(validateRenderIr(withBasicMat).ok, false, "/15 refuses basic base material on stage3d");
  const withDoubleSide = structuredClone(cleanV15Stage);
  withDoubleSide.stage[1].drawables[0].material = { kind: "toon", color: [1, 0, 0], side: "double" };
  assert.equal(validateRenderIr({ ...withDoubleSide, schema: "aideos.render/14" }).ok, true);
  assert.equal(validateRenderIr(withDoubleSide).ok, false, "/15 refuses double-sided base material on stage3d");
  const withPolygonOffset = structuredClone(cleanV15Stage);
  withPolygonOffset.stage[1].drawables[0].material = { kind: "toon", color: [1, 0, 0], side: "front", polygonOffset: { factor: -2, units: -2 } };
  assert.equal(validateRenderIr({ ...withPolygonOffset, schema: "aideos.render/14" }).ok, true);
  assert.equal(validateRenderIr(withPolygonOffset).ok, false, "/15 refuses polygonOffset on stage3d base material");
  const withStageOpacity = structuredClone(cleanV15Stage);
  withStageOpacity.stage[1].opacity = 0.5;
  assert.equal(validateRenderIr({ ...withStageOpacity, schema: "aideos.render/14" }).ok, true);
  assert.equal(validateRenderIr(withStageOpacity).ok, false, "/15 refuses stage3d opacity");
  // stage3d.visible IS still allowed in /15 (used for contiguous hidden shot lanes).
  const withStageVisible = structuredClone(cleanV15Stage);
  withStageVisible.stage[1].visible = { fromFrame: 0, toFrame: 2 };
  assert.equal(validateRenderIr(withStageVisible).ok, true, "/15 keeps stage3d visible for hidden shot lanes");
});
