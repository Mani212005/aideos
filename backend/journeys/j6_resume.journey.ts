/**
 * File Description: Journey J6: resume reopens exactly the right stages on a real scene film. Running the same request again reuses every production stage (verify re-probes the outputs) and keeps the rendered reel byte for byte; editing the SVG artwork reuses intake, narration and look, and reruns design, reel, broll, assembly, render and verify into a reel whose pixels show the new art.
 * Inputs and outputs: the scene film through runProduction three times (cue-window reel renders, owner-voice narration via fake voice service) -> assertions on stages reused and run, the rendered files and the decoded frame.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decodeFrame, frameDiff, journey } from "./harness";
import { journeyRequest, PACKET_SVG, produceSceneFilm } from "./sceneFilm";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { getVideosDir } from "../videoPackageLoader";
import type { ProductionProgress, ProductionRequest, ProductionStage } from "../pipeline/types";

const SLUG = "journey-resume";
const WINDOW = 5;

// Hashes a rendered file so a reused render can be told from a new one.
const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
// Runs the request and splits its stages into those that ran and those reused from the previous run.
async function rerun(request: ProductionRequest): Promise<{ ran: ProductionStage[]; reused: ProductionStage[]; outputs: { format: string; path: string }[] }> {
  const events: ProductionProgress[] = [];
  const result = await runProduction(request, (e) => events.push(e));
  assert.equal(result.status, "completed", JSON.stringify(result.warnings));
  const stages = (status: string) => [...new Set(events.filter((e) => e.status === status).map((e) => e.stage))];
  return { ran: stages("running"), reused: stages("skipped"), outputs: result.outputs };
}

journey("J6 resume reuses everything when nothing changed, and an artwork edit reruns exactly design through verify", async (ctx) => {
  const { result, cueFrame } = await produceSceneFilm(SLUG, { windowFrames: WINDOW, request: { formats: ["reel"] } });
  assert.equal(result.status, "completed", JSON.stringify(result.warnings));
  const request = journeyRequest(SLUG, { formats: ["reel"], renderFrames: [cueFrame - WINDOW, cueFrame + WINDOW] });
  const firstReel = result.outputs.find((o) => o.format === "reel")!.path;
  const firstHash = sha(firstReel);
  const firstFrame = decodeFrame(firstReel, { frame: WINDOW, scaleWidth: 480 });

  const same = await rerun(request);
  // Verify always probes the outputs again (cheap, and its warnings belong to every run); everything else is reused.
  assert.deepEqual(same.ran, ["verify"], "an unchanged request must not redo any production stage");
  assert.deepEqual(same.reused, ["intake", "narrate", "look", "design", "reel", "broll", "assemble", "render"]);
  assert.equal(sha(same.outputs[0].path), firstHash, "the reel is the one already rendered");

  // Edit the SVG artwork in place (switch the packet fill from accent to white while keeping valid palette colours).
  const svgPath = path.join(getVideosDir(), SLUG, "visuals/packet.svg");
  fs.writeFileSync(svgPath, PACKET_SVG.replace('fill="#635BFF" stroke="#F5F5F5"', 'fill="#F5F5F5" stroke="#635BFF"'));

  const edited = await rerun(request);
  assert.deepEqual(edited.reused, ["intake", "narrate", "look"], "narration and the look plan still hold");
  assert.deepEqual(edited.ran, ["design", "reel", "broll", "assemble", "render", "verify"], "design and every later stage reopen");
  const reel = edited.outputs[0].path;
  ctx.keep(reel);
  assert.notEqual(sha(reel), firstHash, "a stale render must not survive the artwork edit");
  const recoloured = decodeFrame(reel, { frame: WINDOW, scaleWidth: 480 });
  assert.ok(frameDiff(recoloured, firstFrame).changedShare > 0.002, "the edited artwork colour is visible at the cue frame");
});
