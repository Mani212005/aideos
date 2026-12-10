/**
 * File Description: Journey for Phase 2 steps P2.6a and P2.6b of the native renderer: a scene film whose counter shot uses the `inset` stage (a StatCounter in the inset panel, the form AGENTS.md prescribes for a device in a scene film) is drawn natively instead of falling back to Remotion, and looks the same: an inset on a cut (inset-stage), on the first shot, and one that opens on a camera move with Film.tsx's open and close fade and its delayed content (inset-moves, the form compiled films use). For each fixture the renderer choice in `auto` must pick native in both formats, and its native frames must match their committed native goldens (frozen from the last Remotion parity run, where every one met the 0.995 SSIM stage bar of the native parity reports) at the strict golden tolerance on every measured frame, none left out: the shots around the inset, the count running and landed, the panel opening and closing, and the end card.
 * Inputs and outputs: test_fixtures/packages/inset-stage and inset-moves, the release binary and the committed goldens in backend/journeys/goldens/ -> pass, or a failure naming every film, format and frame that changed, with the frame and its golden saved under .ci-artifacts/.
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

/** The measured frames of each fixture per format. */
const FIXTURES: { slug: string; frames: Record<NativeFormat, number[]> }[] = [
  // The rack shot, the counter shot on a cut (counting, then landed), the shot after, and the end card.
  { slug: "inset-stage", frames: { long: [45, 90, 100, 110, 130, 150, 200, 255, 330, 420, 479], reel: [45, 90, 100, 110, 130, 150, 200, 255, 330, 375] } },
  // The first-shot inset, then the inset that opens on a pan (150 to 177, its content fading in from 165), counts, and closes
  // (257 to 269), the shot after, and the end card.
  { slug: "inset-moves", frames: { long: [0, 45, 89, 120, 152, 156, 160, 166, 170, 180, 200, 258, 264, 268, 330, 420, 539], reel: [0, 45, 89, 120, 152, 156, 160, 166, 170, 180, 200, 258, 264, 268, 330, 449] } },
];

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("inset panel: a scene film's counter in the inset panel (on a cut, on the first shot, and opening on a camera move) is drawn natively and matches its native goldens at every measured frame", async (ctx) => {
  if (skip) return;
  const changed: string[] = [];
  for (const { slug, frames } of FIXTURES) {
    const film = readFilm(slug);
    assert.ok(film, `the ${slug} fixture package is missing`);

    // The renderer choice: before P2.6a and P2.6b an inset panel sent the film to Remotion.
    const messages: string[] = [];
    const remotion: Renderer = { name: "remotion", prepare: () => assert.fail("Remotion must not render a film the native renderer can draw"), checkDiskBudget: async () => {}, render: async () => {} };
    const never = new AbortController().signal;
    for (const format of ["long", "reel"] as const) {
      const renderer = createSelectedRenderer({ mode: "auto", remotion: () => remotion, native: () => createNativeRenderer(), onChoice: (_c, message) => messages.push(message) });
      const out = path.join(ctx.workDir, slug, "renders", `${format}.mp4`);
      await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
      await renderer.cleanup?.();
    }
    assert.deepEqual(messages, [`long: native renderer draws "${slug}"`, `reel: native renderer draws "${slug}"`]);

    // Every measured frame of both formats is compared; the failures are collected so one run names them all.
    for (const format of ["long", "reel"] as const) {
      const staged = stageNativePackage(film, format, path.join(ctx.workDir, slug, `pkg-${format}`), { pictureOnly: true });
      for (const frame of frames[format]) {
        const problem = matchNativeGolden(ctx, `inset-panel/${slug}-${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
        if (problem) changed.push(problem);
      }
    }
  }
  assert.deepEqual(changed, [], `native inset-panel frames that no longer match their native goldens:\n${changed.join("\n")}`);
});
