/**
 * File Description: Journey J12 (disk guard, measured): on a real short render of the Iona film it renders a window through the native renderer (the export engine, which writes no frame images, only its staged package and the encoded file) while polling the render directory for its peak, and asserts the guard's estimate is at least the real peak (the guard is safe). The same numbers refuse a render when the disk really is too small, naming the reserve.
 * Inputs and outputs: the committed iona-receive look and design and the release binary -> the estimate, the real peak bytes, and assertions comparing them.
 * Used by: npm run test:journeys (the CI journeys job, which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, sizeOf } from "./harness";
import { produceIona } from "./ionaFilm";
import { nativeJourneyProblem, nativeJourneysRequired } from "./nativeFrames";
import { readFilm } from "../pipeline/filmStore";
import { createNativeRenderer, estimateOutputBytes } from "../nativeRenderer";
import { RENDER_RESERVE_BYTES } from "../renderProcess";
import type { RenderRequest } from "../renderJob";

const SLUG = "journey-render-disk";
const WINDOW = 15;
const MIB = 1024 ** 2;

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("J12 the native disk estimate covers a real render's peak bytes and refuses a render on a disk too small", async (ctx) => {
  if (skip) return;
  // Stop before the render stage: the guard runs on the assembled film, and the render below is driven by hand so its directory can be watched.
  const { contactFrame } = await produceIona(SLUG, { windowFrames: WINDOW, request: { formats: ["long"], stopAfter: "assemble" } });
  const film = readFilm(SLUG)!;
  const range: [number, number] = [contactFrame - WINDOW, contactFrame + WINDOW];
  const frames = range[1] - range[0] + 1;
  const renderDir = path.join(ctx.workDir, "render");
  fs.mkdirSync(renderDir, { recursive: true });
  const request: RenderRequest = { film, format: "long", outPath: path.join(renderDir, "long.mp4"), profile: "final", frames: range };
  const never = new AbortController().signal;
  const context = { signal: never, forceSignal: never, onOutput: () => {} };
  const estimate = estimateOutputBytes(frames, film.fps);

  // Render the window and watch everything the render writes: the staged package and the encoded file.
  let peak = 0;
  let warnedAboutSample = false;
  const poll = setInterval(() => {
    try {
      peak = Math.max(peak, sizeOf(renderDir));
    } catch (error) {
      if (!warnedAboutSample) console.warn("Could not sample render directory size", error);
      warnedAboutSample = true;
    }
  }, 100);
  const renderer = createNativeRenderer({}, { statfs: () => ({ bavail: 100 * 1024, bsize: MIB }) });
  try {
    await renderer.prepare!(request, context);
    await renderer.checkDiskBudget(request, context);
    await renderer.render(request, context);
    peak = Math.max(peak, sizeOf(renderDir));
  } finally {
    clearInterval(poll);
    await renderer.cleanup?.();
  }

  console.log(`# J12 ${frames} frames: real peak ${(peak / MIB).toFixed(1)} MiB, estimate ${(estimate / MIB).toFixed(1)} MiB`);
  assert.ok(peak > 0, "the poll never saw the render's files");
  assert.ok(estimate >= peak, `estimate ${(estimate / MIB).toFixed(1)} MiB must be at least the real peak ${(peak / MIB).toFixed(1)} MiB`);

  // The same numbers refuse a render when the disk really is too small, naming the reserve.
  const tight = createNativeRenderer({}, { statfs: () => ({ bavail: Math.floor((RENDER_RESERVE_BYTES + estimate - 1) / MIB), bsize: MIB }) });
  try {
    await tight.prepare!(request, context);
    await assert.rejects(tight.checkDiskBudget(request, context), (err: unknown) => err instanceof Error && /RENDER_DISK_LOW/.test(err.message) && /3 GiB reserve/.test(err.message));
  } finally {
    await tight.cleanup?.();
  }
});
