/**
 * File Description: Journey for the native serif slice (Distribution) of the native renderer: a scene film whose cards hold a Distribution (an inset panel with a prompt and a note, under a headline, and alone on the frame stage) is drawn natively, in the italic serif the Chrome path loads (Source Serif 4, vendored under native/fonts), instead of falling back to Remotion. The renderer choice in `auto` must pick native for test_fixtures/packages/distributions in both formats, and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: each card entering and settled, the shots around them, and the end card.
 * Inputs and outputs: test_fixtures/packages/distributions, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { journey } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, stageNativePackage } from "./nativeFrames";
import { matchNativeGolden } from "./nativeGoldens";
import { createSelectedRenderer } from "../rendererSelection";
import { createNativeRenderer } from "../nativeRenderer";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";
import type { Renderer } from "../renderJob";

const SLUG = "distributions";

/** The measured frames: the shot before, each card entering and settled (90 to 240, 330 to 480, 570 to 720), the shots between, and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 95, 100, 108, 115, 130, 150, 190, 230, 285, 335, 345, 352, 360, 380, 400, 440, 470, 525, 575, 585, 592, 600, 625, 650, 690, 710, 765, 785, 880, 971],
  reel: [45, 95, 100, 108, 115, 130, 150, 190, 230, 285, 335, 345, 352, 360, 380, 400, 440, 470, 525, 575, 585, 592, 600, 625, 650, 690, 710, 765, 785, 840, 881],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("distributions: a Distribution in an inset panel, under a headline and alone is drawn natively (serif prompt and winner, bars growing, the sampled chip landing) and matches its native goldens at every measured frame", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  // The renderer choice: before the serif slice a Distribution sent the film to Remotion.
  const messages: string[] = [];
  const remotion: Renderer = { name: "remotion", prepare: () => assert.fail("Remotion must not render a film the native renderer can draw"), checkDiskBudget: async () => {}, render: async () => {} };
  const never = new AbortController().signal;
  for (const format of ["long", "reel"] as const) {
    const renderer = createSelectedRenderer({ mode: "auto", remotion: () => remotion, native: () => createNativeRenderer(), onChoice: (_c, message) => messages.push(message) });
    const out = path.join(ctx.workDir, "renders", `${format}.mp4`);
    await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
    await renderer.cleanup?.();
  }
  assert.deepEqual(messages, [`long: native renderer draws "${SLUG}"`, `reel: native renderer draws "${SLUG}"`]);

  // Every measured frame of both formats is compared; the failures are collected so one run names them all.
  const changed: string[] = [];
  for (const format of ["long", "reel"] as const) {
    const staged = stageNativePackage(film, format, path.join(ctx.workDir, `pkg-${format}`), { pictureOnly: true });
    for (const frame of FRAMES[format]) {
      const problem = matchNativeGolden(ctx, `distribution-bars/${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
      if (problem) changed.push(problem);
    }
  }
  assert.deepEqual(changed, [], `native distributions frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
