/**
 * File Description: Journey J9 through the real pipeline: a film made with the explicit template path (no character, no 3D stage, no look plan) still produces a valid, drawn mp4, so the character work cannot break the films that existed before it. Pixel-level regression for the films that existed before it lives in the native goldens (hello-scene and still-talking in native/aideos-render/fixtures/golden, the parity journeys' frames in backend/journeys/goldens).
 * Inputs and outputs: a three-beat screenplay with owner-voice narration (fake voice service) and design "templates" -> a rendered long mp4 whose size, frame count, audio and picture are checked.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import { LOAD_BALANCER_SCREENPLAY_THREE_BEATS } from "../testSupport/loadBalancerScreenplay";
import { journey, decodeFrame, frameStats, probeVideo } from "./harness";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { createThemedProject, journeyRequest } from "./sceneFilm";

journey("J9 an existing template film still renders through the real pipeline", async () => {
  // A delivered video needs its own textured ground (owner decision 2026-11-28): the project is created on the blueprint theme, as the studio dialog would.
  createThemedProject("j9-template", "Load balancing");
  const result = await runProduction({
    ...journeyRequest("j9-template", { script: LOAD_BALANCER_SCREENPLAY_THREE_BEATS, title: "Load balancing", formats: ["long"], renderFrames: [30, 59], design: "templates" }),
  });
  assert.equal(result.status, "completed", JSON.stringify(result.warnings));
  assert.equal(result.designJudge, "skipped");
  // Captain-approved edit (Option 1, 2026-11-01): music and effects are compulsory and the test environment caches a synthetic audio library, so no cache-miss warning remains.
  assert.deepEqual(result.warnings, []);
  const out = result.outputs[0];
  const facts = probeVideo(out.path);
  assert.deepEqual([facts.width, facts.height, facts.frames], [1920, 1080, 30]);
  assert.ok(facts.hasAudio);
  const stats = frameStats(decodeFrame(out.path, { frame: 15, scaleWidth: 480 }));
  assert.ok(stats.stddev > 5, `template frame looks flat (stddev ${stats.stddev.toFixed(1)})`);
});
