/**
 * File Description: Tests that a film can still be changed after new spoken words are in it: the design follows the words it is timed to, the scene stays as long as the film, and a line the pictures cannot follow changes nothing.
 * Inputs and outputs: a copy of a stored film whose second scene got other words, spoken by a stand-in voice -> its files, its next design build, and what an agent is told when a build fails.
 * Used by: npm test.
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../src/dl/convertFilm";
import { buildDesign, buildFaults } from "./designSpec/build";
import { followPhrase, followWords } from "./designSpec/followWords";
import { applyEditProgram } from "./editPlanner/interpreter";
import type { LineSynthesizer } from "./endCard/voice";
import { RespeakError } from "./filmRespeak";
import { afterFailedBuild } from "./mcp/filmFileTools";
import { distributeWordTimings, encodeWav, type TimedWord } from "./pcm";
import { readStoredFilm, writeFilm } from "./pipeline/filmStore";
import { attachVoiceBoothTake } from "./audio/voiceBooth/attachTake";
import { planSpokenLine, speakLine } from "./spokenLine";
import { describeChange } from "./studioChat/changes";
import { sayLine, undoMessage, viewChat } from "./studioChat/chat";
import { readConversation, takeSnapshot, writeConversation } from "./studioChat/store";
import { filesOf, voiceWav } from "./testSupport/designedFilm";
import { filmFrom } from "./testSupport/fixtureFilms";
import { forAll, pick, randInt } from "./testSupport/propertyTest";

const STORED = "the-keeper-of-a-small";
const LINE = "One foggy night he counted a ship that nobody else saw. It had one bright lamp, and it stood still. He waited until morning, but it never came closer.";

// The stored film under its own id, with a voice that can be cut, built once so that the build has a record of it.
function keeper(t: test.TestContext) {
  const { id, pkg } = filmFrom(t, STORED, "spoken-line");
  // Its first scene is named after the film and keeps that name. Its music and its sound are ones a test has.
  const sounds: Record<string, string> = { "mk-184": "test-music-a", "hit-soft": "test-sfx-impact" };
  for (const file of ["film.json", "design/base-film.json", "design/unedited-film.json", "design/look.json", "design/design.json"].map((name) => path.join(pkg, name))) {
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").split(`"${STORED}"`).join(`"${id}"`).split(`videos/${STORED}/`).join(`videos/${id}/`)
      .replace(/"item": "([a-z0-9-]+)",(\s*"sha256": "[0-9a-f]+",)?/g, (_, item: string) => `"item": "${sounds[item]}",`));
  }
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), voiceWav(24.565, 3000));
  const status = buildDesign(id);
  assert.equal(status.state, "passed", buildFaults(status).join("\n"));
  const stored = () => readStoredFilm(id)!;
  const read = (rel: string) => fs.readFileSync(path.join(pkg, rel), "utf8");
  // A voice that says every line in a steady rhythm.
  const synthesize = (async (text: string, dir: string) => {
    const seconds = text.split(" ").length * 0.3, voiceoverPath = path.join(dir, "line.wav");
    fs.writeFileSync(voiceoverPath, voiceWav(seconds, 3000));
    return { voiceoverPath, words: distributeWordTimings(text, seconds) };
  }) as unknown as LineSynthesizer;
  return { id, pkg, stored, read, say: (after: string) => speakLine(id, { before: LINE, after }, { synthesize }) };
}

test("after new words the design builds again, with its cues on the new words, also in a film with a picture that stands longer", async (t) => {
  const { id, stored, read, say } = keeper(t);
  const was = stored().film;
  const { film: held, rejected } = applyEditProgram(convertFilmToLayeredFilm(was), [{ op: "hold_picture", atSec: 7.3, seconds: 1 }]);
  assert.deepEqual(rejected, []);
  writeFilm(id, convertLayeredFilmToFilm(held, was), { owner: true, baseRev: stored().rev });
  await say(LINE.replace("nobody else saw", "nobody notices"));
  const { film } = stored();
  assert.match(film.shots[1].scriptText ?? "", /nobody notices/);
  assert.ok(Math.abs(film.scene!.audioDurationMs - (film.scene!.durationFrames / film.fps) * 1000) < 50, `${film.scene!.audioDurationMs} ms for ${film.scene!.durationFrames} frames`);
  const status = buildDesign(id);
  assert.equal(status.state, "passed", buildFaults(status).join("\n"));
  assert.match(read("design/design.json"), /:\\"nobody notices\\"/);
  assert.match(read("design/look.json"), /"cue": "nobody notices"/);
  // The next change of the first scene is told as one of the first scene.
  const next = structuredClone(stored().film);
  next.scene!.props.find(({ assetId }) => assetId === "logbook")!.animation!.clips[0].durationFrames += 6;
  assert.equal(describeChange(stored().film, next)?.title, "Scene 1");
});

test("new words the pictures cannot follow are refused, and every file is as it was", async (t) => {
  const { pkg, read, say } = keeper(t);
  const files = () => ({ ...filesOf(pkg), script: read("script.md"), voice: fs.readFileSync(path.join(pkg, "voiceover.wav")).toString("base64") });
  const before = files();
  await assert.rejects(say("Fog came in the night."), RespeakError);
  const after: Record<string, string> = files();
  assert.deepEqual([...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => after[name] !== (before as Record<string, string>)[name]), []);
});

// Records words as a finished Booth take: a tone for every word. Without times of their own they come in a steady rhythm.
function record(pkg: string, said: string | TimedWord[], n: number) {
  const rate = 8000, words = typeof said === "string" ? said.split(" ").map((word, i) => ({ word, start: 0.3 * (i + 1), end: 0.3 * (i + 2) - 0.03 })) : said;
  const samples = new Float32Array(Math.round((words[words.length - 1].end + 0.3) * rate));
  for (const { start, end } of words) for (let i = Math.round(start * rate); i < end * rate; i += 1) samples[i] = 0.2 * Math.sin((2 * Math.PI * (200 + 50 * n) * i) / rate);
  const takeId = `long-20261227T12000${n}Z-abcde${n}`, dir = path.join(pkg, "voice-booth/takes", takeId), master = path.join(dir, "master.wav");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(master, encodeWav(samples, rate));
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording" }));
  return { takeId, words, master };
}

// The new line of a chat message, agreed to by the owner.
function agreed(id: string, messageId: string, after: string) {
  writeConversation(id, { ...readConversation(id), messages: [...readConversation(id).messages, { id: messageId, at: new Date().toISOString(), text: "Other words, please.", pictures: [], state: "answered", spoken: { ...planSpokenLine(id, LINE, after), state: "offered" } }] });
  sayLine(id, messageId);
  return () => viewChat(id).messages.find((one) => one.id === messageId)!;
}

test("a line the owner recorded and the pictures cannot follow: the recording stays, the film is as it was, and other words work", async (t) => {
  const { id, pkg, read, stored } = keeper(t);
  const whole = record(pkg, (JSON.parse(read("voiceover_words.json")) as { words: TimedWord[] }).words, 1);
  assert.equal((await attachVoiceBoothTake({ filmId: id, takeId: whole.takeId, align: () => whole.words })).captions.status, "retimed");
  const status = buildDesign(id);
  assert.equal(status.state, "passed", buildFaults(status).join("\n"));
  // The log of the script rightly tells of the line that waited, so it is left out.
  const files = (): Record<string, string> => ({ ...filesOf(pkg), "narration_log.json": "", script: read("script.md"), voice: fs.readFileSync(path.join(pkg, "voiceover.wav")).toString("base64") });
  const before = files(), refused = "Fog came in the night.";
  const message = agreed(id, "m-refused", refused);
  assert.equal(message().spoken?.state, "recording");
  const take = record(pkg, refused, 2), bytes = fs.readFileSync(take.master);
  await assert.rejects(attachVoiceBoothTake({ filmId: id, takeId: take.takeId, readScript: `[NARRATION] ${refused}`, align: () => take.words }), /nothing in the film was changed\..*Your recording is kept in the Voice Booth\./);
  const after = files();
  assert.deepEqual([...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => after[name] !== before[name]), []);
  assert.ok(fs.readFileSync(take.master).equals(bytes));
  // The Booth still knows the line, so it is not asked for again, and the chat says why the film did not take it.
  assert.equal(message().spoken?.state, "offered");
  assert.match(message().spoken?.problem ?? "", /Your recording is kept/);
  assert.equal(planSpokenLine(id, LINE, refused).needsRecording, false);

  const other = LINE.replace("nobody else saw", "nobody notices"), second = agreed(id, "m-second", other);
  const again = record(pkg, other, 3);
  assert.equal((await attachVoiceBoothTake({ filmId: id, takeId: again.takeId, readScript: `[NARRATION] ${other}`, align: () => again.words })).captions.status, "retimed");
  assert.equal(second().spoken?.state, "said");
  assert.match(stored().film.shots[1].scriptText ?? "", /nobody notices/);
  assert.equal(buildDesign(id).state, "passed");
  assert.ok(fs.readFileSync(take.master).equals(bytes));
});

test("taking new words back keeps a design that was changed after them", async (t) => {
  const { id, pkg, read, say, stored } = keeper(t);
  const design = path.join(pkg, "design/design.json"), was = { design: read("design/design.json"), film: stored().film };
  // The Studio's arrow saves the earlier film. Nobody touched the design, so the old one is back byte for byte.
  await say(LINE.replace("nobody else saw", "nobody notices"));
  writeFilm(id, was.film, { owner: true, baseRev: stored().rev });
  assert.equal(read("design/design.json"), was.design);

  const other = LINE.replace("nobody else saw", "nobody notices"), plan = planSpokenLine(id, LINE, other);
  await say(other);
  const changed = { ...JSON.parse(read("design/design.json")), brief: { ...JSON.parse(was.design).brief, concept: "A later idea" } };
  fs.writeFileSync(design, JSON.stringify(changed, null, 2));
  // The chat refuses, because its Undo brings every file of the design back.
  writeConversation(id, { ...readConversation(id), messages: [{ id: "m-said", at: "2026-12-27T12:00:00.000Z", text: "Other words, please.", pictures: [], state: "answered", spoken: { ...plan, state: "said" }, change: { title: "Scene 2: its words", fromSec: 0, toSec: 1, afterRev: stored().rev } }] });
  takeSnapshot(id, "m-said");
  assert.throws(() => undoMessage(id, "m-said"), /design of the film was changed again after this/);
  assert.deepEqual(JSON.parse(read("design/design.json")), changed);
  // The arrow keeps the later idea, with its cues on the old words again.
  writeFilm(id, was.film, { owner: true, baseRev: stored().rev });
  assert.match(read("design/design.json"), /A later idea/);
  assert.doesNotMatch(read("design/design.json"), /nobody notices/);
  assert.equal(buildDesign(id).state, "passed");
});

test("a build names a sound that is not on this computer", (t) => {
  const { id, pkg, read } = keeper(t);
  fs.writeFileSync(path.join(pkg, "design/design.json"), read("design/design.json").replace("test-sfx-impact", "hit-soft"));
  assert.match((buildDesign(id).notes ?? []).join("\n"), /"hit-soft" is not on this computer .*aideos audio fetch/);
});

test("an agent whose build fails is told what does not fit, and only a stricter check makes a film old", (t) => {
  const { id, pkg, read } = keeper(t);
  const design = path.join(pkg, "design/design.json"), statusFile = path.join(pkg, "design/status.json");
  fs.writeFileSync(design, read("design/design.json").split("nobody else saw").join("nobody has said this"));
  const told = afterFailedBuild(id, undefined, false, true).join("\n");
  assert.match(told, /nobody has said this/);
  assert.doesNotMatch(told, /older version/);
  // The same design passed once: what refuses it now is the check.
  const { inputHash } = buildDesign(id, "agent", { checkOnly: true });
  fs.writeFileSync(statusFile, JSON.stringify({ ...JSON.parse(read("design/status.json")), state: "passed", inputHash }));
  assert.match(afterFailedBuild(id, undefined, false, true).join("\n"), /older version/);

  // B6: A brand-new film whose first drawing fails (design/design.json taken back, or never passed) must report what is really wrong and never say "older version".
  fs.rmSync(statusFile, { force: true });
  fs.rmSync(design, { force: true });
  const freshFailed = afterFailedBuild(id, {
    state: "failed", source: "agent", at: new Date().toISOString(),
    errors: ["design.json assets.0: missing visuals/intro.svg"], findings: [],
  }, true, false).join("\n");
  assert.match(freshFailed, /missing visuals\/intro\.svg/);
  assert.doesNotMatch(freshFailed, /older version/);

  // Also when design/design.json sits on disk on an undesigned or template-fallback film with no prior passing build.
  fs.writeFileSync(design, "{not valid json");
  const filmObj = JSON.parse(fs.readFileSync(path.join(pkg, "film.json"), "utf8")) as Record<string, unknown>;
  delete filmObj.design;
  delete filmObj.scene;
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(filmObj, null, 2));
  const neverPassed = afterFailedBuild(id, undefined, false, false).join("\n");
  assert.match(neverPassed, /not valid JSON/i);
  assert.doesNotMatch(neverPassed, /older version/);

  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify({ ...filmObj, design: { source: "templates", note: "fallback" } }, null, 2));
  const templateFallback = afterFailedBuild(id, undefined, false, false).join("\n");
  assert.match(templateFallback, /not valid JSON/i);
  assert.doesNotMatch(templateFallback, /older version/);
});

test("a cue on changed words always names words that are said, and one beside them keeps its own", () => {
  const words = ["fog", "came", "the", "ship", "and", "lamp", "nobody", "saw"];
  forAll("followed cues are said", (rand) => {
    const sentence = (least: number) => Array.from({ length: randInt(rand, least, 9) }, () => pick(rand, words));
    const [lead, old, now, trail] = [sentence(0), sentence(1), sentence(1), sentence(0)];
    const before = [...lead, ...old, ...trail], from = randInt(rand, 0, before.length - 1);
    return { before: before.join(" "), after: [...lead, ...now, ...trail].join(" "), phrase: before.slice(from, randInt(rand, from + 1, before.length)).join(" "), edge: pick(rand, ["start", "end"] as const) };
  }, ({ before, after, phrase, edge }) => assert.ok(` ${after} `.includes(` ${followPhrase(phrase, { before, after }, edge)} `)));
  const scenes = new Map([["night", { before: LINE, after: LINE.replace("nobody else saw", "nobody notices") }]]);
  assert.deepEqual(followWords(["night:\"nobody else saw\"@end+6", "night:\"bright lamp\"", "day:\"nobody else saw\"", "night@0.4"], scenes), ["night:\"nobody notices\"@end+6", "night:\"bright lamp\"", "day:\"nobody else saw\"", "night@0.4"]);
});
