/**
 * File Description: Journey for Phase 2 step P2.5c of the native renderer: a scene film whose devices are LayerStacks (named layers with dimensions, the one device of an inset panel that opens on a camera move; and a headline over an anonymous twelve-bar stack on the frame stage, which grows into all the height the column leaves and whose k / 12 counter gains a digit at 10, widening the label column and moving the centred stack, P2.5d) is drawn natively instead of falling back to Remotion, and looks the same as the sweep lights one bar at a time. The renderer choice in `auto` must pick native for test_fixtures/packages/layer-stacks in both formats, and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: the inset opening, its sweep and close, the device card entering and sweeping, the shots around them, and the end card.
 * Inputs and outputs: test_fixtures/packages/layer-stacks, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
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

const SLUG = "layer-stacks";

/** The measured frames: the shot before, the inset (90 to 240: opening, sweeping, closing), the shot between, the device card (330 to 480: entering, sweeping, its counter reaching 10 at 426), the shot after, and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 98, 110, 140, 170, 200, 230, 239, 300, 332, 344, 380, 420, 426, 440, 460, 470, 520, 600, 749],
  reel: [45, 98, 110, 140, 170, 200, 230, 239, 300, 332, 344, 380, 420, 426, 440, 460, 470, 520, 659],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("layer stacks: a LayerStack in an inset panel and under a headline is drawn natively and matches its native goldens at every measured frame as its bars light", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  // The renderer choice: before P2.5c a LayerStack sent the film to Remotion.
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
      const problem = matchNativeGolden(ctx, `layer-stacks/${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
      if (problem) changed.push(problem);
    }
  }
  assert.deepEqual(changed, [], `native layer-stack frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
