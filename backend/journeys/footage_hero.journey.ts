/**
 * File Description: Journey for Phase 2 step P2.7 of the native renderer: a scene film whose shots play footage as a full-screen AnalogyInset (the hero `footageWiring.ts` wires a finished B-roll or an imported clip into: a 832 x 480 16 fps B-roll shape and a 1280 x 720 24 fps BT.709 clip, both synthetic lavfi material) is drawn natively, each clip a video node of the Render IR `/9` decoded by ffmpeg with an accurate seek and converted as Remotion's compositor converts it, instead of falling back to Remotion. The renderer choice in `auto` must pick native for test_fixtures/packages/footage-hero in both formats, and its native frames must match the Remotion frames on the stage at the SSIM bar of the native parity reports on every measured frame, none left out: the shot before, each hero's first frames, its drift and the source frames between the film's frames, the text card between the heroes, the last hero held under the end card.
 * Inputs and outputs: test_fixtures/packages/footage-hero, the release binary, ffmpeg and Remotion -> pass, or a failure naming every format and frame under the bar with both frames saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { journey } from "./harness";
import { STAGE_CROP, STAGE_SSIM_MIN, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, ssim, stageNativePackage } from "./nativeFrames";
import { openFilm } from "./remotionFrames";
import { createSelectedRenderer } from "../rendererSelection";
import { createNativeRenderer } from "../nativeRenderer";
import { readFilm } from "../pipeline/filmStore";
import type { NativeFormat } from "../renderIr/emit";
import type { Renderer } from "../renderJob";

const SLUG = "footage-hero";

/** The measured frames: the shot before (45), the B-roll hero (60 to 179: its first two frames, frames that share a 16 fps source frame, its drift), the text card (200, 249), the imported clip (270 to 389: the same), and the end card over the held last frame. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 60, 61, 62, 75, 100, 130, 179, 200, 249, 270, 271, 272, 300, 350, 389, 400, 450, 569],
  reel: [45, 60, 61, 62, 75, 100, 130, 179, 200, 249, 270, 271, 272, 300, 350, 389, 400, 479],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("footage hero: a full-screen footage AnalogyInset is drawn natively and matches Remotion on the stage at every measured frame", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  // The renderer choice: before P2.7 footage sent the film to Remotion.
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
  const below: string[] = [];
  const remotionFilm = await openFilm(SLUG);
  try {
    for (const format of ["long", "reel"] as const) {
      const staged = stageNativePackage(film, format, path.join(ctx.workDir, `pkg-${format}`), { pictureOnly: true });
      for (const frame of FRAMES[format]) {
        const nativePng = path.join(ctx.workDir, `native-${format}-${frame}.png`);
        const remotionPng = path.join(ctx.workDir, `remotion-${format}-${frame}.png`);
        renderNativeFrame(staged, format, frame, nativePng);
        await remotionFilm.still(format === "long" ? "Long" : "Reel", frame, remotionPng);
        const score = ssim(nativePng, remotionPng, STAGE_CROP[format]);
        if (score < STAGE_SSIM_MIN) {
          ctx.keep(nativePng);
          ctx.keep(remotionPng);
          below.push(`${format} frame ${frame}: SSIM ${score.toFixed(5)}`);
        }
      }
    }
  } finally {
    await remotionFilm.close();
  }
  assert.deepEqual(below, [], `native footage frames below the stage bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);
});
