/**
 * File Description: Regression for SVG frames that varied between identical renders (Still Talking's golden once did): the native renderer, which exports every film, must draw Still Talking's Long frame 2773 to the same pixels from independently staged packages in cold processes.
 * Inputs and outputs: the committed still-talking fixture at Long frame 2773 and the release binary -> independently rendered PNGs whose decoded pixels must match exactly.
 * Used by: npm run test:journeys and the journeys CI job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { decodeFrame, frameDiff, journey } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, stageNativePackage } from "./nativeFrames";
import { readFilm } from "../pipeline/filmStore";

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("J9 Still Talking frame 2773 reproduces exactly across cold SVG renders", async (ctx) => {
  if (skip) return;
  const film = readFilm("still-talking");
  assert.ok(film, "the still-talking fixture package is missing");
  let reference: ReturnType<typeof decodeFrame> | undefined;
  // Independently staged packages, each frame drawn in its own process, reproduce independent export runs.
  for (let pass = 0; pass < 4; pass++) {
    const staged = stageNativePackage(film, "long", path.join(ctx.workDir, `pkg-${pass}`), { pictureOnly: true });
    const png = path.join(ctx.workDir, `long-2773-${pass}.png`);
    ctx.keep(png);
    renderNativeFrame(staged, "long", 2773, png);
    const actual = decodeFrame(png);
    assert.equal(actual.width, 1920, "long frame width");
    assert.equal(actual.height, 1080, "long frame height");
    if (!reference) reference = actual;
    else assert.equal(frameDiff(reference, actual, 0).changedShare, 0, `still-talking long frame 2773 changed on cold render ${pass + 1}`);
  }
});
