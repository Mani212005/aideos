/**
 * File Description: Opt-in custom SVG animation frame strip for visual review, drawn with the native renderer (`aideos-render`).
 * Inputs and outputs: demo SVG animation -> rendered PNG strip and dimension assertions
 * Used by: npm run test:live / npm run test:visual (opt-in, excluded from CI).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { nativeJourneyProblem, renderNativeFrame, stageNativePackage } from "../journeys/nativeFrames";
import { readPngHeader } from "../pictures/png";
import { makeDemoFilm } from "../testSupport/svgAnimation";

const OUT_STRIP_DIR = path.resolve("out/svg_movie");

// A-14: Visual review: render a frame strip of the animated scene natively for human inspection.
test("A-14 / Visual Review: render a custom SVG animation frame strip to out/svg_movie/", (t) => {
  if (process.env.RUN_VISUAL_TESTS !== "1") {
    t.skip("Visual review test: run with npm run test:visual");
    return;
  }

  const problem = nativeJourneyProblem();
  if (problem) {
    t.skip(`Native renderer unavailable: ${problem}`);
    return;
  }

  fs.mkdirSync(OUT_STRIP_DIR, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-svg-strip-"));
  try {
    const staged = stageNativePackage(makeDemoFilm(), "long", stageDir, { pictureOnly: true, showRail: false });
    const sampleFrames = [0, 12, 30, 48, 66, 84, 102, 119];
    for (const f of sampleFrames) {
      const outPng = path.join(OUT_STRIP_DIR, `strip_${String(f).padStart(3, "0")}.png`);
      renderNativeFrame(staged, "long", f, outPng);
      const dims = readPngHeader(fs.readFileSync(outPng));
      assert.deepEqual({ width: dims.width, height: dims.height }, { width: 1920, height: 1080 }, `Strip frame ${f} must be a true 1920x1080 raster`);
    }

    console.log(`✓ A-14 Complete: Rendered ${sampleFrames.length} native animation strip frames to ${OUT_STRIP_DIR}`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
});
