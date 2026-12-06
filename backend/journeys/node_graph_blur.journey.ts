/**
 * File Description: Journey for slices 5c and 5d (P2.8) of the native renderer: a node-graph film whose cards overlap (a later card's `backdrop-filter: blur(12px)` blurs the earlier card laid under it) is drawn natively instead of falling back to Remotion, and looks the same as the Remotion render on the stage at every measured frame, in both formats: on a flat camera, seen through the isometric, orbit, cinematic-tilt and low-angle cameras, and as a chain of three overlapping cards.
 * Inputs and outputs: test_fixtures/packages/node-graph-overlap (and its -isometric, -orbit, -cinematic-tilt, -low-angle and -chain variants), the release binary and Remotion (swangle) -> one pass or fail naming every frame below the 0.995 stage SSIM bar.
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

/** Each fixture and its measured frames per format. */
const FIXTURES: Array<{ slug: string; frames: Record<NativeFormat, number[]> }> = [
  // Every shot's midpoint (45, 135, 225, 315, 405), the overlap shot's arrival and hold (195, 255), the lowest frames of the shot changes (120, 285, 345) and one frame of the end card (440).
  { slug: "node-graph-overlap", frames: { long: [45, 120, 135, 195, 225, 255, 285, 315, 345, 405, 440], reel: [45, 120, 135, 195, 225, 255, 285, 315, 345, 405, 440] } },
  // Slice 5d: the same film seen through each CSS 3D camera angle. Every shot's midpoint, the overlap shot's arrival and hold,
  // the lowest frames of a sweep of every 15th frame over the four angles (210, 270, 285, 330, 345, 360) and one frame of the end card.
  ...["isometric", "orbit", "cinematic-tilt", "low-angle"].map((angle) => ({
    slug: `node-graph-overlap-${angle}`,
    frames: { long: [45, 135, 195, 210, 225, 255, 270, 285, 315, 330, 345, 360, 405, 440], reel: [45, 135, 195, 210, 225, 255, 270, 285, 315, 330, 345, 360, 405, 440] },
  })),
  // Slice 5d: a chain of three (the Head card over the Decoder card over the Encoder card), lit together in the chain shot.
  // Every shot's midpoint (45, 135, 225, 315, 405, 495), the chain shot's arrival (285), the lowest frames of a sweep of every
  // 15th frame (120, 150, 330, 345, 450) and one frame of the end card (530).
  { slug: "node-graph-overlap-chain", frames: { long: [45, 120, 135, 150, 225, 285, 315, 330, 345, 405, 450, 495, 530], reel: [45, 120, 135, 150, 225, 285, 315, 330, 345, 405, 450, 495, 530] } },
];

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("node-graph films with overlapping cards: the backdrop blur over another card is drawn natively and matches Remotion on the stage at every measured frame", async (ctx) => {
  if (skip) return;
  const below: string[] = [];
  for (const { slug, frames } of FIXTURES) {
    const film = readFilm(slug);
    assert.ok(film, `the ${slug} fixture package is missing`);

    // The renderer choice: before slice 5c every film with overlapping cards went to Remotion.
    const messages: string[] = [];
    const remotion: Renderer = { name: "remotion", prepare: () => assert.fail("Remotion must not render a node-graph film the native renderer can draw"), checkDiskBudget: async () => {}, render: async () => {} };
    const never = new AbortController().signal;
    for (const format of ["long", "reel"] as const) {
      const renderer = createSelectedRenderer({ mode: "auto", remotion: () => remotion, native: () => createNativeRenderer(), onChoice: (_c, message) => messages.push(message) });
      const out = path.join(ctx.workDir, slug, "renders", `${format}.mp4`);
      await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
      await renderer.cleanup?.();
    }
    assert.deepEqual(messages, [`long: native renderer draws "${slug}"`, `reel: native renderer draws "${slug}"`]);

    // Every measured frame of both formats is compared; the failures are collected so one run names them all.
    const remotionFilm = await openFilm(slug);
    try {
      for (const format of ["long", "reel"] as const) {
        const staged = stageNativePackage(film, format, path.join(ctx.workDir, slug, `pkg-${format}`), { pictureOnly: true });
        for (const frame of frames[format]) {
          const nativePng = path.join(ctx.workDir, slug, `native-${format}-${frame}.png`);
          const remotionPng = path.join(ctx.workDir, slug, `remotion-${format}-${frame}.png`);
          renderNativeFrame(staged, format, frame, nativePng);
          await remotionFilm.still(format === "long" ? "Long" : "Reel", frame, remotionPng);
          const score = ssim(nativePng, remotionPng, STAGE_CROP[format]);
          if (score < STAGE_SSIM_MIN) {
            ctx.keep(nativePng);
            ctx.keep(remotionPng);
            below.push(`${slug} ${format} frame ${frame}: SSIM ${score.toFixed(5)}`);
          }
        }
      }
    } finally {
      await remotionFilm.close();
    }
  }
  assert.deepEqual(below, [], `native node-graph frames below the stage bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);
});
