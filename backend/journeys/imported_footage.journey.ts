/**
 * File Description: Parity journey for slice 1b of the Remotion removal (native Phase 2 step P2.7b): a 2D scene film that plays imported footage is drawn and mixed natively instead of falling back to Remotion. test_fixtures/packages/imported-footage holds three imported video clips with sound (a 24 fps stereo clip trimmed and sped up 1.5 times with its linked audio clip, a 16 fps mono clip slowed to 0.75 at 70% opacity with no linked clip, the stereo clip again trimmed and linked, running past the story under the end card), a text card, a full-screen footage hero playing the mono clip with its sound as the last shot, held under the end card, and overlay clips above the stage (a PNG and a JPEG image overlay, placed and in the bottom band, one held under the end card; a bottom-band headline, a placed headline, a caption-size text and a standalone subtitle cue). The renderer choice in `auto` must pick native in both formats; the native frames must match the Remotion frames on the stage at the SSIM bar of the native parity reports on every measured frame (the clip lane lies under the scene's opaque canvas, so it never shows, in either renderer); and the delivered audio of each format (Remotion's WAV of the composition, the native mp4) must agree within the slice 4 bars of backend/journeys/audioParity.ts: every clip's own sound track at its volume and speed, each linked audio clip on the narration ramps, the hero's sound, and no footage sound under the end card (Remotion's freeze of the story drops it).
 * Inputs and outputs: test_fixtures/packages/imported-footage, the release binaries, ffmpeg and Remotion -> pass, or a failure naming every format, frame and audio measure outside the bar, with the frames and tracks saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binaries first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT } from "./harness";
import { STAGE_CROP, STAGE_SSIM_MIN, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, ssim, stageNativePackage } from "./nativeFrames";
import { compare, failures, renderNative, renderRemotion, worstGap } from "./audioParity";
import { openFilm } from "./remotionFrames";
import { createSelectedRenderer } from "../rendererSelection";
import { createNativeRenderer } from "../nativeRenderer";
import { ensureRetimedAudio, retimeAudioSync } from "../audio";
import { packageDir, readFilm, setActiveFilm } from "../pipeline/filmStore";
import { stagePublicDir } from "../pipeline/render";
import { getRetimedAudioRelPath } from "../../src/dl/audio/retime";
import type { NativeFormat } from "../renderIr/emit";
import type { Renderer } from "../renderJob";

const SLUG = "imported-footage";

/**
 * The measured frames: before any clip (0), the bottom-band headline overlay entering (15) over the first clip (30, also the
 * placed image), the text card (75), the slowed clip (130) under the placed headline and the bottom-band image (140), the caption
 * overlay (190), the third clip (250) and the subtitle cue (260), the hero's first frames and its drift (270, 271, 300) under the
 * last image overlay (340), the story's last frame (359) and the end card over the held hero and image.
 */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [0, 15, 30, 75, 130, 140, 190, 250, 260, 270, 271, 300, 340, 359, 400, 539],
  reel: [0, 15, 30, 75, 130, 140, 190, 250, 260, 270, 271, 300, 340, 359, 400, 449],
};

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("imported footage: a scene film's imported clips, their sound and a footage hero with sound are drawn and mixed natively and match Remotion", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);

  // The renderer choice: before P2.7b imported clips and footage sound sent the film to Remotion.
  const messages: string[] = [];
  const remotion: Renderer = { name: "remotion", prepare: () => assert.fail("Remotion must not render a film the native renderer can draw"), checkDiskBudget: async () => {}, render: async () => {} };
  const never = new AbortController().signal;
  // The retimed copies a render job writes first (`retimeAudio`): the linked clip's own (in the package, as its `retimedSrc`
  // names) and each sped up clip's sound track (beside the repository's other retimed audio).
  const pkg = packageDir(SLUG);
  const linked = film.audioClips!.find((clip) => clip.retimedSrc)!;
  retimeAudioSync(linked.src, linked.speed!, { outPath: path.join(pkg, path.relative(`videos/${SLUG}`, linked.retimedSrc!)) });
  ensureRetimedAudio(film);
  const retimed = (film.videoClips ?? []).filter((clip) => Math.abs((clip.speed ?? 1) - 1) > 0.001).map((clip) => path.join(REPO_ROOT, getRetimedAudioRelPath(clip.src, clip.speed!)));
  const publicDir = stagePublicDir();
  try {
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
    assert.deepEqual(below, [], `native frames below the stage bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);

    // The delivered audio of each format: Remotion's mix of the composition against the native mp4's. Remotion renders it in one
    // browser tab: under the end card's freeze an <OffthreadVideo> registers its sound only on a frame whose tab last rendered a
    // different frame (Remotion clears the registered media after every frame and re-registers on a changed value), so with
    // several tabs footage sound leaks into whichever end card frames a tab reached from an unfrozen one (one frame, 33 ms, on
    // this fixture at the default concurrency). One tab gives the freeze's own result, every footage sound cut where the end
    // card starts, which the native mixer reproduces.
    const problems: string[] = [];
    setActiveFilm(SLUG);
    for (const format of ["long", "reel"] as const) {
      const remotionWav = path.join(ctx.workDir, `${format}-remotion.wav`);
      const nativeMp4 = path.join(ctx.workDir, `${format}-native.mp4`);
      renderRemotion(format === "long" ? "Long" : "Reel", remotionWav, publicDir?.dir ?? path.join(REPO_ROOT, "public"), 1);
      renderNative(film, format, path.join(ctx.workDir, `${format}-package`), nativeMp4);
      ctx.keep(remotionWav);
      ctx.keep(nativeMp4);
      const c = compare(remotionWav, nativeMp4);
      console.log(`# ${format}: peak ${c.peakDb.map((v) => v.toFixed(2)).join(" / ")} dBFS, LUFS ${c.lufs.map((v) => v.toFixed(2)).join(" / ")}, RMS ${c.rmsDb.map((v) => v.toFixed(2)).join(" / ")} dBFS (Remotion / native); worst steady half second ${worstGap(c, true)} dB, worst ramp half second ${worstGap(c, false)} dB; envelope correlation ${c.envelopeCorrelation.toFixed(5)}; sample correlation ${c.sampleCorrelation.value.toFixed(5)} at ${c.sampleCorrelation.lag} samples`);
      problems.push(...failures(format, c));
    }
    assert.deepEqual(problems, [], `native audio outside the parity bar:\n${problems.join("\n")}`);
  } finally {
    publicDir?.cleanup();
    for (const file of retimed) fs.rmSync(file, { force: true });
  }
});
