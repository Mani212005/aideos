/**
 * File Description: Journey for Phase 2 steps P2.2c and P2.3 of the native renderer: a node-graph film (no scene) is drawn natively instead of falling back to Remotion, and looks the same, at every camera angle (`flat`, and since P2.3 `top-down`, `isometric`, `cinematic-tilt`, `low-angle` and `orbit`, CanvasGraph's CSS 3D perspective). For each node-graph fixture the renderer choice in `auto` must pick native in both formats, and its native frames must match the Remotion frames on the stage at the SSIM bar of the native parity reports on every measured frame, none left out. node-graph-flat: the frames 20, 60, 100, 150, 250, 330, 420 and 520, every shot's midpoint (45, 255, 345, 435, 525) and one end-card frame. node-graph-cases (the cases node-graph-flat does not reach: a bright accent, small nodes at a zoom above 9, cards close together, a StatCounter over the canvas): every shot's midpoint, the frames that measured lowest in a sweep of every 15th frame, and one end-card frame. node-graph-quiet-blocks (P2.5e: CodeBlock, ProgressBar, Kicker, Divider and IconLabel blocks on `none` shots, which Film.tsx never draws, no longer send the film to Remotion): each such shot's midpoint, the sweep's lowest frames and one end-card frame. node-graph-isometric, -cinematic-tilt, -low-angle and -orbit (P2.3, node-graph-flat seen through each angle): every shot's midpoint, the lowest frames of a sweep of every 30th frame, a close-up whose lit card spans several raster tiles (240), the zoom transitions (90 and 485) and one end-card frame. node-graph-top-down (drawn as flat): the sweep's lowest frame, a midpoint each side of it and the payoff.
 * Inputs and outputs: test_fixtures/packages/node-graph-flat, node-graph-cases, node-graph-quiet-blocks, node-graph-top-down, node-graph-isometric, node-graph-cinematic-tilt, node-graph-low-angle and node-graph-orbit, the release binary and Remotion -> pass, or a failure naming every film, format and frame under the bar with both frames saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { journey } from "./harness";
import { STAGE_CROP, STAGE_SSIM_MIN, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, ssim, stageNativePackage } from "./nativeFrames";
import { openFilm } from "./remotionFrames";
import { createSelectedRenderer } from "../rendererSelection";
import { createNativeRenderer } from "../nativeRenderer";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";
import type { Renderer } from "../renderJob";

/** Each fixture and its measured frames per format. */
const FIXTURES: Array<{ slug: string; frames: Record<NativeFormat, number[]> }> = [
  // A fixed spread over the story, every shot's midpoint, and one frame of the end card.
  { slug: "node-graph-flat", frames: { long: [20, 45, 60, 100, 150, 250, 255, 330, 345, 420, 435, 520, 525, 700], reel: [20, 45, 60, 100, 150, 250, 255, 330, 345, 420, 435, 520, 525, 640] } },
  // Every shot's midpoint (45, 135, 225, 315, 405, 495), the lowest frames of the sweep, and one frame of the end card.
  { slug: "node-graph-cases", frames: { long: [20, 45, 120, 135, 225, 285, 315, 330, 345, 405, 495, 690], reel: [20, 45, 120, 135, 225, 285, 315, 330, 345, 405, 495, 600] } },
  // node-graph-flat with primitive blocks left on its `none` shots (P2.5e: Film.tsx never draws them): each such shot's
  // midpoint (165, 255, 525), the lowest frames of a sweep of every 15th frame, and one frame of the end card.
  { slug: "node-graph-quiet-blocks", frames: { long: [90, 165, 240, 255, 270, 285, 525, 645], reel: [90, 165, 240, 255, 270, 285, 525, 645] } },
  // P2.3: node-graph-flat seen through each CSS 3D camera angle. Every shot's midpoint (45, 150, 255, 345, 435, 525), the lowest
  // frames of a sweep of every 30th frame (long 270, reel 90 and 270), the close-up whose lit card spans three raster tiles and is
  // drawn through its one-pixel-per-unit render pass (240), the zoom transitions (long 90 and 485) and one frame of the end card.
  ...["isometric", "cinematic-tilt", "low-angle", "orbit"].map((angle) => ({
    slug: `node-graph-${angle}`,
    frames: { long: [45, 90, 150, 240, 255, 270, 345, 435, 485, 525, 700], reel: [45, 90, 150, 240, 255, 270, 345, 435, 525, 640] },
  })),
  // `top-down` draws as flat (no perspective): the sweep's lowest frame (270) with a midpoint each side of it and the payoff.
  { slug: "node-graph-top-down", frames: { long: [150, 255, 270, 345, 525], reel: [150, 255, 270, 345, 525] } },
];

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("node-graph films: the canvas is drawn natively at every camera angle and matches Remotion on the stage at every measured frame", async (ctx) => {
  if (skip) return;
  const below: string[] = [];
  for (const { slug, frames } of FIXTURES) {
    const film = readFilm(slug);
    assert.ok(film, `the ${slug} fixture package is missing`);

    // The renderer choice: before P2.2c every node-graph film went to Remotion, and before P2.3 every one seen through a CSS 3D camera angle.
    const messages: string[] = [];
    const remotion: Renderer = { name: "remotion", prepare: () => assert.fail("Remotion must not render a node-graph film the native renderer can draw"), checkDiskBudget: async () => {}, render: async () => {} };
    const never = new AbortController().signal;
    for (const format of ["long", "reel"] as const) {
      const renderer = createSelectedRenderer({ mode: "auto", remotion: () => remotion, native: () => createNativeRenderer(), onChoice: (_c, message) => messages.push(message) });
      const out = path.join(ctx.workDir, slug, "renders", `${format}.mp4`);
      await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
      await renderer.cleanup?.();
    }
    assert.deepEqual(messages, [`long: native renderer draws "${slug}"`, `reel: native renderer draws "${slug}"`]);

    // Every measured frame of both formats is compared; the failures are collected so one run names them all.
    const remotionFilm = await openFilm(slug);
    try {
      for (const format of ["long", "reel"] as const) {
        const staged = stageNativePackage(film, format, path.join(ctx.workDir, slug, `pkg-${format}`), { pictureOnly: true });
        for (const frame of frames[format]) {
          const nativePng = path.join(ctx.workDir, slug, `native-${format}-${frame}.png`);
          const remotionPng = path.join(ctx.workDir, slug, `remotion-${format}-${frame}.png`);
          renderNativeFrame(staged, format, frame, nativePng);
          await remotionFilm.still(format === "long" ? "Long" : "Reel", frame, remotionPng);
          const score = ssim(nativePng, remotionPng, STAGE_CROP[format]);
          if (score < STAGE_SSIM_MIN) {
            ctx.keep(nativePng);
            ctx.keep(remotionPng);
            below.push(`${slug} ${format} frame ${frame}: SSIM ${score.toFixed(5)}`);
          }
        }
      }
    } finally {
      await remotionFilm.close();
    }
  }
  assert.deepEqual(below, [], `native node-graph frames below the stage bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);
});
