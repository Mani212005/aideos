/**
 * File Description: Journey for Phase 2 steps P2.4a and P2.4b of the native renderer: a node-graph film on a textured theme (the `blueprint-grid` and `subtle-dots` patterns, and the `paper-fibers` grain of the `paper-white` and `charcoal` themes, which `Film.tsx` draws under the canvas) is drawn natively instead of falling back to Remotion, with its texture in the `aideos.render/7` underlay, and looks the same. For each theme fixture the native renderer must prepare it in both formats (its emitter and loader accept it), and the native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: a spread over the story, every shot's midpoint, and frames through the end card, whose slow push scales the texture (Chrome resamples the texture layer there rather than redrawing it).
 * Inputs and outputs: backend/testSupport/fixtures/packages/node-graph-blueprint, node-graph-dots, node-graph-paper and node-graph-charcoal, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every film, format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { journey } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, stageNativePackage } from "./nativeFrames";
import { matchNativeGolden } from "./nativeGoldens";
import { createNativeRenderer } from "../nativeRenderer";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";

/** The measured frames per format: a spread over the story, every shot's midpoint, and the end card from its start to its last frame. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [20, 45, 150, 255, 345, 435, 525, 570, 600, 660, 749],
  reel: [20, 45, 150, 255, 345, 435, 525, 570, 600, 645],
};

/** The theme fixtures: node-graph-flat on each lowered texture (the paper grain on a light and on a dark theme). */
const FIXTURES = ["node-graph-blueprint", "node-graph-dots", "node-graph-paper", "node-graph-charcoal"];

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("theme textures: node-graph films on the blueprint, dot-grid, paper-white and charcoal themes are drawn natively and match their native goldens at every measured frame", async (ctx) => {
  if (skip) return;
  const changed: string[] = [];
  for (const slug of FIXTURES) {
    const film = readFilm(slug);
    assert.ok(film, `the ${slug} fixture package is missing`);

    // The native renderer prepares the film (its emitter and loader accept it): before P2.4a and P2.4b a textured theme sent the film to Remotion.
    const never = new AbortController().signal;
    for (const format of ["long", "reel"] as const) {
      const renderer = createNativeRenderer();
      const out = path.join(ctx.workDir, slug, "renders", `${format}.mp4`);
      await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
      await renderer.cleanup?.();
    }

    // Every measured frame of both formats is compared; the failures are collected so one run names them all.
    for (const format of ["long", "reel"] as const) {
      const staged = stageNativePackage(film, format, path.join(ctx.workDir, slug, `pkg-${format}`), { pictureOnly: true });
      for (const frame of FRAMES[format]) {
        const problem = matchNativeGolden(ctx, `theme-textures/${slug}-${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
        if (problem) changed.push(problem);
      }
    }
  }
  assert.deepEqual(changed, [], `native theme-texture frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
