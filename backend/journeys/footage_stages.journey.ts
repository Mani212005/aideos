/**
 * File Description: Parity journey for slice 1c of the Remotion removal (native Phase 2 step P2.7c): the footage forms slice 1b left on Remotion are drawn natively: a footage hero on an `anchor` stage: backend/testSupport/fixtures/packages/footage-hero-stages (a 2D scene film) and footage-hero-stages-graph (the same shots over a node-graph canvas) each hold an anchored hero that grows from its seed over a camera move and shrinks over its close (Film.tsx's anchored panel, clipped by the `/12` group clip), one on a cut (the whole frame) and one as the last shot, held under the end card; the clips are footage-hero's synthetic 832 x 480 16 fps B-roll and 1280 x 720 24 fps BT.709 clip. For every film the native renderer must prepare it in both formats (its emitter and loader accept it) and the native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame. A footage hero on an `inset` stage is not a valid film (the film schema keeps the inset region for one device or counter) and imported clips under a node-graph canvas need native backdrop blur, so both stay refused and are not measured here.
 * Inputs and outputs: the two fixture packages, the release binaries, ffmpeg and the committed goldens in backend/journeys/goldens/footage-stages/ -> pass, or a failure naming every film, format, frame that changed, with the frames and goldens saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binaries first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import { journey } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired } from "./nativeFrames";
import { assertNativePrepares, goldenFramesChanged } from "./nativeGoldens";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";

/**
 * The measured frames of both anchored-hero films (the story is 390 frames): the canvas before any hero (30); the first anchored
 * hero growing from its seed over the camera move (46, 48, 50) and held (100), then shrinking over its close (125, 131) to its
 * last frame (134); the text card between heroes (150); the hero on a cut (230); the last hero growing (316, 320), closing (385)
 * and held under the end card (400 and the last frame).
 */
const ANCHOR_FRAMES: Record<NativeFormat, number[]> = {
  long: [30, 46, 48, 50, 100, 125, 131, 134, 150, 230, 316, 320, 385, 400, 569],
  reel: [30, 46, 48, 50, 100, 125, 131, 134, 150, 230, 316, 320, 385, 400, 479],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("footage stages: a footage hero on an anchored panel is drawn natively over a scene and over a node graph and matches its native goldens", async (ctx) => {
  if (skip) return;
  const changed: string[] = [];
  for (const slug of ["footage-hero-stages", "footage-hero-stages-graph"]) {
    const film = readFilm(slug);
    assert.ok(film, `the ${slug} fixture package is missing`);
    // The native renderer prepares the film (its emitter and loader accept it): before P2.7c a footage hero on an anchor stage sent the film to Remotion.
    await assertNativePrepares(ctx, film, slug);
    changed.push(...goldenFramesChanged(ctx, film, `footage-stages/${slug}-`, ANCHOR_FRAMES, slug));
  }
  assert.deepEqual(changed, [], `native frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
