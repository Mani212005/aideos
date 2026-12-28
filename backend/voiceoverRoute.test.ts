/**
 * File Description: One test for every answer the Studio's voiceover route (/api/generate-voiceover) gives, through the real dev server on the deterministic fake voice service: the refusals of the request (bad project id, no words, a title leak, no narration), the owner's own recording (409), a voiceover that makes the film (200, with the film timed to it), a voice the film cannot follow (422), a voice that cannot be made (503 with every reason) and the owner's cloned voice being out of reach (503 with its code).
 * Inputs and outputs: HTTP requests with scripts and voices -> status codes, error codes and the files the route leaves in the package.
 * Used by: npm test (found by glob).
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { FILMS_DIR } from "./pipeline/generatedFiles";
import { MIN_SCENE_DURATION_SEC } from "../src/dl/schema";
import { voiceOfChoiceChildEnv } from "./testSupport/fakeVcd";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";
import { startEditor } from "./testSupport/studioDriver";
import { OWN_RECORDING } from "./voiceOfChoice";
import { AideosConfigError } from "./aideosConfig";
import { NarrationFlowError } from "./narrationFlow";
import { NarrationCleanupError } from "./narrationCleanup";
import { PronunciationCheckError } from "./narrationPronunciation";
import { VoiceNotUsedError } from "./filmRetime";
import { answerForFailure } from "./server/routes/voiceover";
import { VcdUnavailableError } from "./vcdClient";
import { VoiceSynthesisError } from "./voiceSynthesis";

const videosDir = path.resolve(".tmp", `voiceover-route-${process.pid}`);
const slugs = new Set<string>();
let server: Awaited<ReturnType<typeof startEditor>>;
let previousOptions: string | undefined;

before(async () => {
  fs.mkdirSync(videosDir, { recursive: true });
  previousOptions = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = voiceOfChoiceChildEnv().NODE_OPTIONS;
  server = await startEditor(videosDir);
});

after(() => {
  if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
  else process.env.NODE_OPTIONS = previousOptions;
  server?.stop();
  for (const slug of slugs) fs.rmSync(path.join(FILMS_DIR, `${slug}.ts`), { force: true });
  fs.rmSync(videosDir, { recursive: true, force: true });
});

// Asks the route for a voiceover and returns the status, the JSON answer and the package folder.
async function ask(baseUrl: string, body: Record<string, unknown>) {
  const response = await fetch(new URL("/api/generate-voiceover", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(baseUrl).origin },
    body: JSON.stringify(body),
  });
  const json = (await response.json()) as Record<string, any>;
  const projectId = typeof body.projectId === "string" ? body.projectId : "";
  return { status: response.status, json, dir: path.join(videosDir, projectId) };
}

// Puts a film of four scenes into the package, as the Studio has it before a voice is made.
function seedFilm(slug: string): void {
  slugs.add(slug);
  const dir = path.join(videosDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify({ ...loadFixtureFilm("fixture-canvas-a"), id: slug }, null, 2));
}

const LONG = "A line of the story that goes on for a good while so that it is clearly longer than a blink.";

test("400: a project id that is not a film name is refused", async () => {
  const answer = await ask(server.url, { projectId: "Not A Film!", voice: "vcd-my-voice", spokenTextOverride: LONG });
  assert.equal(answer.status, 400);
  assert.match(answer.json.error, /Invalid project ID/);
});

test("400: no script and no spoken words are refused", async () => {
  const answer = await ask(server.url, { projectId: "vo-empty", voice: "vcd-my-voice", script: "  " });
  assert.equal(answer.status, 400);
  assert.match(answer.json.error, /Script text or spoken words are required/);
});

test("400: a script whose narration would read a heading aloud is refused with the notices", async () => {
  const answer = await ask(server.url, { projectId: "vo-title", voice: "vcd-my-voice", script: "## Closing\n[NARRATION]\nClosing." });
  assert.equal(answer.status, 400);
  assert.match(answer.json.error, /would read the heading aloud/);
  assert.deepEqual(answer.json.intakeNotices, []);
});

test("400: a script with no narration in it is refused", async () => {
  const answer = await ask(server.url, { projectId: "vo-silent", voice: "vcd-my-voice", script: "## One\n[VISUAL]\nA picture of a house." });
  assert.equal(answer.status, 400);
  assert.ok(typeof answer.json.error === "string" && answer.json.error.length > 0);
});

test("409: a film spoken by the owner's own recording is not replaced unless the owner says so", async () => {
  const slug = "vo-own";
  const dir = path.join(videosDir, slug);
  fs.mkdirSync(path.join(dir, "voice-booth"), { recursive: true });
  fs.writeFileSync(path.join(dir, "narration.json"), JSON.stringify({ ttsBackend: OWN_RECORDING }));
  const answer = await ask(server.url, { projectId: slug, voice: "vcd-my-voice", spokenTextOverride: LONG });
  assert.equal(answer.status, 409);
  assert.equal(answer.json.code, "own_recording");
  assert.match(answer.json.error, /spoken by your own recording/);
  assert.equal(fs.existsSync(path.join(dir, "voiceover.wav")), false, "nothing was written");
});

test("200: a voiceover is made, the film is timed to it and the files are written", async () => {
  const slug = "vo-ok";
  seedFilm(slug);
  const lines = [LONG, `${LONG} Another.`, `${LONG} A third.`, `${LONG} The fourth line ends the story.`];
  const answer = await ask(server.url, { projectId: slug, voice: "vcd-my-voice", spokenTextOverride: lines.join("\n\n") });
  assert.equal(answer.status, 200);
  assert.equal(answer.json.ok, true);
  assert.equal(answer.json.filename, "voiceover.wav");
  assert.deepEqual(answer.json.lines, { total: 4, recorded: 4, reused: 0 });
  assert.equal(answer.json.film?.shots?.length, 4);
  assert.ok(typeof answer.json.rev === "string");
  assert.equal(answer.json.film.voiceover.durationSec, answer.json.actualDurationSec);
  assert.ok(answer.json.shots.reduce((sum: number, shot: { dur: number }) => sum + shot.dur, 0) > 0);
  for (const file of ["voiceover.wav", "voiceover_words.json", "captions.vtt", "narration.json"]) assert.ok(fs.existsSync(path.join(answer.dir, file)), `${file} is written`);
});

test("200: a last line shorter than the shortest scene is accepted: it gets just enough silence after it, and the film keeps one scene for every line", async () => {
  const slug = "vo-short-last";
  seedFilm(slug);
  const lines = [LONG, `${LONG} Another.`, `${LONG} A third.`, "Hi."];
  const answer = await ask(server.url, { projectId: slug, voice: "vcd-my-voice", spokenTextOverride: lines.join("\n\n") });
  assert.equal(answer.status, 200, JSON.stringify(answer.json).slice(0, 200));
  const durations = (answer.json.film.shots as Array<{ dur: number }>).map((shot) => shot.dur);
  assert.equal(durations.length, 4, "one scene for every line");
  assert.ok(durations[3] >= MIN_SCENE_DURATION_SEC, `the last scene lasts ${durations[3]} s, not less than ${MIN_SCENE_DURATION_SEC}`);
  assert.ok(durations[3] < MIN_SCENE_DURATION_SEC + 0.01, "only just enough silence was added");
  // Picture and voice start together on every line: the scene of a line starts where the line is spoken.
  const narration = JSON.parse(fs.readFileSync(path.join(answer.dir, "narration.json"), "utf8")) as { segments: Array<{ text: string; startOffset: number }> };
  let clock = 0;
  narration.segments.forEach((segment, i) => {
    assert.ok(Math.abs(clock - segment.startOffset) < 0.002, `scene ${i + 1} starts at ${clock} s, its line at ${segment.startOffset} s`);
    clock += durations[i];
  });
  assert.equal(narration.segments[3].text, "Hi.");
});

test("422: a voice that makes the whole film shorter than the shortest film is still refused, and nothing is changed", async () => {
  const slug = "vo-too-brief";
  seedFilm(slug);
  const filmBefore = fs.readFileSync(path.join(videosDir, slug, "film.json"), "utf8");
  const answer = await ask(server.url, { projectId: slug, voice: "vcd-my-voice", spokenTextOverride: ["Hi.", "Yes.", "No.", "Ok."].join("\n\n") });
  assert.equal(answer.status, 422);
  assert.equal(answer.json.code, "voice_not_used");
  assert.match(answer.json.error, /a film has to last at least/);
  assert.equal(fs.readFileSync(path.join(videosDir, slug, "film.json"), "utf8"), filmBefore, "the film is as it was");
  assert.equal(fs.existsSync(path.join(answer.dir, "voiceover.wav")), false, "the old voice stays: nothing was published");
});

test("503: a voice that no provider can make says every reason", async () => {
  const answer = await ask(server.url, { projectId: "vo-nobody", voice: "deepgram-aura-test", spokenTextOverride: LONG });
  assert.equal(answer.status, 503);
  assert.equal(answer.json.error, "Failed to synthesize voiceover audio.");
  assert.deepEqual(answer.json.attempts.map((a: { provider: string }) => a.provider), ["deepgram", "say"]);
});

test("503: the owner's cloned voice being out of reach is said with its code and never swapped for another voice", async () => {
  const previousUrl = process.env.AIDEOS_VCD_URL;
  const fakeOptions = process.env.NODE_OPTIONS;
  // This server starts without the fake voice service, and the voice service address points at a port where nothing listens.
  if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
  else process.env.NODE_OPTIONS = previousOptions;
  process.env.AIDEOS_VCD_URL = "http://127.0.0.1:1";
  let unreachable: Awaited<ReturnType<typeof startEditor>> | undefined;
  // One dev server runs per project: the first is stopped (this is the last test) and the second starts with the voice service out of reach.
  server.stop();
  try {
    unreachable = await startEditor(videosDir);
    const answer = await ask(unreachable.url, { projectId: "vo-vcd", voice: "vcd-my-voice", spokenTextOverride: LONG });
    assert.equal(answer.status, 503);
    assert.ok(typeof answer.json.code === "string" && answer.json.code.length > 0, "the answer carries the voice service's code");
    assert.equal(answer.json.attempts[0].provider, "vcd");
    assert.equal(fs.existsSync(path.join(answer.dir, "voiceover.wav")), false);
  } finally {
    if (previousUrl === undefined) delete process.env.AIDEOS_VCD_URL;
    else process.env.AIDEOS_VCD_URL = previousUrl;
    process.env.NODE_OPTIONS = fakeOptions;
    unreachable?.stop();
  }
});

test("each kind of failure has its own answer: a delivery check that fails says so in words (503), the film that cannot follow the voice says 422, the voice service says its code and no provider says every reason", () => {
  const quiet = console.warn;
  console.warn = () => {};
  try {
    const flow = answerForFailure(new NarrationFlowError({ passed: false, maxGapSec: 0.3, sentencesChecked: 1, gaps: [], summary: "a 0.9 s silence inside a sentence" }));
    assert.deepEqual(flow, { status: 503, body: { error: "a 0.9 s silence inside a sentence", code: "NarrationFlowError" } });

    const pronunciation = answerForFailure(new PronunciationCheckError({ failures: ["Anthropic heard as Anthropoc"] } as never));
    assert.equal(pronunciation.status, 503);
    assert.deepEqual(pronunciation.body, { error: "Narration check failed: Anthropic heard as Anthropoc", code: "PronunciationCheckError" });

    const cleanup = answerForFailure(new NarrationCleanupError("command_failed", "cleanup exited 1 with a path in it"));
    assert.deepEqual(cleanup, { status: 503, body: { error: "The step that cleans the voice stopped with an error.", code: "NarrationCleanupError" } });

    const notUsed = answerForFailure(new VoiceNotUsedError("The film cannot follow this voice."));
    assert.deepEqual(notUsed, { status: 422, body: { error: "The film cannot follow this voice.", code: "voice_not_used" } });

    const vcd = answerForFailure(new VcdUnavailableError("unreachable", "run `vcd serve`"));
    assert.equal(vcd.status, 503);
    assert.equal((vcd.body as { code: string }).code, "unreachable");
    assert.deepEqual((vcd.body as { attempts: unknown }).attempts, [{ provider: "vcd", reason: (vcd.body as { error: string }).error }]);

    const config = answerForFailure(new AideosConfigError("aideos.config.json: voiceClone must be an object"));
    assert.deepEqual(config, { status: 503, body: { error: "aideos.config.json: voiceClone must be an object", attempts: [{ provider: "vcd", reason: "aideos.config.json: voiceClone must be an object" }] } });

    const onlyVcd = answerForFailure(new VoiceSynthesisError([{ provider: "vcd", reason: "the voice service said no" }]));
    assert.equal((onlyVcd.body as { error: string }).error, "the voice service said no");
    const many = answerForFailure(new VoiceSynthesisError([{ provider: "deepgram", reason: "skipped" }, { provider: "say", reason: "skipped" }]));
    assert.equal((many.body as { error: string }).error, "Failed to synthesize voiceover audio.");
    assert.equal((many.body as { attempts: unknown[] }).attempts.length, 2);

    const unknown = answerForFailure(new Error("something nobody planned for"));
    assert.deepEqual(unknown, { status: 503, body: { error: "Failed to synthesize voiceover audio.", detail: undefined, attempts: undefined } });
  } finally {
    console.warn = quiet;
  }
});
