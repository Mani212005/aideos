/**
 * File Description: Parity journey for slice 1c of the Remotion removal (native Phase 2 step P2.7c): the footage forms slice 1b left on Remotion are drawn natively. (1) A footage hero on an `anchor` stage: test_fixtures/packages/footage-hero-stages (a 2D scene film) and footage-hero-stages-graph (the same shots over a node-graph canvas) each hold an anchored hero that grows from its seed over a camera move and shrinks over its close (Film.tsx's anchored panel, clipped by the `/12` group clip), one on a cut (the whole frame) and one as the last shot, held under the end card; the clips are footage-hero's synthetic 832 x 480 16 fps B-roll and 1280 x 720 24 fps BT.709 clip. (2) Imported video clips under a Three stage: test_fixtures/packages/three-stage-clips is the legacy-iona-p0 Three film with two imported clips with sound (imported-footage's 24 fps stereo clip trimmed and sped up 1.5 times, its 16 fps mono clip slowed to 0.75 at 70% opacity), which the stage's ground plane hides in both renderers, so only their sound is mixed. For every film the renderer choice in `auto` must pick native in both formats and the native frames must match the Remotion frames on the stage at the SSIM bar of the native parity reports on every measured frame; for the Three film the delivered audio of each format must also agree within the slice 4 bars of backend/journeys/audioParity.ts. A footage hero on an `inset` stage is not a valid film (the film schema keeps the inset region for one device or counter) and imported clips under a node-graph canvas need native backdrop blur, so both stay refused and are not measured here.
 * Inputs and outputs: the three fixture packages, the release binaries, ffmpeg and Remotion -> pass, or a failure naming every film, format, frame and audio measure outside the bar, with the frames and tracks saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binaries first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT, type JourneyContext } from "./harness";
import { STAGE_CROP, STAGE_SSIM_MIN, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, ssim, stageNativePackage } from "./nativeFrames";
import { compare, failures, renderNative, renderRemotion, worstGap } from "./audioParity";
import { openFilm } from "./remotionFrames";
import { createSelectedRenderer } from "../rendererSelection";
import { createNativeRenderer } from "../nativeRenderer";
import { ensureRetimedAudio } from "../audio";
import { readFilm, setActiveFilm } from "../pipeline/filmStore";
import { stagePublicDir } from "../pipeline/render";
import { getRetimedAudioRelPath } from "../../src/dl/audio/retime";
import type { Film } from "../../src/dl/schema";
import type { NativeFormat } from "../renderIr/emit";
import type { Renderer } from "../renderJob";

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

/** The measured frames of the Three film: before the first clip (0), the sped-up clip (30, 60), the slowed clip (160, 200), the story's last frame (299) and the end card (330). */
const THREE_FRAMES: Record<NativeFormat, number[]> = {
  long: [0, 30, 60, 140, 160, 200, 299, 330],
  reel: [0, 30, 60, 140, 160, 200, 299, 330],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

// Prepares both formats of a film through the `auto` renderer choice and asserts native draws them (Remotion must never be asked).
async function assertNativeChoice(ctx: JourneyContext, film: Film, slug: string): Promise<void> {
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
}

// Measures every listed frame of both formats against Remotion on the stage and returns the ones under the bar (both PNGs kept).
async function framesBelowBar(ctx: JourneyContext, film: Film, slug: string, frames: Record<NativeFormat, number[]>): Promise<string[]> {
  const below: string[] = [];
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
  return below;
}

journey("footage stages: a footage hero on an anchored panel is drawn natively over a scene and over a node graph and matches Remotion", async (ctx) => {
  if (skip) return;
  const below: string[] = [];
  for (const slug of ["footage-hero-stages", "footage-hero-stages-graph"]) {
    const film = readFilm(slug);
    assert.ok(film, `the ${slug} fixture package is missing`);
    // The renderer choice: before P2.7c a footage hero on an anchor stage sent the film to Remotion.
    await assertNativeChoice(ctx, film, slug);
    below.push(...await framesBelowBar(ctx, film, slug, ANCHOR_FRAMES));
  }
  assert.deepEqual(below, [], `native frames below the stage bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);
});

journey("footage stages: imported video clips under a Three stage are hidden and mixed natively and match Remotion", async (ctx) => {
  if (skip) return;
  const slug = "three-stage-clips";
  const film = readFilm(slug);
  assert.ok(film, `the ${slug} fixture package is missing`);
  // The retimed copies a render job writes first (`retimeAudio`): each sped up or slowed clip's sound track, beside the repository's other retimed audio.
  ensureRetimedAudio(film);
  const retimed = (film.videoClips ?? []).filter((clip) => Math.abs((clip.speed ?? 1) - 1) > 0.001).map((clip) => path.join(REPO_ROOT, getRetimedAudioRelPath(clip.src, clip.speed!)));
  const publicDir = stagePublicDir();
  try {
    // The renderer choice: before P2.7c imported clips under a Three stage sent the film to Remotion.
    await assertNativeChoice(ctx, film, slug);
    // The stage's ground plane covers the clip lane in both renderers, so every frame matches with no clip drawn.
    const below = await framesBelowBar(ctx, film, slug, THREE_FRAMES);
    assert.deepEqual(below, [], `native frames below the stage bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);

    // The delivered audio of each format: Remotion's mix of the composition (in one tab, as imported_footage.journey.ts explains:
    // the end card's freeze drops footage sound only when a tab reaches it from an unfrozen frame) against the native mp4's.
    const problems: string[] = [];
    setActiveFilm(slug);
    for (const format of ["long", "reel"] as const) {
      const remotionWav = path.join(ctx.workDir, slug, `${format}-remotion.wav`);
      const nativeMp4 = path.join(ctx.workDir, slug, `${format}-native.mp4`);
      renderRemotion(format === "long" ? "Long" : "Reel", remotionWav, publicDir?.dir ?? path.join(REPO_ROOT, "public"), 1);
      renderNative(film, format, path.join(ctx.workDir, slug, `${format}-package`), nativeMp4);
      ctx.keep(remotionWav);
      ctx.keep(nativeMp4);
      const c = compare(remotionWav, nativeMp4);
      console.log(`# ${slug} ${format}: peak ${c.peakDb.map((v) => v.toFixed(2)).join(" / ")} dBFS, LUFS ${c.lufs.map((v) => v.toFixed(2)).join(" / ")}, RMS ${c.rmsDb.map((v) => v.toFixed(2)).join(" / ")} dBFS (Remotion / native); worst steady half second ${worstGap(c, true)} dB, worst ramp half second ${worstGap(c, false)} dB; envelope correlation ${c.envelopeCorrelation.toFixed(5)}; sample correlation ${c.sampleCorrelation.value.toFixed(5)} at ${c.sampleCorrelation.lag} samples`);
      problems.push(...failures(format, c));
    }
    assert.deepEqual(problems, [], `native audio outside the parity bar:\n${problems.join("\n")}`);
  } finally {
    publicDir?.cleanup();
    for (const file of retimed) fs.rmSync(file, { force: true });
  }
});
