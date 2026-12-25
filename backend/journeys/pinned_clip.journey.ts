/**
 * File Description: Journeys for a clip the owner made and pinned to a scene (decision of 2026-12-25): the film can be exported, a run that generates B-roll makes nothing for that scene, and a clip that is gone is still refused before a frame is drawn. The clip is synthetic, no renderer and no video service runs.
 * Inputs and outputs: a designed film in the test voice and a generated clip -> how far the export gets, and which clip the scene plays.
 * Used by: npm run test:journeys and the CI journeys job.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { journey } from "./harness";
import { journeyRequest, writeIonaDesign } from "./ionaFilm";
import { declareRights } from "../assets/rights";
import { addClip } from "../clips/clips";
import { buildDesign } from "../designSpec/build";
import { FILMS_DIR, readFilm } from "../pipeline/filmStore";
import type { ProductionRequest } from "../pipeline/types";
import { createRenderJob, type Renderer } from "../renderJob";
import { makeClip } from "../testSupport/assetFixtures";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { getVideosDir } from "../videoPackageLoader";

const slugs: string[] = [];
after(() => slugs.forEach((slug) => fs.rmSync(path.join(FILMS_DIR, `${slug}.ts`), { force: true })));

const clipsOf = (slug: string, shot: string) => readFilm(slug)!.shots.find(({ id }) => id === shot)!.blocks.flatMap((block) => (block.c === "AnalogyInset" ? [block.src] : []));

// Makes a designed film and pins a clip of the owner to its second scene.
async function filmWithPinnedClip(slug: string, workDir: string): Promise<{ request: ProductionRequest; shot: string; src: string }> {
  slugs.push(slug);
  // B-roll is wanted, but no scene asks for it yet. An engine that does not exist fails the run as soon as a clip is asked for.
  const request = journeyRequest(slug, { formats: ["long"], stopAfter: "assemble", broll: true, brollEngine: "engine-that-does-not-exist" });
  await runProduction({ ...request, stopAfter: "look" });
  writeIonaDesign(slug);
  assert.equal(buildDesign(slug, "hand-built").state, "passed");
  assert.equal((await runProduction(request)).status, "stopped");
  const pkg = path.join(getVideosDir(), slug), shot = readFilm(slug)!.shots[1].id;
  const { take, pinned, pinError } = await addClip(pkg, slug, { shot, file: makeClip(workDir, "own.mp4", { size: [320, 180], seconds: 12 }), prompt: "a paper glider", tool: "camera", pin: true });
  assert.ok(pinned, pinError ?? "the clip was not pinned");
  declareRights(pkg, take.assetId, { class: "own", reason: "the owner filmed it", via: "cli" });
  return { request, shot, src: clipsOf(slug, shot)[0]! };
}

// Starts the export with the real checks before drawing; a stand-in renderer says that drawing began and stops there.
async function exportUntilDrawing(slug: string, workDir: string): Promise<string> {
  const renderer: Renderer = { checkDiskBudget: async () => {}, render: async () => { throw new Error("drawing began"); } };
  const job = createRenderJob({ film: readFilm(slug)!, format: "long", outPath: path.join(workDir, "out.mp4"), profile: "draft" }, renderer);
  return job.run().then(() => "done", (error: Error) => error.message);
}

journey("Pinned clip: a film whose scene plays the owner's own clip can be exported, and one whose clip is gone cannot", async ({ workDir }) => {
  const slug = "pinned-clip-export";
  const { src } = await filmWithPinnedClip(slug, workDir);
  assert.equal(await exportUntilDrawing(slug, workDir), "drawing began");
  fs.rmSync(path.join(getVideosDir(), src.replace(/^videos\//, "")));
  assert.notEqual(await exportUntilDrawing(slug, workDir), "drawing began");
});

journey("Pinned clip: a run that generates B-roll makes nothing for the scene the owner gave a clip", async ({ workDir }) => {
  const slug = "pinned-clip-broll";
  const { request, shot, src } = await filmWithPinnedClip(slug, workDir);
  const result = await runProduction(request);
  assert.equal(result.status, "stopped", JSON.stringify(result.warnings));
  assert.deepEqual(clipsOf(slug, shot), [src]);
});
