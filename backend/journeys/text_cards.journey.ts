/**
 * File Description: Journey for Phase 2 step P2.5a of the native renderer: a film whose text cards carry the compiler's headline and support copy (a TextReveal followed by a Body, design.ts `buildTextBlocks`) is drawn natively instead of falling back to Remotion, and looks the same. The Body copy is broken into lines as Chrome breaks `text-wrap: pretty` (one card's copy is re-broken by the pretty pass in both formats, one runs to four lines, one stays on one line). The renderer choice in `auto` must pick native for test_fixtures/packages/text-cards in both formats, and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: each card as its words and copy enter and once they have landed, the shots around them, and the end card.
 * Inputs and outputs: test_fixtures/packages/text-cards, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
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

const SLUG = "text-cards";

/** The measured frames: the shot before, each card entering and landed (90, 210 and 360 start them), the shot after, and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 92, 100, 150, 200, 212, 222, 300, 362, 372, 420, 500, 600, 719],
  reel: [45, 92, 100, 150, 200, 212, 222, 300, 362, 372, 420, 500, 629],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("text cards: headlines with Body copy broken as Chrome breaks text-wrap: pretty are drawn natively and match their native goldens at every measured frame", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  // The renderer choice: before P2.5a a Body block (and a second block in a shot) sent the film to Remotion.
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
      const problem = matchNativeGolden(ctx, `text-cards/${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
      if (problem) changed.push(problem);
    }
  }
  assert.deepEqual(changed, [], `native text-card frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
