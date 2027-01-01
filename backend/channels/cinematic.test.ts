/**
 * File Description: Create films through Studio and verify that the saved look binds every job.
 * Inputs and outputs: Throwaway brands and films to prompts, design and delivery decisions.
 * Used by: the backend unit suite.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import test from "node:test";
import { buildDirectingPrompt } from "../agentBridge/contextBuilder";
import { groundGaps } from "../deliveryGround";
import { checkFilmDesign } from "../designCheck/designCheck";
import { writeDesignBrief } from "../designSpec/brief";
import { filmContextText } from "../filmContext";
import { writeLookBrief } from "../lookPlan/brief";
import { readFilm } from "../pipeline/filmStore";
import { handleProjectsRoute } from "../server/routes/projects";
import { storyboardBriefText } from "../storyboard/storyboardStore";
import { chatPrompt } from "../studioChat/prompt";
import { jobPrompt } from "../team/jobPrompt";
import { JOBS } from "../team/types";
import { createBrand, editBrand } from "./brands";

test("new Short, long and both retain Cinematic 3D across a Brand book edit", async t => {
  const server = createServer((req, res) => {
    if (!handleProjectsRoute(req, res, req.url ?? "")) res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const first = createBrand({ displayName: "Beacon Studio" });
  const selected = editBrand({ slug: first.slug, revision: first.revision, brand: { look: "cinematic-3d" } });
  const plain = createBrand({ displayName: "Estuary" });
  async function start(title: string, channel: string, shape: string) {
    const vision = { channel, shape, voice: "no-voice", feeling: "calm", audience: "all", music: "none", style: "free", extra: "none" };
    const result = await fetch(origin + "/api/projects/new", {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ title, vision }),
    });
    assert.equal(result.status, 200, await result.text());
    return readFilm(title)!;
  }
  for (const [shape, format] of [["tall", "reel"], ["wide", "long"], ["wide and tall", undefined]] as const) {
    const film = await start("beacon-" + (format ?? "both"), first.slug, shape);
    assert.equal(film.production?.brand?.look, "cinematic-3d");
    assert.equal(film.production?.chapterRail, "off");
    assert.deepEqual(film.production?.formats, format ? [format] : undefined);
  }
  editBrand({ slug: first.slug, revision: selected.revision, clearLook: true });
  const film = readFilm("beacon-both")!;
  const id = film.id;
  const message = { id: "draw", at: "", text: "Draw the lamp", pictures: [], state: "working" as const };
  const prompts = [
    ...JOBS.map(job => jobPrompt(id, { id: job, job, seat: { agent: "claude" }, what: "Make the film", state: "working", startedAt: "" })),
    ...[writeLookBrief, writeDesignBrief].map(write => fs.readFileSync(write(id), "utf8")),
    storyboardBriefText(id, "reel"), storyboardBriefText(id, "long"),
    buildDirectingPrompt({ filmId: id, eventType: "design_film" }),
    buildDirectingPrompt({ filmId: id, eventType: "reel_cut" }),
    chatPrompt(film, message, [], false), chatPrompt(film, message, [], true),
  ];
  for (const prompt of prompts) {
    assert.match(prompt, /Required channel look: Cinematic 3D/);
    assert.match(prompt, /aideos_trace_picture/);
    assert.doesNotMatch(prompt, /You cannot paint pictures|Everything is open/);
  }
  const blocked = (message: string) => message.includes("requires Cinematic 3D");
  assert.ok(groundGaps(film, "long").some(g => blocked(g.message)));
  assert.ok(checkFilmDesign(film).findings.some(g => blocked(g.message)));
  const footage = { ...film, videoClips: readFilm("imported-footage")!.videoClips };
  assert.ok(footage.videoClips?.length);
  assert.deepEqual(groundGaps(footage, "long"), []);
  assert.ok(!checkFilmDesign(footage).findings.some(g => blocked(g.message)));
  for (const channel of [first.slug, plain.slug]) {
    const other = await start("plain-" + channel, channel, "wide");
    assert.equal(other.production?.brand?.look, undefined);
    assert.equal(other.production?.chapterRail, undefined);
    assert.doesNotMatch(filmContextText(other.id), /Cinematic 3D|aideos_trace_picture/);
  }
});
