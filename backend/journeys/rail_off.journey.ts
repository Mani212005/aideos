/**
 * File Description: Journey for the chapter rail switched off: with Remotion's `showRail` composition prop false (`--props='{"showRail":false}'`), the native renderer leaves the rail out exactly as Film.tsx does, so the stage ground continues to the bottom of the frame. The film is the light textured fixture (scene-paper-white: the paper grain, the theme on which the rail failed the Readability gate). For each format the renderer choice in `auto` must still pick native, the staged Render IR must hold no rail node and otherwise equal the default document, and on every measured frame, none left out, the native frame with the rail off must match the Remotion frame with the rail off at the SSIM bar of the native parity reports both on the stage and in the rail band at the bottom of the frame (the rail's scrim height); in that band the native frame with the rail must fall below the bar against the one without it, which shows the band measures the rail.
 * Inputs and outputs: test_fixtures/packages/scene-paper-white, the release binary and Remotion -> pass, or a failure naming every format, frame and region off the bar with the frames saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey } from "./harness";
import { STAGE_CROP, STAGE_SSIM_MIN, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, ssim, stageNativePackage } from "./nativeFrames";
import { openFilm } from "./remotionFrames";
import { createSelectedRenderer } from "../rendererSelection";
import { createNativeRenderer } from "../nativeRenderer";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";
import type { RenderIr } from "../renderIr/schema";
import type { Renderer } from "../renderJob";

/** The light textured fixture: inset-stage on the paper grain of `paper-white`. */
const FIXTURE = "scene-paper-white";

/** The measured frames per format (those of the scene textures journey): the rack shot, the inset counter counting and landed, the shot after, and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 90, 100, 110, 130, 150, 200, 255, 330, 420, 479],
  reel: [45, 90, 100, 110, 130, 150, 200, 255, 330, 375],
};

/** A story frame where the rail shows, for the check that the band measures it. */
const RAIL_FRAME = 150;

/** The rail band of a format: the full width of the frame over the rail's scrim height at the bottom, from the default document's rail node. */
function railBand(ir: RenderIr, format: NativeFormat): string {
  const rail = ir.overlay.find((n) => n.kind === "rail");
  assert.ok(rail && rail.kind === "rail", `the default ${format} document has a rail`);
  const box = rail.placement[format];
  const size = ir.formats[format];
  assert.ok(box && size, `the rail is placed in ${format}`);
  const h = Math.ceil(box.scrimHeight);
  return `crop=${size.width}:${h}:0:${size.height - h}`;
}

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("rail off: with showRail false the native renderer leaves the chapter rail out like Remotion and the textured ground fills the frame", async (ctx) => {
  if (skip) return;
  const film = readFilm(FIXTURE);
  assert.ok(film, `the ${FIXTURE} fixture package is missing`);

  // The renderer choice still picks native, and the package it stages has no rail.
  const messages: string[] = [];
  const remotion: Renderer = { name: "remotion", prepare: () => assert.fail("Remotion must not render a film the native renderer can draw"), checkDiskBudget: async () => {}, render: async () => {} };
  const never = new AbortController().signal;
  for (const format of ["long", "reel"] as const) {
    const renderer = createSelectedRenderer({ mode: "auto", remotion: () => remotion, native: () => createNativeRenderer({ showRail: false }), onChoice: (_c, message) => messages.push(message) });
    const out = path.join(ctx.workDir, "renders", `${format}.mp4`);
    await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
    const staged = JSON.parse(fs.readFileSync(path.join(path.dirname(out), "native-package", "render.json"), "utf8")) as RenderIr;
    assert.equal(staged.overlay.filter((n) => n.kind === "rail").length, 0, `the staged ${format} package draws no rail`);
    await renderer.cleanup?.();
  }
  assert.deepEqual(messages, [`long: native renderer draws "${FIXTURE}"`, `reel: native renderer draws "${FIXTURE}"`]);

  // Every measured frame of both formats is compared; the failures are collected so one run names them all.
  const below: string[] = [];
  const remotionFilm = await openFilm(FIXTURE, { inputProps: { showRail: false } });
  try {
    for (const format of ["long", "reel"] as const) {
      const withRail = stageNativePackage(film, format, path.join(ctx.workDir, `pkg-rail-${format}`), { pictureOnly: true });
      const withoutRail = stageNativePackage(film, format, path.join(ctx.workDir, `pkg-${format}`), { pictureOnly: true, showRail: false });
      const defaultIr = JSON.parse(fs.readFileSync(withRail.irPath, "utf8")) as RenderIr;
      const railOffIr = JSON.parse(fs.readFileSync(withoutRail.irPath, "utf8")) as RenderIr;
      assert.deepEqual(railOffIr, { ...defaultIr, overlay: defaultIr.overlay.filter((n) => n.kind !== "rail") }, `the ${format} document without the rail is the default one less its rail node`);
      const band = railBand(defaultIr, format);
      for (const frame of FRAMES[format]) {
        const nativePng = path.join(ctx.workDir, `native-${format}-${frame}.png`);
        const remotionPng = path.join(ctx.workDir, `remotion-${format}-${frame}.png`);
        renderNativeFrame(withoutRail, format, frame, nativePng);
        await remotionFilm.still(format === "long" ? "Long" : "Reel", frame, remotionPng);
        for (const [region, crop] of [["stage", STAGE_CROP[format]], ["rail band", band]] as const) {
          const score = ssim(nativePng, remotionPng, crop);
          if (score < STAGE_SSIM_MIN) {
            ctx.keep(nativePng);
            ctx.keep(remotionPng);
            below.push(`${format} frame ${frame} ${region}: SSIM ${score.toFixed(5)}`);
          }
        }
      }
      // The band measures the rail: the native frame with the rail is off the bar against the one without it.
      const railPng = path.join(ctx.workDir, `native-rail-${format}-${RAIL_FRAME}.png`);
      renderNativeFrame(withRail, format, RAIL_FRAME, railPng);
      const railScore = ssim(railPng, path.join(ctx.workDir, `native-${format}-${RAIL_FRAME}.png`), band);
      if (railScore >= STAGE_SSIM_MIN) {
        ctx.keep(railPng);
        below.push(`${format} frame ${RAIL_FRAME} rail band: the frame with the rail scores ${railScore.toFixed(5)} against the one without it, so the band does not measure the rail`);
      }
    }
  } finally {
    await remotionFilm.close();
  }
  assert.deepEqual(below, [], `rail-off frames off the bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);
});
