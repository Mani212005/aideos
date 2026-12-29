/**
 * File Description: Journey for Phase 2 step P2.5b of the native renderer: a scene film whose devices are TokenStrips (the one device of an inset panel that opens on a camera move, its chips wrapping on the long frame; and a headline followed by a TokenStrip on the frame stage, the compiler's device card) is drawn natively instead of falling back to Remotion, and looks the same as the sweep lights each chip. The native renderer must prepare backend/testSupport/fixtures/packages/token-strips in both formats (its emitter and loader accept it), and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: the inset opening, its sweep and close, the device card entering and sweeping, the shots around them, and the end card.
 * Inputs and outputs: backend/testSupport/fixtures/packages/token-strips, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import { journey } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired } from "./nativeFrames";
import { assertNativePrepares, goldenFramesChanged } from "./nativeGoldens";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";

const SLUG = "token-strips";

/** The measured frames: the shot before, the inset (90 to 240: opening, sweeping, closing), the shot between, the device card (330 to 480: entering, sweeping), the shot after, and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 98, 110, 140, 170, 200, 230, 239, 300, 332, 344, 380, 420, 470, 520, 600, 749],
  reel: [45, 98, 110, 140, 170, 200, 230, 239, 300, 332, 344, 380, 420, 470, 520, 659],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("token strips: a TokenStrip in an inset panel and under a headline is drawn natively and matches its native goldens at every measured frame as its chips light", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  await assertNativePrepares(ctx, film);
  const changed = goldenFramesChanged(ctx, film, "token-strips/", FRAMES);
  assert.deepEqual(changed, [], `native token-strip frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
