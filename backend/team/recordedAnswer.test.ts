/**
 * File Description: Tests for chat recording recovery: when the owner tells the team in chat that they recorded their voice and a usable Voice Booth take exists, the team attaches it and goes on immediately without repeating the recording question. Covers exact bug reproduction, fallback to an earlier complete take, missing-line specificity, no-takes clarity, new wishes mentioning recordings, and disk-full detection.
 * Inputs and outputs: real team HTTP routes with stand-in makers and silent fixture takes -> assertions on team work state, attached voiceover.wav, non-repeating questions, and HTTP status codes.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { sha256File } from "../sha256";
import { voiceWav } from "../testSupport/designedFilm";
import { teamDesk } from "../testSupport/teamDesk";
import { isDiskFullError, saysRecorded } from "./recordedIntent";
import { tryUseRecordedTake } from "./recordedAnswer";

const SCRIPT_LINES = [
  "The harbour is quiet before the boats come in at dawn.",
  "A keeper climbs the stone tower and lights the old brass lamp.",
  "Every ship out at sea can read that steady warm light.",
  "By morning the lamp is cold and the harbour wakes.",
];

const scriptOf = (...lines: string[]) =>
  lines.map((line, i) => `## Scene ${i + 1}\n\n[NARRATION]\n${line}\n`).join("\n").trim() + "\n";

function seedSilentTake(folder: string, takeId: string, at: string, lines: string[]) {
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
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording", createdAt: at, metrics: { masterDurationSec: clock } }));
  fs.writeFileSync(path.join(dir, "words.json"), JSON.stringify({ masterSha256: sha256File(master), words }));
}

test("saysRecorded detects recording confirmations and rejects negations, bad quality, and refusals in native and simple non-native English", () => {
  for (const yes of [
    "I have recorded the voice process it and finish the work!",
    "I recorded it",
    "I have recorded the voice.",
    "I already recorded it, go ahead",
    "voice is recorded",
    "voice recorded please process",
    "i recorded voice now make video",
    "already record voice use it",
    "i have record the voice, please continue",
    "recording is ready",
    "recording done go ahead",
    "use my recording",
    "Use it",
    "take the recording",
    "done recording",
  ]) {
    assert.equal(saysRecorded(yes), true, `expected true for "${yes}"`);
  }
  for (const no of [
    "I have not recorded it",
    "the voice recorded is bad",
    "I recorded it but do not use it",
    "I haven't recorded it yet",
    "i not record voice yet",
    "i not recorded it",
    "not recorded the voice",
    "voice record is bad",
    "i recorded no good",
    "recorded voice wrong",
    "recorded it no use",
    "i recorded it but bad",
    "voice not good",
    "my recording is noisy",
    "i will record it later",
    "Make line 2 shorter.",
    "Can we change the ending?",
    "I recorded it?",
    "Don't use my recording, I want to record again.",
    "Let me do a retake first.",
    "Rewrite the script to be funnier.",
  ]) {
    assert.equal(saysRecorded(no), false, `expected false for "${no}"`);
  }
  assert.equal(isDiskFullError(Object.assign(new Error("write failed"), { code: "ENOSPC" })), true);
  assert.equal(isDiskFullError(new Error("no space left on device")), true);
  assert.equal(isDiskFullError(new Error("network timeout")), false);
});

test("negative sentence does not attach waiting take, then real owner sentence attaches and advances", async (t) => {
  const filmId = "chat-recorded-real-sentence";
  const { folder, runner, give, giveFor, until, post, turns } = await teamDesk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, design: undefined, voiceover: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });

  const lead = await give(undefined, "Make a lighthouse film");
  const scriptJob = await giveFor(lead, "script", "write the script");
  lead.turn.end("Given.");
  await scriptJob.call("aideos_write_script", { filmId, content: scriptOf(...SCRIPT_LINES) });
  scriptJob.turn.end("Written.");
  await until((all) => all[0].state === "needs_you");

  seedSilentTake(folder, "long-20261230T140500Z-eea111", "2026-12-30T14:05:00.000Z", SCRIPT_LINES);
  runner.reconsider(filmId);
  await until((all) => all[0].script?.takes?.length === 1);

  // Negative sentence must NOT attach the waiting take.
  const negRes = await post(`work/${lead.work.id}/answer`, { text: "I recorded it but do not use it" });
  assert.equal(negRes.status, 200);
  await until((all) => all[0].state === "working");
  assert.equal(fs.existsSync(path.join(folder, "voiceover.wav")), false, "negative sentence must never attach take");

  // Lead finishes its turn without script yes -> returns to needs_you; now owner sends the real confirmation sentence.
  turns[turns.length - 1].end("Okay, record a new take whenever you are ready.");
  await until((all) => all[0].state === "needs_you");
  const yesRes = await post(`work/${lead.work.id}/answer`, { text: "I have recorded the voice process it and finish the work!" });
  assert.equal(yesRes.status, 200);
  await until((all) => all[0].state === "working");
  assert.ok(fs.existsSync(path.join(folder, "voiceover.wav")), "real confirmation sentence must attach take");
});

test("real owner sentence advances immediately and a concurrent double send never attaches twice", async (t) => {
  const filmId = "chat-recorded-double-send";
  let attachCalls = 0;
  const { folder, runner, give, giveFor, until } = await teamDesk(t, filmId, {
    useRecording: async (id) => {
      attachCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return tryUseRecordedTake(id);
    },
  });
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, design: undefined, voiceover: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });

  const lead = await give(undefined, "Make a lighthouse film");
  const scriptJob = await giveFor(lead, "script", "write the script");
  lead.turn.end("Given.");
  await scriptJob.call("aideos_write_script", { filmId, content: scriptOf(...SCRIPT_LINES) });
  scriptJob.turn.end("Written.");
  await until((all) => all[0].state === "needs_you");

  seedSilentTake(folder, "long-20261230T140600Z-ddb222", "2026-12-30T14:06:00.000Z", SCRIPT_LINES);
  runner.reconsider(filmId);
  await until((all) => all[0].script?.takes?.length === 1);

  const realText = "I have recorded the voice process it and finish the work!";
  const [first, second] = await Promise.all([
    runner.answerWithRecording(filmId, lead.work.id, realText),
    runner.answerWithRecording(filmId, lead.work.id, realText),
  ]);
  assert.equal(attachCalls, 1, "concurrent double send must attach strictly once");
  assert.equal(first.id, lead.work.id);
  assert.equal(second.id, lead.work.id);
  assert.notEqual(first.state, "needs_you", "team must advance out of needs_you after attaching");

  // A rapid sequential duplicate send right after attaching must also not attach twice or fail.
  const third = await runner.answerWithRecording(filmId, lead.work.id, realText);
  assert.equal(attachCalls, 1, "rapid duplicate send must not attach a second time");
  assert.equal(third.id, lead.work.id);
  await until((all) => all[0].state === "working");
  assert.ok(fs.existsSync(path.join(folder, "voiceover.wav")), "voiceover.wav must be attached");
});

test("typing that the voice was recorded while a Lead waits with takes attaches the usable take and advances immediately (never repeats the question)", async (t) => {
  const filmId = "chat-recorded-auto";
  const { folder, runner, give, giveFor, until, post, turns } = await teamDesk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, design: undefined, voiceover: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });

  const lead = await give(undefined, "Make a lighthouse film");
  const scriptJob = await giveFor(lead, "script", "write the script");
  lead.turn.end("Given.");
  await scriptJob.call("aideos_write_script", { filmId, content: scriptOf(...SCRIPT_LINES) });
  scriptJob.turn.end("Written.");

  await until((all) => all[0].state === "needs_you");

  // Processed take exists in voice-booth/takes/ and Lead sits at "You have recorded this film. Take your recording..."
  const takeId = "long-20261230T140000Z-abc111";
  seedSilentTake(folder, takeId, "2026-12-30T14:00:00.000Z", SCRIPT_LINES);
  runner.reconsider(filmId);
  const [waiting] = await until((all) => all[0].script?.takes?.length === 1);
  assert.match(waiting.question!, /You have recorded this film/);

  // Owner types in chat that they already recorded it -> attaches take and advances Lead IMMEDIATELY!
  const answerRes = await post(`work/${lead.work.id}/answer`, { text: "I already recorded the voice" });
  assert.equal(answerRes.status, 200);
  const [working] = await until((all) => all[0].state === "working");
  assert.equal(working.script, undefined, "must not repeat the script/recording prompt");
  assert.ok(fs.existsSync(path.join(folder, "voiceover.wav")), "voiceover.wav must now be attached");
  assert.ok(readStoredFilm(filmId)!.film.voiceover?.src, "film.json must now carry the attached voiceover");
  assert.match(turns[turns.length - 1].prompt, /confirmed their recording/i);
});

test("when no finished take exists yet and the owner says they recorded it, updates to a clear non-repeating answer", async (t) => {
  const filmId = "chat-recorded-none";
  const { give, giveFor, until, post } = await teamDesk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, design: undefined, voiceover: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });

  const lead = await give(undefined, "Make a lighthouse film");
  const scriptJob = await giveFor(lead, "script", "write the script");
  lead.turn.end("Given.");
  await scriptJob.call("aideos_write_script", { filmId, content: scriptOf(...SCRIPT_LINES) });
  scriptJob.turn.end("Written.");

  const [before] = await until((all) => all[0].state === "needs_you");
  const res = await post(`work/${lead.work.id}/answer`, { text: "I recorded it" });
  assert.equal(res.status, 200);
  const [after] = await until((all) => Boolean(all[0].said?.length));
  assert.notEqual(after.question, before.question, "must not repeat the exact same question");
  assert.match(after.question ?? "", /No finished recording was found/i);
});

test("starting a new team wish saying the voice is recorded attaches a waiting usable take automatically", async (t) => {
  const filmId = "chat-recorded-new-wish";
  const { folder, post, until } = await teamDesk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, design: undefined, voiceover: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf(...SCRIPT_LINES));
  seedSilentTake(folder, "long-20261230T141000Z-def222", "2026-12-30T14:10:00.000Z", SCRIPT_LINES);

  const started = await post("work", { text: "I already recorded the voice, please make the film." });
  assert.equal(started.status, 200);
  await until((all) => all.length > 0 && all[0].state === "working");
  assert.ok(fs.existsSync(path.join(folder, "voiceover.wav")), "waiting take must be attached automatically");
});

function seedRawTake(folder: string, takeId: string, at: string, sec = 4) {
  const dir = path.join(folder, "voice-booth", "takes", takeId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "raw.wav"), voiceWav(sec));
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({
    takeId,
    takeKind: takeId.startsWith("short-") ? "short" : "long",
    source: "recording",
    state: "raw",
    createdAt: at,
    rawDurationSec: sec,
  }));
}

test("saying in chat that the voice is recorded never processes or attaches an unapproved raw take, and offers it for approval first", async (t) => {
  const filmId = "chat-recorded-raw-needs-approval";
  const { folder, runner, give, giveFor, until, post } = await teamDesk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, design: undefined, voiceover: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });

  const lead = await give(undefined, "Make a lighthouse film");
  const scriptJob = await giveFor(lead, "script", "write the script");
  lead.turn.end("Given.");
  await scriptJob.call("aideos_write_script", { filmId, content: scriptOf(...SCRIPT_LINES) });
  scriptJob.turn.end("Written.");
  await until((all) => all[0].state === "needs_you");

  const rawId = "long-20261230T142000Z-aaa333";
  seedRawTake(folder, rawId, "2026-12-30T14:20:00.000Z", 5);
  runner.reconsider(filmId);
  await until((all) => all[0].script?.takes?.[0]?.id === rawId);

  const answerRes = await post(`work/${lead.work.id}/answer`, { text: "I have recorded the voice, process it!" });
  assert.equal(answerRes.status, 200);
  const [stillWaiting] = await until((all) => Boolean(all[0].said?.length));
  assert.equal(stillWaiting.state, "needs_you", "must stay waiting until owner hears raw take and chooses Use this take");
  assert.equal(stillWaiting.script?.takes?.[0]?.id, rawId);
  assert.equal(stillWaiting.script?.takes?.[0]?.raw, true);
  assert.match(stillWaiting.question ?? "", /not processed yet/i);
  assert.equal(fs.existsSync(path.join(folder, "voice-booth", "takes", rawId, "master.wav")), false, "must not clean raw take automatically");
  assert.equal(fs.existsSync(path.join(folder, "voice-booth", "takes", rawId, "words.json")), false, "must not transcribe raw take automatically");
  assert.equal(fs.existsSync(path.join(folder, "voiceover.wav")), false, "must not attach raw take automatically");
});

test("starting a new wish saying the voice is recorded waits for approval when only a raw take exists, and never silently falls back to an older processed take when a newer raw take exists", async (t) => {
  const filmId = "chat-recorded-new-wish-raw";
  const { folder, post, until } = await teamDesk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, design: undefined, voiceover: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf(...SCRIPT_LINES));

  // Older processed take + newer unapproved raw take -> must ask about the newer raw take instead of silently using the older one.
  const olderProcessed = "long-20261230T141000Z-old111";
  const newerRaw = "long-20261230T142500Z-new222";
  seedSilentTake(folder, olderProcessed, "2026-12-30T14:10:00.000Z", SCRIPT_LINES);
  seedRawTake(folder, newerRaw, "2026-12-30T14:25:00.000Z", 5);

  const started = await post("work", { text: "I already recorded the voice, please make the film." });
  assert.equal(started.status, 200);
  const [waiting] = await until((all) => all.length > 0 && all[0].state === "needs_you");
  assert.equal(waiting.script?.takes?.[0]?.id, newerRaw);
  assert.equal(waiting.script?.takes?.[0]?.raw, true);
  assert.equal(fs.existsSync(path.join(folder, "voice-booth", "takes", newerRaw, "master.wav")), false);
  assert.equal(fs.existsSync(path.join(folder, "voiceover.wav")), false);
});
