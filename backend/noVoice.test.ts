/**
 * File Description: "No voice" chosen in the Studio marks the film as voiceless, so its team never waits for a voice; a film already stuck waiting is read from the owner's saved answer; and giving a film a voice later takes the mark away.
 * Inputs and outputs: films started through the Studio's own address and a film stored without the mark -> the script stop, the export check's gaps and the stored film.
 * Used by: npm test (node --test glob over backend/**).
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { deliveryGaps } from "./deliveryGate";
import { readStoredFilm, writeFilm } from "./pipeline/filmStore";
import { handleProjectsRoute } from "./server/routes/projects";
import { markVoiceless, scriptStop } from "./team/scriptStop";
import { helloScene } from "./testSupport/fixtureFilms";
import { saveVision } from "./vision/store";

const ANSWERS = { channel: "none", voice: "no-voice", feeling: "You decide", audience: "You decide", style: "You decide", music: "You decide", shape: "tall", extra: "You decide" };

test("a film started with No voice waits for none", async (t) => {
  const server = http.createServer((req, res) => { handleProjectsRoute(req, res, req.url!); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/new`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "quiet-zip", title: "Quiet zip", script: "How does a zip hold together?", autoCompile: true, vision: ANSWERS }),
  });
  assert.equal(response.status, 200);
  const { film } = readStoredFilm("quiet-zip")!;
  assert.deepEqual([film.production?.voice, film.captions], ["off", "off"]);
  assert.equal(scriptStop("quiet-zip").needs, "nothing");
  assert.deepEqual(deliveryGaps(film, "reel").filter((gap) => ["voice", "captions", "timing"].includes(gap.requirement)), []);
});

test("a film already waiting for a voice goes on from the saved answer, and can have a voice later", () => {
  helloScene("stuck-quiet");
  const stored = () => readStoredFilm("stuck-quiet")!;
  assert.equal(scriptStop("stuck-quiet").needs, "voice");
  saveVision("stuck-quiet", ANSWERS, "the owner in the Studio");
  assert.equal(scriptStop("stuck-quiet").needs, "nothing");
  markVoiceless("stuck-quiet");
  assert.equal(stored().film.production?.voice, "off");

  const { film, rev } = stored();
  writeFilm("stuck-quiet", { ...film, voiceover: { src: "videos/stuck-quiet/voiceover.wav", volume: 1, speed: 1, durationSec: 3 } }, { owner: true, baseRev: rev });
  assert.deepEqual([stored().film.production?.voice, stored().film.captions], [undefined, undefined]);
});
