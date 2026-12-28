/**
 * File Description: Unit and E2E render tests for the AIDeos v2 Pluggable 5-Lens Engine, Painter's Desk, Expressive 2D, Miniature Set probe, and Darkroom pass.
 * Inputs and outputs: Temporary procedural plates and Lens specs -> verified MP4 streams, motion diagnostics, and registry/availability assertions.
 * Used by: bun run test and CI test suite.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  applyDarkroomPass,
  buildDarkroomFiltergraph,
  getDarkroomPreset,
  getLens,
  heldFrameIndex,
  isLensRegistered,
  listDarkroomPresets,
  listLenses,
  type Expressive2DSpec,
  type LensPlateProvider,
  type PaintersDeskSpec,
} from "./index";
import { probeMedia, probeVideo } from "../../media/probe";
import { probeMiniatureSetTools } from "./miniature-set/kit";
import { type PlateImage } from "./painters-desk/kit";
import { encodePng } from "../../pictures/png";

// Generates a colorful layered watercolor-style PNG plate with transparent margins for parallax tests.
function makeTestPlate(width: number, height: number, kind: "sky" | "hills" | "sun"): PlateImage {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const idx = (y * width + x) * 4;
      if (kind === "sky") {
        rgba[idx] = Math.round(235 - ny * 45);
        rgba[idx + 1] = Math.round(220 - ny * 35);
        rgba[idx + 2] = Math.round(190 + ny * 35);
        rgba[idx + 3] = 255;
      } else if (kind === "hills") {
        const ridge = 0.52 + 0.1 * Math.sin(nx * Math.PI * 2.4);
        if (ny >= ridge) {
          rgba[idx] = Math.round(48 + (ny - ridge) * 60);
          rgba[idx + 1] = Math.round(92 + (ny - ridge) * 40);
          rgba[idx + 2] = Math.round(115 + (ny - ridge) * 30);
          rgba[idx + 3] = 255;
        }
      } else {
        const dist = Math.hypot((nx - 0.55) * width, (ny - 0.34) * height);
        const radius = Math.min(width, height) * 0.16;
        if (dist <= radius) {
          rgba[idx] = 232;
          rgba[idx + 1] = 104;
          rgba[idx + 2] = 62;
          rgba[idx + 3] = 255;
        }
      }
    }
  }
  return { width, height, rgba };
}

test("lens registry exposes all 4 built-in lenses with valid 4-part folder structure", async () => {
  const lenses = listLenses();
  assert.deepEqual(
    lenses.map((l) => l.id),
    ["live-stage", "expressive-2d", "miniature-set", "painters-desk"],
  );
  assert.equal(isLensRegistered("painters-desk"), true);
  assert.equal(isLensRegistered("expressive-2d"), true);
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

test("heldFrameIndex quantizes on-2s and on-3s cadence while keeping smooth unquantized", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((f) => heldFrameIndex(f, "smooth")), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((f) => heldFrameIndex(f, "on-2s")), [0, 0, 1, 1, 2, 2]);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((f) => heldFrameIndex(f, "on-3s")), [0, 0, 0, 1, 1, 1]);
});

test("miniature-set availability probe checks Baku (ba) and Blender cleanly with zero hard dependency", async () => {
  const none = probeMiniatureSetTools(() => false);
  assert.equal(none.available, false);
  assert.deepEqual(none.toolsChecked, { ba: false, blender: false });

  const bakuOnly = probeMiniatureSetTools((bin) => bin === "ba");
  assert.equal(bakuOnly.available, true);
  assert.deepEqual(bakuOnly.toolsChecked, { ba: true, blender: false });

  const blenderOnly = probeMiniatureSetTools((bin) => bin === "blender");
  assert.equal(blenderOnly.available, true);
  assert.deepEqual(blenderOnly.toolsChecked, { ba: false, blender: true });

  const liveCheck = await getLens("miniature-set").checkAvailability();
  assert.equal(typeof liveCheck.available, "boolean");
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

test("painters-desk renders multi-plane 2.5D parallax with shadows, brush reveal, opt-in provider, and darkroom pass", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-painters-desk-"));
  try {
    const skyPng = path.join(tmpDir, "sky.png");
    const hillsPng = path.join(tmpDir, "hills.png");
    const sunPng = path.join(tmpDir, "sun.png");
    fs.writeFileSync(skyPng, encodePng(makeTestPlate(180, 320, "sky")));
    fs.writeFileSync(hillsPng, encodePng(makeTestPlate(180, 320, "hills")));
    fs.writeFileSync(sunPng, encodePng(makeTestPlate(180, 320, "sun")));

    let providerCalled = false;
    const mockProvider: LensPlateProvider = {
      id: "mock-provider",
      // Returns the prebuilt sun plate when a prompt-driven layer is resolved.
      resolvePlate: async () => {
        providerCalled = true;
        return sunPng;
      },
    };

    const spec: PaintersDeskSpec = {
      id: "desk-unit",
      width: 180,
      height: 320,
      fps: 15,
      durationSec: 1.0,
      background: "#f5efe2",
      camera: {
        zoomStart: 1.0,
        zoomEnd: 1.12,
        panXStart: -16,
        panXEnd: 16,
        focusZStart: -0.4,
        focusZEnd: 0.3,
        blurStrength: 3,
      },
      plates: [
        { id: "sky", path: skyPng, z: -0.6 },
        { id: "sun", prompt: "warm watercolor sun", z: 0.0, reveal: { kind: "ink-bloom", startSec: 0, durationSec: 0.5 } },
        {
          id: "hills",
          path: hillsPng,
          z: 0.35,
          cadence: "on-2s",
          boilPx: 1.5,
          shadow: { offsetX: 6, offsetY: 8, alpha: 0.35, color: "#181210" },
        },
      ],
    };

    const desk = getLens<PaintersDeskSpec>("painters-desk");
    const result = await desk.render({
      spec,
      outDir: path.join(tmpDir, "out"),
      darkroomPreset: "watercolor-paper",
      plateProvider: mockProvider,
    });

    assert.equal(providerCalled, true);
    assert.equal(result.lensId, "painters-desk");
    assert.equal(result.darkroomPreset, "watercolor-paper");
    assert.equal(fs.existsSync(result.mp4Path), true);
    assert.equal(result.metrics?.nonBlankFrames, result.frameCount);
    assert.ok(Number(result.metrics?.meanFrameDelta ?? 0) > 0, "expected measurable 2.5D parallax motion");

    const probed = probeVideo(result.mp4Path);
    assert.equal(probed.width, 180);
    assert.equal(probed.height, 320);
    assert.equal(probeMedia(result.mp4Path).video?.codec, "h264");
    assert.ok(probed.durationSec >= 0.9);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("expressive-2d refuses to render when the requested audio file is missing", async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-expressive-2d-missing-audio-"));
  try {
    const lens = getLens<Expressive2DSpec>("expressive-2d");
    const audioPath = path.join(outDir, "missing.wav");
    await assert.rejects(lens.render({
      spec: {
        id: "missing-audio",
        width: 64,
        height: 64,
        fps: 15,
        durationSec: 0.5,
        elements: [{ kind: "label", text: "HI", x: 20, y: 20, height: 10, startSec: 0, durationSec: 0.4 }],
      },
      audioPath,
      outDir,
    }), { message: `Audio file does not exist: ${audioPath}` });
    assert.equal(fs.existsSync(path.join(outDir, "missing-audio.mp4")), false);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("expressive-2d renders animated stick-figure and progressive doodle draw-on with darkroom finishing", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-expressive-2d-"));
  try {
    const spec: Expressive2DSpec = {
      id: "doodle-unit",
      width: 240,
      height: 360,
      fps: 15,
      durationSec: 1.0,
      style: "chalkboard",
      cadence: "on-2s",
      boilAmp: 2.0,
      elements: [
        { kind: "label", text: "HI!", x: 120, y: 60, height: 32, strokeWidth: 4, startSec: 0, durationSec: 0.4 },
        {
          kind: "stickFigure",
          x: 110,
          y: 220,
          scale: 0.55,
          pose: "wave",
          expression: "happy",
          prop: "lightbulb",
          strokeWidth: 4,
          startSec: 0.1,
          durationSec: 0.6,
        },
        { kind: "arrow", from: [40, 300], to: [200, 300], color: "#fde047", strokeWidth: 4, startSec: 0.3, durationSec: 0.5 },
      ],
    };

    const lens = getLens<Expressive2DSpec>("expressive-2d");
    const rawResult = await lens.render({
      spec,
      outDir: path.join(tmpDir, "out"),
      mp4Name: "raw.mp4",
    });

    assert.equal(rawResult.lensId, "expressive-2d");
    assert.equal(rawResult.metrics?.nonBlankFrames, rawResult.frameCount);
    assert.ok(Number(rawResult.metrics?.meanFrameDelta ?? 0) > 0, "expected measurable stroke draw-on and boil motion");

    const graded = await applyDarkroomPass({
      inputMp4: rawResult.mp4Path,
      outputMp4: path.join(tmpDir, "out", "graded.mp4"),
      preset: "chalk-board",
    });
    assert.equal(fs.existsSync(graded.outputMp4), true);

    const probed = probeMedia(graded.outputMp4).video;
    assert.equal(probed?.width, 240);
    assert.equal(probed?.height, 360);
    assert.equal(probed?.codec, "h264");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
