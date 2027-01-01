/**
 * File Description: Tests for starting and continuing the team directly from an owner-accepted script and voice recording without running the script writer or asking for script approval again, while preserving already-designed films and handling no-maker, Short-only, and missing-line states.
 * Inputs and outputs: real /api/voice-booth/attach HTTP calls paired with TeamRunner and stand-in makers -> assertions on team work list, refused script jobs, preserved script.md and design, and response flags.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { handleVoiceBoothRoute } from "../preview/voiceBoothRoutes";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { sha256File } from "../sha256";
import { designedFilm, voiceWav } from "../testSupport/designedFilm";
import { teamDesk } from "../testSupport/teamDesk";
import { jobPrompt } from "./jobPrompt";
import { scriptStop } from "./scriptStop";
import type { TeamRunner } from "./teamRunner";
import type { VoiceBoothAttachResult } from "../audio/voiceBooth/boothTypes";

const scriptOf = (...lines: string[]) =>
  lines.map((line, i) => `## Scene ${i + 1}\n\n[NARRATION]\n${line}\n`).join("\n").trim() + "\n";

// Writes a finished silent recording take with known word timings into voice-booth/takes/<takeId>/.
// When a take was recorded, as its name says it, so "newest" never depends on how fast the test writes.
function takenAt(takeId: string): string {
  return takeId.replace(/^\w+-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z.*$/, "$1-$2-$3T$4:$5:$6.000Z");
}

function seedSilentTake(folder: string, takeId: string, lines: string[]) {
  let clock = 0.3;
  const words = lines.flatMap((line) => {
    const out = line.split(" ").map((word, i) => ({ word, start: clock + i * 0.5, end: clock + i * 0.5 + 0.45 }));
    clock = out[out.length - 1].end + 0.6;
    return out;
  });
  const dir = path.join(folder, "voice-booth", "takes", takeId);
  const master = path.join(dir, "master.wav");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(master, voiceWav(clock));
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording", createdAt: takenAt(takeId), metrics: { masterDurationSec: clock } }));
  fs.writeFileSync(path.join(dir, "words.json"), JSON.stringify({ masterSha256: sha256File(master), words }));
}

// Calls POST /api/voice-booth/attach with a given TeamRunner instance.
function callAttach(
  body: Record<string, unknown>,
  team: TeamRunner,
): Promise<{ status: number; body: VoiceBoothAttachResult & { error?: string } }> {
  const req = Readable.from([Buffer.from(JSON.stringify(body), "utf8")]) as unknown as IncomingMessage;
  req.method = "POST";
  req.url = "/api/voice-booth/attach";
  req.headers = {};
  return new Promise((resolve) => {
    const res = {} as ServerResponse;
    handleVoiceBoothRoute(req, res, "/api/voice-booth/attach", {
      sendJson: (_res, status, replyBody) => resolve({ status, body: replyBody as VoiceBoothAttachResult & { error?: string } }),
      serveFile: () => resolve({ status: 500, body: { error: "unexpected file serve" } as VoiceBoothAttachResult & { error?: string } }),
      team,
    });
  });
}

// Strips design/scene/voiceover from a fixture film so it represents a fresh undesigned Studio film.
function makeUndesignedFilm(filmId: string, folder: string, lines: string[], formats?: Array<"long" | "reel">) {
  const stored = readStoredFilm(filmId)!;
  const { scene: _s, design: _d, voiceover: _v, ...plain } = stored.film;
  writeFilm(
    filmId,
    {
      ...plain,
      production: { ...plain.production, narrator: "owner", ...(formats ? { formats } : {}) },
      shots: lines.map((text, i) => ({
        id: `shot-${i + 1}`,
        dur: 5,
        look: plain.canvas.nodes[0]?.id ?? "intro",
        move: i === 0 ? "cut" : "pan",
        stage: "frame",
        zoom: 1,
        drift: true,
        scriptText: text,
        blocks: [{ c: "TextReveal", text, size: "headline" }],
      })),
    },
    { owner: false, baseRev: stored.rev },
  );
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf(...lines));
}

const LONG_LINES = [
  "The harbor is quiet before dawn arrives over the bay.",
  "A keeper climbs the stone tower and lights the old brass lamp.",
  "Every ship out at sea can read that steady warm light.",
];

test("attaching a take with no waiting Lead starts a Lead with scriptAccepted, blocks script jobs, and preserves exact words", async (t) => {
  const filmId = "accepted-voice-start";
  const { folder, runner, until, turns } = await teamDesk(t, filmId, { prompt: jobPrompt });
  const lines = LONG_LINES;
  makeUndesignedFilm(filmId, folder, lines);
  const scriptBefore = fs.readFileSync(path.join(folder, "script.md"), "utf8");
  const takeId = "long-20261230T120000Z-aaa111";
  seedSilentTake(folder, takeId, lines);

  const res = await callAttach({ filmId, takeId, asSpoken: true }, runner);
  assert.equal(res.status, 200);
  assert.equal(res.body.captions.status, "retimed");
  assert.equal(res.body.teamStarted, true);
  assert.equal(res.body.teamGoesOn, undefined);

  const [leadWork] = await until((all) => all.length > 0 && all[0].state === "working");
  assert.equal(leadWork.job, "orchestrator");
  assert.equal(leadWork.scriptAccepted, true);
  assert.equal(leadWork.what, "Make the film from my script and my voice.");
  assert.doesNotMatch(leadWork.what, /Do not run|script\.md|script job/i, "owner-visible chat text must stay plain and short");
  const savedWorkJson = fs.readFileSync(path.join(folder, "work.json"), "utf8");
  assert.doesNotMatch(savedWorkJson, /Do not run the script job/i, "persisted work.json must never store internal team orders");

  const leadTurn = turns[0];
  assert.match(leadTurn.prompt, /already approved the script and voice/i);
  assert.match(leadTurn.prompt, /Do not run the script job/i);
  assert.match(leadTurn.prompt, /Always run review/i);

  // Attempting to dispatch a script job must be refused by TeamRunner.give().
  const refusedScript = await leadTurn.call("aideos_give_job", { filmId, job: "script", what: "rewrite script" });
  assert.equal(refusedScript.isError, true);
  assert.match(refusedScript.text, /already approved the script and voice/i);

  // Dispatching pictures succeeds immediately without any script approval stop.
  const givenPic = await leadTurn.call("aideos_give_job", { filmId, job: "pictures", what: "draw the harbor" });
  assert.equal(givenPic.isError, false, givenPic.text);
  leadTurn.end("Pictures started.");
  await until((all) => all.some((w) => w.job === "pictures" && w.state === "working"));

  assert.equal(fs.readFileSync(path.join(folder, "script.md"), "utf8"), scriptBefore, "owner's spoken words must stay exact");
});

test("attaching a take while a Lead is still running a script job stops the script job and advances without script approval", async (t) => {
  const filmId = "accepted-stops-script";
  const { folder, runner, give, giveFor, until, turns } = await teamDesk(t, filmId);
  const lines = LONG_LINES;
  makeUndesignedFilm(filmId, folder, lines);
  const takeId = "long-20261230T120100Z-bbb222";
  seedSilentTake(folder, takeId, lines);

  const lead = await give(undefined, "Make a film from this");
  const scriptJob = await giveFor(lead, "script", "write the words");
  lead.turn.end("Gave script.");
  await until((all) => all.some((w) => w.id === scriptJob.work.id && w.state === "working"));

  const res = await callAttach({ filmId, takeId, asSpoken: true }, runner);
  assert.equal(res.status, 200);
  assert.equal(res.body.teamGoesOn, true);
  assert.equal(res.body.teamStarted, undefined);

  const workAfter = await until((all) => all[0].state === "working" && all.some((w) => w.id === scriptJob.work.id && w.state === "stopped"));
  assert.equal(workAfter[0].scriptAccepted, true);
  assert.equal(workAfter[0].script, undefined, "must not ask for script approval again");
  const resumedLead = turns[turns.length - 1];
  assert.match(resumedLead.prompt, /Do not run the script job/i);
});

test("an already-designed film that gets a new voice keeps its design and does not auto-start a team", async (t) => {
  const { film: filmId } = designedFilm(t);
  const { folder, runner } = await teamDesk(t, filmId);
  const before = readStoredFilm(filmId)!;
  assert.ok(before.film.scene, "fixture must be designed");
  const lines = before.film.shots.map((s) => s.scriptText!);
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf(...lines));
  const takeId = "long-20261230T120200Z-ccc333";
  seedSilentTake(folder, takeId, lines);

  const res = await callAttach({ filmId, takeId, asSpoken: true }, runner);
  assert.equal(res.status, 200);
  assert.equal(res.body.captions.status, "retimed");
  assert.equal(res.body.teamStarted, undefined, "must not auto-start team to redo an already-designed film");
  assert.equal(res.body.teamGoesOn, undefined);
  assert.equal(runner.list(filmId).length, 0);
  assert.ok(readStoredFilm(filmId)!.film.scene, "existing design/scene must be preserved");
});

test("attaching a take with no maker signed in still attaches voice safely and returns teamRefused", async (t) => {
  const filmId = "accepted-no-maker";
  const { folder, runner } = await teamDesk(t, filmId, {
    refuseSeat: async () => ({ message: "Claude is not signed in. Sign in to start your team.", alternatives: [] }),
  });
  const lines = LONG_LINES;
  makeUndesignedFilm(filmId, folder, lines);
  const takeId = "long-20261230T120300Z-ddd444";
  seedSilentTake(folder, takeId, lines);

  const res = await callAttach({ filmId, takeId, asSpoken: true }, runner);
  assert.equal(res.status, 200);
  assert.equal(res.body.captions.status, "retimed");
  assert.equal(res.body.teamStarted, undefined);
  assert.match(res.body.teamRefused ?? "", /not signed in/i);
  assert.ok(fs.existsSync(path.join(folder, "voiceover.wav")), "voiceover must still be attached");
});

test("Short-only film starts the team for tall 9:16 without requiring a wide voice or script job", async (t) => {
  const filmId = "accepted-short-only";
  const { folder, runner, until, turns } = await teamDesk(t, filmId, { prompt: jobPrompt });
  const lines = LONG_LINES;
  makeUndesignedFilm(filmId, folder, lines, ["reel"]);
  const takeId = "long-20261230T120400Z-eee555";
  seedSilentTake(folder, takeId, lines);

  const res = await callAttach({ filmId, takeId, asSpoken: true }, runner);
  assert.equal(res.status, 200);
  assert.equal(res.body.teamStarted, true);
  const [leadWork] = await until((all) => all.length > 0 && all[0].state === "working");
  assert.equal(leadWork.what, "Make my Short from my script and my voice.");
  assert.match(turns[0].prompt, /Short-only film \(tall 9:16\)/i);
  assert.match(turns[0].prompt, /Do not run the script job/i);
});

test("missing lines still refuse to start the team and return linesToRecord", async (t) => {
  const filmId = "accepted-missing-line";
  const { folder, runner } = await teamDesk(t, filmId);
  const lines = LONG_LINES;
  makeUndesignedFilm(filmId, folder, lines);
  const takeId = "long-20261230T120500Z-fff666";
  seedSilentTake(folder, takeId, [lines[0]]);

  const res = await callAttach({ filmId, takeId, asSpoken: false }, runner);
  assert.equal(res.status, 200);
  assert.equal(res.body.teamStarted, undefined);
  assert.equal(res.body.teamGoesOn, undefined);
  assert.equal(res.body.linesToRecord?.length, 2);
  assert.equal(runner.list(filmId).length, 0);
});

const SHORT_LINES = ["The harbor sleeps until the keeper wakes.", "One lamp is enough for every ship."];

// A film wanted in both shapes, with a script for each.
function makeBothShapes(filmId: string, folder: string) {
  makeUndesignedFilm(filmId, folder, LONG_LINES, ["long", "reel"]);
  fs.mkdirSync(path.join(folder, "reel"), { recursive: true });
  fs.writeFileSync(path.join(folder, "reel", "script.md"), scriptOf(...SHORT_LINES));
}

test("both shapes recorded and one take used: the wide film is made and the Short follows by itself", async (t) => {
  const filmId = "both-shapes-recorded";
  const { folder, runner, until, turns } = await teamDesk(t, filmId, { prompt: jobPrompt });
  makeBothShapes(filmId, folder);
  seedSilentTake(folder, "short-20261230T130000Z-aaa111", SHORT_LINES);
  // A later test take says nothing of the script.
  seedSilentTake(folder, "short-20261230T130100Z-bbb222", ["yes yes yes yes yes"]);
  seedSilentTake(folder, "long-20261230T130200Z-ccc333", LONG_LINES);

  const res = await callAttach({ filmId, takeId: "long-20261230T130200Z-ccc333", asSpoken: true }, runner);
  assert.equal(res.body.teamStarted, true);
  const all = await until((work) => work.length === 2 && work[0].state === "working");
  assert.deepEqual(all.map((work) => [work.makes, work.state]), [["long", "working"], ["reel", "waiting"]]);
  assert.equal(all[1].after, all[0].id);
  assert.equal(sha256File(path.join(folder, "reel", "voiceover.wav")) === sha256File(path.join(folder, "voice-booth", "takes", "short-20261230T130100Z-bbb222", "master.wav")), false);

  turns[0].end("The wide film is made.");
  const next = await until((work) => work[1].state === "working");
  assert.equal(next[0].state, "done");
  assert.match(turns[1].prompt, /tall Short/);
});

test("a Short voice that arrives while the team is at the wide film is queued, and a take that says nothing of the script changes nothing", async (t) => {
  const filmId = "short-while-busy";
  const { folder, runner, until } = await teamDesk(t, filmId);
  makeBothShapes(filmId, folder);
  seedSilentTake(folder, "long-20261230T140000Z-aaa111", LONG_LINES);
  await callAttach({ filmId, takeId: "long-20261230T140000Z-aaa111", asSpoken: true }, runner);
  await until((work) => work.length === 1 && work[0].state === "working");

  seedSilentTake(folder, "short-20261230T140100Z-bbb222", SHORT_LINES);
  const short = await callAttach({ filmId, takeId: "short-20261230T140100Z-bbb222", asSpoken: true }, runner);
  assert.equal(short.body.teamStarted, true);
  const queued = await until((work) => work.length === 2);
  assert.deepEqual([queued[1].makes, queued[1].state, queued[1].after], ["reel", "waiting", queued[0].id]);

  const voice = sha256File(path.join(folder, "reel", "voiceover.wav"));
  seedSilentTake(folder, "short-20261230T140200Z-ccc333", ["yes yes yes yes yes"]);
  const test = await callAttach({ filmId, takeId: "short-20261230T140200Z-ccc333", asSpoken: true }, runner);
  assert.equal(test.body.captions.status, "waiting");
  assert.match(test.body.captions.message, /was not used/);
  assert.equal(sha256File(path.join(folder, "reel", "voiceover.wav")), voice);

  runner.stopAll(filmId);
  await until((work) => work.every((one) => one.state === "stopped"));
});

test("the Short's recording used while a team waits: both shapes still get made", async (t) => {
  const filmId = "short-used-first";
  const { folder, runner, give, giveFor, until } = await teamDesk(t, filmId);
  makeBothShapes(filmId, folder);
  seedSilentTake(folder, "long-20261230T150000Z-aaa111", LONG_LINES);
  seedSilentTake(folder, "short-20261230T150100Z-bbb222", SHORT_LINES);
  const lead = await give(undefined, "Let the team make my film");
  await giveFor(lead, "script", "write the words");
  lead.turn.end("Gave script.");

  const res = await callAttach({ filmId, takeId: "short-20261230T150100Z-bbb222", asSpoken: true }, runner);
  assert.equal(res.body.teamGoesOn, true);
  const leads = await until((all) => all.filter((work) => work.job === "orchestrator").length === 2);
  const [first, second] = leads.filter((work) => work.job === "orchestrator");
  assert.deepEqual([second.makes, second.after], ["reel", first.id]);
  assert.ok(fs.existsSync(path.join(folder, "voiceover.wav")), "the waiting wide recording is used too");

  runner.stopAll(filmId);
  await until((work) => work.every((one) => one.state === "stopped"));
});

test("a newest take that says nothing of the script is listed last and refused, also when there is no voice yet", async (t) => {
  const filmId = "junk-take-newest";
  const { folder, runner } = await teamDesk(t, filmId);
  makeBothShapes(filmId, folder);
  const good = "short-20261230T160000Z-aaa111", junk = "short-20261230T160100Z-bbb222";
  seedSilentTake(folder, good, SHORT_LINES);
  seedSilentTake(folder, junk, ["yes yes yes yes yes"]);
  assert.deepEqual(scriptStop(filmId).takes?.map(({ id }) => id), [good, junk]);

  const res = await callAttach({ filmId, takeId: junk, asSpoken: true }, runner);
  assert.match(res.body.captions.message, /was not used/);
  assert.equal(fs.existsSync(path.join(folder, "reel", "voiceover.wav")), false);
  assert.equal(runner.list(filmId).length, 0);
});

test("only the Short recorded on a film of both shapes: the Short is made with its voice and the wide film waits for its own", async (t) => {
  const filmId = "only-short-recorded";
  const { folder, runner, give, until, turns } = await teamDesk(t, filmId, { prompt: jobPrompt });
  makeBothShapes(filmId, folder);
  seedSilentTake(folder, "short-20261230T170000Z-aaa111", SHORT_LINES);
  const lead = await give(undefined, "Let the team make my film");
  lead.turn.end("Done.");
  await until((all) => all[0].state === "needs_you");

  const res = await callAttach({ filmId, takeId: "short-20261230T170000Z-aaa111", asSpoken: true }, runner);
  assert.equal(res.body.teamStarted, true);
  assert.equal(res.body.teamGoesOn, undefined);
  const made = await until((all) => all.length === 2 && all[1].state === "working");
  assert.deepEqual([made[0].state, made[0].script?.needs, made[0].script?.takes, made[1].makes], ["needs_you", "recording", undefined, "reel"]);
  const picture = await turns[1].call("aideos_give_job", { filmId, job: "pictures", what: "draw the Short" });
  assert.equal(picture.isError, false, picture.text);
  turns[1].end("Pictures started.");
  await until((all) => all.some((work) => work.job === "pictures" && work.state === "working"));
  assert.equal(fs.existsSync(path.join(folder, "voiceover.wav")), false);
  assert.match(made[0].question!, /wide film waits for your recording/);
  runner.stopAll(filmId);
  await until((all) => all.every((work) => work.state === "stopped"));

  assert.equal(scriptStop(filmId).needs, "recording");
});
