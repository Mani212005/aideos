/**
 * File Description: Journey for Phase 2 slice 5b of the native renderer: a scene film whose frame cards hold more than a headline and one companion (three or four blocks in any order: a headline with a Body and a TokenStrip, a Kicker over a headline and a Body, a LayerStack, a Plot, a ScaleBar, an AttentionArcs, a VectorSpace, a Distribution or a MatrixGrid sharing the column with other blocks, two growing blocks, blocks with no headline) is drawn natively instead of falling back to Remotion, and looks the same. The renderer choice in `auto` must pick native for test_fixtures/packages/multi-blocks in both formats, and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: each card entering (10 frames in), landed (45) and at the end of its shot (85, after its sweeps).
 * Inputs and outputs: test_fixtures/packages/multi-blocks, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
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
import type { Renderer } from "../renderJob";

const SLUG = "multi-blocks";

/**
 * The measured frames of a film: every frame shot with blocks at 10, 45 and 85 frames in (entering, landed, end of its sweeps), and every inset shot
 * at 8 to 149 frames in (its panel opening, its content sweeping and the panel closing). Both formats read the same shots.
 */
function measuredFrames(film: { fps: number; shots: Array<{ dur: number; stage: string; blocks: unknown[] }> }): number[] {
  const frames: number[] = [];
  let start = 0;
  for (const shot of film.shots) {
    if (shot.stage === "frame" && shot.blocks.length > 0) frames.push(...[10, 45, 85].map((d) => start + d));
    if (shot.stage === "inset") frames.push(...[8, 20, 50, 80, 110, 140, 149].map((d) => start + d));
    start += Math.round(shot.dur * film.fps);
  }
  return frames;
}

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("multi block: shots of three or four blocks in any order are drawn natively and match their native goldens at every measured frame", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  // The renderer choice: before slice 5b any shot of more than a headline and one companion sent the film to Remotion.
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
    for (const frame of measuredFrames(film)) {
      const problem = matchNativeGolden(ctx, `multi-block/${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
      if (problem) changed.push(problem);
    }
  }
  assert.deepEqual(changed, [], `native multi-block frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
