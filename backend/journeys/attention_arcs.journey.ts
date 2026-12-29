/**
 * File Description: Journey for Phase 2 step P2.8c of the native renderer: a scene film whose devices are AttentionArcs (the one device of an inset panel that opens on a camera move, with its note; and a headline over an AttentionArcs on the frame stage) is drawn natively, each device an svg node in the Render IR `/8` overlay, instead of falling back to Remotion, and looks the same as its arcs draw on with the shot's sweep. The native renderer must prepare backend/testSupport/fixtures/packages/attention-arcs in both formats (its emitter and loader accept it), and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: the inset opening and its arcs drawing on, the device card entering and its arcs drawing on, the shots around them, and the end card.
 * Inputs and outputs: backend/testSupport/fixtures/packages/attention-arcs, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import { journey } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired } from "./nativeFrames";
import { assertNativePrepares, goldenFramesChanged } from "./nativeGoldens";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";

const SLUG = "attention-arcs";

/** The measured frames: the shot before, the inset (90 to 240: opening, its arcs drawing on over the sweep, closing), the shot between, the device card (330 to 480: entering, its arcs drawing on), the shot after, and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 98, 112, 120, 136, 156, 180, 196, 220, 239, 300, 334, 346, 358, 370, 390, 420, 479, 520, 600, 749],
  reel: [45, 98, 112, 120, 136, 156, 180, 196, 220, 239, 300, 334, 346, 358, 370, 390, 420, 479, 520, 659],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("attention arcs: an AttentionArcs in an inset panel and under a headline is drawn natively and matches its native goldens at every measured frame as its arcs draw on", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  await assertNativePrepares(ctx, film);
  const changed = goldenFramesChanged(ctx, film, "attention-arcs/", FRAMES);
  assert.deepEqual(changed, [], `native attention-arcs frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
