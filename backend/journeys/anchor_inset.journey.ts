/**
 * File Description: Journey for Phase 2 step P2.4 of the native renderer (slice 6 of the Remotion removal): an anchored panel (`stage: "anchor"`, the panel Film.tsx grows out of the node a shot looks at) over a scene film and over a node-graph canvas, and a Three stage on a textured theme, are drawn natively instead of falling back to Remotion, and look the same. The anchored panels are measured still (on a cut and on the first shot) and moving (growing out of their seed over a camera move with their content fading in, standing, and shrinking back over the shot's last 420 ms, their content clipped), and under the end card. For each fixture the renderer choice in `auto` must pick native in both formats, and its native frames must match the Remotion frames on the stage at the SSIM bar of the native parity reports on every measured frame, none left out.
 * Inputs and outputs: test_fixtures/packages/anchor-panels, node-graph-anchors and three-blueprint, the release binary and Remotion -> pass, or a failure naming every film, format and frame under the bar with both frames saved under .ci-artifacts/.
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

/** The measured frames of each fixture per format. */
const FIXTURES: { slug: string; frames: Record<NativeFormat, number[]> }[] = [
  // A scene film: the first-shot anchor (still, 0 to 89), the scene shot, the anchor that grows on a pan (150 to 177, its content
  // fading in from 165), stands, and shrinks back (257 to 269), the shot after, and the end card.
  { slug: "anchor-panels", frames: { long: [0, 45, 89, 120, 150, 152, 156, 160, 166, 170, 176, 180, 200, 257, 258, 260, 264, 268, 269, 330, 420, 539], reel: [0, 45, 89, 120, 150, 152, 156, 160, 166, 170, 176, 180, 200, 257, 258, 260, 264, 268, 269, 330, 449] } },
  // A node-graph film: the anchor that grows out of its node on a pan (90 to 117, content from 105) and shrinks back into it (197
  // to 209), the anchor on a cut (300 to 389), and the last shot's anchor that grows on a zoom-out (480 to 507), shrinks (557 to
  // 569) and holds its last frame under the end card.
  { slug: "node-graph-anchors", frames: { long: [20, 90, 92, 96, 100, 106, 110, 116, 130, 150, 197, 198, 200, 204, 208, 209, 255, 300, 345, 435, 480, 484, 490, 500, 506, 525, 557, 560, 565, 569, 570, 660, 749], reel: [20, 90, 92, 96, 100, 106, 110, 116, 130, 150, 197, 198, 200, 204, 208, 209, 255, 300, 345, 435, 480, 484, 490, 500, 506, 525, 557, 560, 565, 569, 570, 659] } },
  // A Three stage on the blueprint theme: its ground plane covers the texture Film.tsx draws under it, through the story and the end card.
  { slug: "three-blueprint", frames: { long: [0, 45, 90, 150, 220, 299, 300, 479], reel: [0, 45, 90, 150, 220, 299, 300, 389] } },
];

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("anchor panels and Three textures: anchored panels over a scene and a node graph (still, growing, standing, shrinking and under the end card) and a Three stage on a textured theme are drawn natively and match Remotion on the stage at every measured frame", async (ctx) => {
  if (skip) return;
  const below: string[] = [];
  for (const { slug, frames } of FIXTURES) {
    const film = readFilm(slug);
    assert.ok(film, `the ${slug} fixture package is missing`);

    // The renderer choice: before P2.4 an anchored panel or a textured Three stage sent the film to Remotion.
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
  assert.deepEqual(below, [], `native anchor-panel and Three-texture frames below the stage bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);
});
