/**
 * File Description: Journey for Phase 2 step P2.8b of the native renderer: a scene film whose devices are ScaleBars (the one device of an inset panel that opens on a camera move; and a headline over a ScaleBar on the frame stage, the column centred around its 260 px cap) is drawn natively, each bar an svg node in the Render IR `/8` overlay at its pixel-snapped box, instead of falling back to Remotion, and looks the same as its bar grows with the shot's sweep and its label rides the bar's end. The native renderer must prepare test_fixtures/packages/scale-bars in both formats (its emitter and loader accept it), and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: the inset opening and its bar growing, the device card entering and its bar growing, the shots around them, and the end card.
 * Inputs and outputs: test_fixtures/packages/scale-bars, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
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

const SLUG = "scale-bars";

/** The measured frames: the shot before, the inset (90 to 240: opening, its bar growing over the sweep, closing), the shot between, the device card (330 to 480: entering, its bar growing), the shot after, and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 98, 108, 120, 136, 156, 180, 220, 239, 300, 334, 346, 358, 370, 390, 420, 479, 520, 600, 749],
  reel: [45, 98, 108, 120, 136, 156, 180, 220, 239, 300, 334, 346, 358, 370, 390, 420, 479, 520, 659],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("scale bars: a ScaleBar in an inset panel and under a headline is drawn natively and matches its native goldens at every measured frame as its bar grows", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  // The native renderer prepares the film (its emitter and loader accept it): before P2.8b a ScaleBar sent the film to Remotion.
  const never = new AbortController().signal;
  for (const format of ["long", "reel"] as const) {
    const renderer = createNativeRenderer();
    const out = path.join(ctx.workDir, "renders", `${format}.mp4`);
    await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
    await renderer.cleanup?.();
  }

  // Every measured frame of both formats is compared; the failures are collected so one run names them all.
  const changed: string[] = [];
  for (const format of ["long", "reel"] as const) {
    const staged = stageNativePackage(film, format, path.join(ctx.workDir, `pkg-${format}`), { pictureOnly: true });
    for (const frame of FRAMES[format]) {
      const problem = matchNativeGolden(ctx, `scale-bars/${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
      if (problem) changed.push(problem);
    }
  }
  assert.deepEqual(changed, [], `native scale-bar frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
