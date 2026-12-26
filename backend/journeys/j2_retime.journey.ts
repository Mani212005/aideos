/**
 * File Description: Journey J2: the narration changes after the film was designed and rendered. The same request with the new script re-narrates, rebuilds the design so the cue-bound clip moves to where "arrives" is now spoken, and renders a new reel instead of reusing the stale one.
 * Inputs and outputs: the scene film through runProduction twice (original and retimed screenplay, owner-voice narration via fake voice service, cue-window reel renders) -> assertions on stages run, clip start frames against the timed words, and the rendered files.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { journey, probeVideo } from "./harness";
import { SCENE_BEATS, sceneScript, journeyRequest, produceSceneFilm } from "./sceneFilm";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { readFilm } from "../pipeline/filmStore";
import { getVideosDir } from "../videoPackageLoader";
import type { ProductionProgress } from "../pipeline/types";
import type { Scene } from "../../src/dl/scene/types";

const SLUG = "journey-retime";
const WINDOW = 5;

// Hashes a rendered file so a reused render cannot pass for a new one.
const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
// Reads the frame the narration speaks "arrives" on, from the package's own timed words.
function arrivesFrame(): number {
  const words = JSON.parse(fs.readFileSync(path.join(getVideosDir(), SLUG, "voiceover_words.json"), "utf8")).words as Array<{ word: string; start: number }>;
  const hit = words.find((w) => w.word.toLowerCase().replace(/[^a-z]/g, "") === "arrives");
  assert.ok(hit, "the narration must still say arrives");
  return Math.round(hit.start * 30);
}

journey("J2 a narration change after design moves the cue-bound motion to the new word and renders anew, reusing nothing stale", async (ctx) => {
  const request = { formats: ["reel" as const] };
  const { result: before, cueFrame: oldCue } = await produceSceneFilm(SLUG, { windowFrames: WINDOW, request });
  assert.equal(before.status, "completed", JSON.stringify(before.warnings));
  assert.equal(oldCue, arrivesFrame(), "the first film already lands on its word");
  const oldReel = before.outputs.find((o) => o.format === "reel")!;
  const oldHash = sha(oldReel.path);

  // The writer adds words before the cue word: "arrives" is now spoken later.
  const beats = [SCENE_BEATS[0], SCENE_BEATS[1].replace("It arrives", "It crosses two switches, slows down and arrives"), SCENE_BEATS[2]];
  const script = sceneScript(beats);
  const events: ProductionProgress[] = [];
  const designed = await runProduction({ ...journeyRequest(SLUG, request), script, stopAfter: "assemble" }, (e) => events.push(e));
  assert.equal(designed.status, "stopped", JSON.stringify(designed.warnings));
  for (const stage of ["narrate", "design", "assemble"]) assert.ok(events.some((e) => e.stage === stage && e.status === "running"), `${stage} must run again for new narration`);
  const scene = readFilm(SLUG)!.scene as Scene;
  const newCue = scene.props.flatMap((p) => p.animation?.clips ?? []).find((c) => c.clipId === "packet-arrive")!.startFrame;
  assert.equal(newCue, arrivesFrame(), "the clip start follows the newly spoken word");
  assert.ok(newCue > oldCue + 15, `cue must move later with the inserted words (was ${oldCue}, now ${newCue})`);

  const renderEvents: ProductionProgress[] = [];
  const after = await runProduction({ ...journeyRequest(SLUG, request), script, renderFrames: [newCue - WINDOW, newCue + WINDOW] }, (e) => renderEvents.push(e));
  assert.equal(after.status, "completed", JSON.stringify(after.warnings));
  assert.ok(renderEvents.some((e) => e.stage === "render" && e.status === "running"), "the reel is rendered again, not reused");
  for (const stage of ["intake", "narrate", "look", "design", "assemble"]) assert.ok(renderEvents.some((e) => e.stage === stage && e.status === "skipped"), `${stage} is reused on the second pass of the same new script`);
  const newReel = after.outputs.find((o) => o.format === "reel")!;
  ctx.keep(newReel.path);
  assert.notEqual(sha(newReel.path), oldHash, "the stale render must not survive the narration change");
  assert.equal(probeVideo(newReel.path).frames, WINDOW * 2 + 1);
});
