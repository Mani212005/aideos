/**
 * File Description: Listening to a made voice changes nothing of a film, also one the owner recorded, and using it still asks before the recording is replaced.
 * Inputs and outputs: a made-up film with the owner's own recording and the fake voice service -> the voiceover route's answers and the files of the film.
 * Used by: the backend unit suite.
 */
import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { readPackageFilm } from "./pipeline/filmStore";
import { handleVoiceoverRoute } from "./server/routes/voiceover";
import { writeFixtureFilm } from "./testSupport/writeFixtureFilm";
import { getVideosDir } from "./videoPackageLoader";

test("a made voice is listened to first, and an existing recording is replaced only after the question", async (t) => {
  const film = "made-voice";
  writeFixtureFilm(film, { ...readPackageFilm("hello-scene")!, id: film });
  const dir = path.join(getVideosDir(), film);
  // What marks a film as spoken by its owner's own recording.
  fs.mkdirSync(path.join(dir, "voice-booth"), { recursive: true });
  const narration = JSON.stringify({ ttsBackend: "own-recording", segments: [] });
  fs.writeFileSync(path.join(dir, "narration.json"), narration);
  fs.writeFileSync(path.join(dir, "voiceover.wav"), "the owner's recording");
  const before = fs.readFileSync(path.join(dir, "film.json"), "utf8");

  const server = http.createServer((req, res) => void handleVoiceoverRoute(req, res, req.url ?? ""));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close());
  const speak = async (extra: object) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/generate-voiceover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: film, script: "The sky is blue.", voice: "vcd-my-voice", ...extra }),
    });
    return { status: res.status, body: (await res.json()) as { audioBase64?: string; code?: string } };
  };

  const heard = await speak({ preview: true });
  assert.equal(heard.status, 200);
  assert.equal(Buffer.from(heard.body.audioBase64!, "base64").subarray(0, 4).toString(), "RIFF");
  assert.equal(fs.readFileSync(path.join(dir, "voiceover.wav"), "utf8"), "the owner's recording");
  assert.equal(fs.readFileSync(path.join(dir, "narration.json"), "utf8"), narration);
  assert.equal(fs.readFileSync(path.join(dir, "film.json"), "utf8"), before);

  const used = await speak({ accepted: true });
  assert.deepEqual([used.status, used.body.code], [409, "own_recording"]);
  assert.equal(fs.readFileSync(path.join(dir, "voiceover.wav"), "utf8"), "the owner's recording");
});
