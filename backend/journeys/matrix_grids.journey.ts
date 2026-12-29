/**
 * File Description: Journey for the native serif slice (MatrixGrid) of the native renderer: a scene film whose cards hold a MatrixGrid (an inset panel with its three labels, under a headline swept cell by cell, and alone swept row by row) is drawn natively, in the italic serif the Chrome path loads (Source Serif 4, vendored under native/fonts), instead of falling back to Remotion. The native renderer must prepare backend/testSupport/fixtures/packages/matrix-grids in both formats (its emitter and loader accept it), and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: each card entering and settled, the shots around them, and the end card.
 * Inputs and outputs: backend/testSupport/fixtures/packages/matrix-grids, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import { journey } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired } from "./nativeFrames";
import { assertNativePrepares, goldenFramesChanged } from "./nativeGoldens";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";

const SLUG = "matrix-grids";

/** The measured frames: the shot before, each card entering and settled (90 to 240, 330 to 480, 570 to 720), the shots between, and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 95, 100, 108, 115, 130, 150, 190, 230, 285, 335, 345, 352, 360, 380, 400, 440, 470, 525, 575, 585, 592, 600, 625, 650, 690, 710, 765, 785, 880, 971],
  reel: [45, 95, 100, 108, 115, 130, 150, 190, 230, 285, 335, 345, 352, 360, 380, 400, 440, 470, 525, 575, 585, 592, 600, 625, 650, 690, 710, 765, 785, 840, 881],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("matrix grids: a MatrixGrid in an inset panel, under a headline and alone is drawn natively (the serif A, cells lighting as the sweep passes) and matches its native goldens at every measured frame", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  await assertNativePrepares(ctx, film);
  const changed = goldenFramesChanged(ctx, film, "matrix-grids/", FRAMES);
  assert.deepEqual(changed, [], `native matrix-grids frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
