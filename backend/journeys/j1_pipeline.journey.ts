/**
 * File Description: Journeys J1, J3 (seek order) and J12 on one real production of the non-character scene film: script to rendered wide and reel mp4s through runProduction (owner voice via fake voice service, null engine, native renderer), checking that every frame of the native export is a pure function of its frame number, the rendered frames are drawn and move across the cue window, and no temp folders or excess disk are left behind.
 * Inputs and outputs: the scene film look and design (sceneFilm.ts) -> assertions about stages, outputs, multi-thread export determinism, cold parity and temp hygiene; failing frames are saved under .ci-artifacts/.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, decodeFrame, extractFramePng, frameDiff, frameStats, probeVideo, sizeOf, tempEntries } from "./harness";
import { produceSceneFilm, type SceneProduction } from "./sceneFilm";
import { nativeJourneyProblem, nativeJourneysRequired, psnrDb, renderNativeFrame, stageNativePackage } from "./nativeFrames";
import { readFilm } from "../pipeline/filmStore";
import { FAKE_OWNER_BACKEND_NAME } from "../testSupport/fakeVcd";
import { reelForRender } from "../reelCut/store";
import { createRenderJob } from "../renderJob";
import { createNativeRenderer } from "../nativeRenderer";

const SLUG = "journey-scene-pipeline";
const WINDOW = 15;

let production: Promise<{ run: SceneProduction; tempBefore: string[]; tempAfter: string[] }> | undefined;
/** Produces the film once per test process; every journey below reads the same finished run. */
function produced() {
  production ??= (async () => {
    const tempBefore = tempEntries();
    const run = await produceSceneFilm(SLUG, { windowFrames: WINDOW, request: { formats: ["long", "reel"] } });
    return { run, tempBefore, tempAfter: tempEntries() };
  })();
  return production;
}

journey("J1 script to wide and reel mp4s through the real pipeline, with no model, key or GPU", async (ctx) => {
  const { run } = await produced();
  const { result, cueFrame } = run;
  assert.equal(result.status, "completed", JSON.stringify(result.warnings));
  assert.deepEqual(
    result.stages.map((s) => `${s.stage}:${s.status}`),
    ["intake", "narrate", "look", "design", "reel", "broll", "assemble", "render", "verify"].map((s) => `${s}:done`),
  );
  assert.equal(result.ttsBackend, FAKE_OWNER_BACKEND_NAME, "the journey film is narrated by the owner voice");
  assert.deepEqual(result.warnings, [], "the default music and effects are assigned from the synthetic test library, so no warning is expected");

  const expectedFrames = WINDOW * 2 + 1;
  const sizes = { long: [1920, 1080], reel: [1080, 1920] } as const;
  for (const format of ["long", "reel"] as const) {
    const out = result.outputs.find((o) => o.format === format);
    assert.ok(out, `${format} was not rendered`);
    ctx.keep(out.path);
    const facts = probeVideo(out.path);
    assert.deepEqual([facts.width, facts.height], sizes[format], `${format} frame size`);
    assert.equal(facts.fps, 30);
    assert.equal(facts.frames, expectedFrames, `${format} must hold exactly the requested window`);
    assert.ok(facts.hasAudio, `${format} must carry the narration`);

    // The cue frame is the middle of the window, and the packet glides across the window after it.
    const before = decodeFrame(out.path, { frame: 0, scaleWidth: 480 });
    const after = decodeFrame(out.path, { frame: WINDOW * 2, scaleWidth: 480 });
    const stats = frameStats(after);
    assert.ok(stats.stddev > 8, `${format} frame looks flat (stddev ${stats.stddev.toFixed(1)}); a blank stage must never ship`);
    const moved = frameDiff(after, before);
    assert.ok(moved.changedShare > 0.002, `${format}: the end of the window is the same picture as the start (${(moved.changedShare * 100).toFixed(3)}% changed); nothing moved`);
    extractFramePng(out.path, WINDOW, path.join(ctx.workDir, `${format}-cue-${cueFrame}.png`), 960);
    ctx.keep(path.join(ctx.workDir, `${format}-cue-${cueFrame}.png`));
  }
});

journey("J12 a render leaves no temp folders behind and stays small on disk", async () => {
  const { run, tempBefore, tempAfter } = await produced();
  const leaked = tempAfter.filter((e) => !tempBefore.includes(e));
  assert.deepEqual(leaked, [], "the pipeline left render temp folders in the temp dir");
  for (const out of run.result.outputs) {
    assert.ok(fs.existsSync(out.path));
    assert.ok(sizeOf(out.path) < 3 * 1024 * 1024, `${out.format} 1 s clip is ${sizeOf(out.path)} bytes; a short render must stay small`);
  }
});

const nativeProblem = nativeJourneyProblem();

/** The bar a native video frame must clear against the same frame drawn cold and lossless: the one `native/aideos-render/tests/video.rs` uses for an exported frame against its reference still. */
const EXPORT_PSNR_DB = 38;

journey("J3 native: the native export is a pure function of the frame number: one and three raster threads give the same frames, and each is the frame drawn cold", async (ctx) => {
  if (nativeProblem && !nativeJourneysRequired()) return;
  assert.equal(nativeProblem, null, "the native binary must be built for this journey (CI builds it first)");
  const { run } = await produced();
  const around: [number, number] = [run.cueFrame, run.cueFrame + 6];
  for (const format of ["long", "reel"] as const) {
    const film = format === "reel" ? reelForRender(SLUG) : readFilm(SLUG)!;
    // The real export job at one raster thread and at three: the workers finish frames in whatever order they like and the encoder sees them in order.
    const exported = new Map<number, string>();
    for (const threads of [1, 3]) {
      const out = path.join(ctx.workDir, `${format}-native-${threads}-threads.mp4`);
      const job = createRenderJob({ film, format, outPath: out, profile: "final", frames: around }, createNativeRenderer({ threads }));
      assert.equal((await job.run()).output.format, format);
      exported.set(threads, out);
      ctx.keep(out);
    }
    assert.ok(frameDiff(decodeFrame(exported.get(1)!, { frame: 0 }), decodeFrame(exported.get(1)!, { frame: 6 }), 0).changedShare > 0, `${format}: frames ${around[0]} and ${around[1]} are identical, so the equality below would prove nothing`);
    for (let index = 0; index <= 6; index++) {
      const diff = frameDiff(decodeFrame(exported.get(1)!, { frame: index }), decodeFrame(exported.get(3)!, { frame: index }), 0);
      assert.equal(diff.changedShare, 0, `${format} frame ${around[0] + index}: the one-thread and three-thread exports differ in ${(diff.changedShare * 100).toFixed(4)}% of pixels`);
      assert.equal(diff.meanAbs, 0, `${format} frame ${around[0] + index}: the one-thread and three-thread exports differ`);
    }
    // Cold frames, each in its own process, in a deliberately scrambled order with one frame drawn twice.
    const staged = stageNativePackage(film, format, path.join(ctx.workDir, `${format}-cold-package`));
    const cold = new Map<number, string>();
    let lowestDb = Number.POSITIVE_INFINITY;
    for (const frame of [around[0] + 3, around[1], around[0], around[0] + 3, around[0] + 1]) {
      const png = path.join(ctx.workDir, `${format}-cold-${frame}-${cold.has(frame) ? "again" : "first"}.png`);
      renderNativeFrame(staged, format, frame, png);
      if (!cold.has(frame)) cold.set(frame, png);
      else assert.ok(fs.readFileSync(png).equals(fs.readFileSync(cold.get(frame)!)), `${format} frame ${frame}: drawn cold twice, the two PNG files differ`);
      const db = psnrDb(exported.get(3)!, frame - around[0], png);
      lowestDb = Math.min(lowestDb, db);
      assert.ok(db > EXPORT_PSNR_DB, `${format} frame ${frame}: the export is ${db.toFixed(2)} dB from the frame drawn cold (bar ${EXPORT_PSNR_DB} dB)`);
    }
    console.log(`native ${format} export against the cold frame, lowest PSNR ${lowestDb.toFixed(2)} dB (bar ${EXPORT_PSNR_DB} dB)`);
  }
});
