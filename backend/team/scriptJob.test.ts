/**
 * File Description: Tests for the words of a film in the hands of its team: a film nobody has spoken yet gets a new script that goes back with one press and never runs over what the owner wrote; a film with a voice gets offers in the chat and nothing else; and the team goes on only when the owner said yes to exactly these words and the right voice says them. Real tools over HTTP, a stand-in maker.
 * Inputs and outputs: script jobs on small films with and without a voice -> assertions on script.md, the chat, the work list and the answers.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import type { Film } from "../../src/dl/schema";
import { applyEditProgram } from "../editPlanner/interpreter";
import { editProgramSchema } from "../editPlanner/schema";
import { attachVoiceBoothTake, whatWasSaid } from "../audio/voiceBooth/attachTake";
import { readNarrationLog } from "../narrationLog";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { leaveLine, resendMessage, viewChat } from "../studioChat/chat";
import { designedFilm, voiceWav } from "../testSupport/designedFilm";
import { teamDesk } from "../testSupport/teamDesk";
import { OTHER_VOICE_OVERRIDE_ENV } from "../voiceOfChoice";
import { sha256File } from "../sha256";

// The words as a tagged script, one scene for each line.
const scriptOf = (...lines: string[]) => lines.map((line, i) => `## Scene ${i + 1}\n\n[NARRATION]\n${line}\n`).join("\n").trim();

// Gives a film the computer voice that says what its scenes say.
function speak(film: string, folder: string): string[] {
  const stored = readStoredFilm(film)!, lines = stored.film.shots.map((shot) => shot.scriptText!);
  let at = 0;
  const words = stored.film.shots.flatMap(({ dur, scriptText }) => {
    const said = scriptText!.split(" "), from = at, each = (dur - 0.4) / said.length;
    at += dur;
    return said.map((word, i) => ({ word, punctuated_word: word, start: from + i * each, end: from + (i + 1) * each }));
  });
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf(...lines));
  fs.writeFileSync(path.join(folder, "voiceover.wav"), voiceWav(at));
  fs.writeFileSync(path.join(folder, "voiceover_words.json"), JSON.stringify({ words }));
  fs.writeFileSync(path.join(folder, "narration.json"), JSON.stringify({ ttsBackend: "kokoro", voice: "am_adam", speed: 1 }));
  writeFilm(film, { ...stored.film, voiceover: { src: `videos/${film}/voiceover.wav`, volume: 1, speed: 1, durationSec: at } }, { owner: false, baseRev: stored.rev });
  return lines;
}

// The desk, with a way for a Lead to give the script and end its turn.
async function desk(t: test.TestContext, film: string) {
  const team = await teamDesk(t, film);
  const giveScript = async (lead: Awaited<ReturnType<typeof team.give>>) => {
    const { turn } = await team.giveFor(lead, "script", "the words");
    lead.turn.end("Given.");
    return turn;
  };
  return { ...team, giveScript };
}

test("a film without a voice: the script job keeps the owner's saved words until they say yes, refuses notes in narration, and never overwrites newer edits", async (t) => {
  const filmId = "words-new", { folder, give, until, post, turns } = await teamDesk(t, filmId);
  const file = path.join(folder, "script.md"), first = scriptOf("The sea is calm.", "The light is on.");
  fs.writeFileSync(file, first);
  const read = () => fs.readFileSync(file, "utf8");
  const pictures = await give("pictures", "draw");
  assert.match((await pictures.call("aideos_write_script", { filmId, content: first })).text, /not found/, "only the script job writes words");
  pictures.turn.end("Drawn.");

  const { work, turn, call } = await give("script", "shorter");
  const write = (...lines: string[]) => call("aideos_write_script", { filmId, content: scriptOf(...lines) });
  assert.match((await write("Calm.")).text, /read script\.md first/);
  await call("aideos_read_file", { filmId, path: "./script.md" });
  assert.match((await call("aideos_write_script", { filmId, content: "[VISUAL]\nA boat.\n" })).text, /no spoken words/);
  // Putting notes or stage cues inside [NARRATION] is always refused.
  assert.match((await write("(pause, look at camera) The sea is calm.", "The light [camera push 1.2x] is on.")).text, /never inside the spoken text/);
  // Changing the owner's own saved words without asking is refused; adding notes beside unchanged words is allowed.
  assert.match((await write("A calm sea.", "A light.")).text, /holds the owner's own saved words/);
  assert.equal(read(), first);
  const withNotes = "## Scene 1\n\n[VISUAL]\nCalm water.\n\n[NARRATION]\nThe sea is calm.\n\n## Scene 2\n\n[VISUAL]\nWarm lamp.\n\n[NARRATION]\nThe light is on.\n";
  assert.match((await call("aideos_write_script", { filmId, content: withNotes })).text, /Written: 2 spoken lines/);
  // Ask the owner before changing their spoken words, then write after their yes.
  await call("aideos_ask_owner", { filmId, question: "May I shorten those two lines?" });
  turn.end("Asked.");
  await until((all) => all[1].state === "needs_you");
  await post(`work/${work.id}/answer`, { text: "Yes, shorten them." });
  await until((all) => all[1].state === "working");
  const nextTurn = turns[turns.length - 1];
  const writeAfterYes = (...lines: string[]) => nextTurn.call("aideos_write_script", { filmId, content: scriptOf(...lines) });
  assert.match((await writeAfterYes("A calm sea.", "A light.")).text, /Written: 2 spoken lines/);
  assert.match((await writeAfterYes("A calm sea.", "One light.")).text, /Written/, "its own writing is no reason to read again");
  assert.ok(readNarrationLog(folder)!.entries.every(({ source }) => source === "agent"));

  const owners = read().replace("One light.", "Two lights.");
  fs.writeFileSync(file, owners);
  const refused = await writeAfterYes("Something else.");
  assert.deepEqual([refused.isError, /owner changed the script/.test(refused.text), read()], [true, true, owners]);
  nextTurn.end("Shorter now.");
  const done = (await until((all) => all[1].state === "done"))[1];
  assert.deepEqual([done.change?.title, done.change?.blocked], ["The script", ["the script"]]);
  assert.match((await post(`work/${work.id}/undo`)).body.error, /Nothing was taken back[^]*the script/);
  assert.equal(read(), owners);
});

test("a script goes back with one press, and not when the owner changed it since", async (t) => {
  const filmId = "words-owner", { folder, give, until, post, turns } = await teamDesk(t, filmId);
  const file = path.join(folder, "script.md"), before = scriptOf("The sea."), owners = scriptOf("A wild sea.");
  fs.writeFileSync(file, before);
  const first = await give("script", "longer");
  await first.call("aideos_find_in_file", { filmId, path: "script.md" });
  await first.call("aideos_ask_owner", { filmId, question: "Make it longer?" });
  first.turn.end("Asked.");
  await until((all) => all[0].state === "needs_you");
  await post(`work/${first.work.id}/answer`, { text: "Yes." });
  await until((all) => all[0].state === "working");
  const afterYes = turns[turns.length - 1];
  assert.equal((await afterYes.call("aideos_write_script", { filmId, content: scriptOf("The sea is wide.") })).isError, false);
  afterYes.end("Written.");
  await until((all) => all[0].state === "done");
  assert.equal((await post(`work/${first.work.id}/undo`)).status, 200);
  assert.equal(fs.readFileSync(file, "utf8"), before);

  fs.rmSync(file);
  const { work, turn, call } = await give("script", "write it");
  assert.match((await call("aideos_write_script", { filmId, content: scriptOf("A calm sea.") })).text, /Written: 1 spoken line\./, "without a script there is nothing to read first");
  turn.end("Written.");
  await until((all) => all[1].state === "done");
  fs.writeFileSync(file, owners);
  assert.match((await post(`work/${work.id}/undo`)).body.error, /Nothing was taken back[^]*the script/);
  assert.equal(fs.readFileSync(file, "utf8"), owners);
});

test("once the voice says the new words, the script stays with them; a drawing of the same wish still goes back", async (t) => {
  const filmId = "words-voiced", { folder, give, giveFor, giveScript, until, post, runner } = await desk(t, filmId);
  const lines = readStoredFilm(filmId)!.film.shots.map((shot) => shot.scriptText!), script = path.join(folder, "script.md"), drawing = path.join(folder, "visuals/query.svg");
  const drawn = fs.readFileSync(drawing, "utf8");
  const lead = await give(undefined, "write it, then draw"), job = await giveScript(lead);
  assert.equal((await job.call("aideos_write_script", { filmId, content: scriptOf(...lines) })).isError, false);
  job.end("Written.");
  const [asks, words] = await until((all) => all[0].state === "needs_you");
  speak(filmId, folder);
  assert.equal((await post(`work/${lead.work.id}/answer`, { done: true, scriptRev: asks.script!.rev })).status, 200);
  await until((all) => all[0].state === "working");
  const { work: { id }, call: draw } = await giveFor(lead, "pictures", "draw");
  assert.equal((await draw("aideos_change_file", { filmId, path: "visuals/query.svg", changes: [{ old: "</svg>", new: "<!-- new --></svg>" }] })).isError, false);
  runner.stopAll(filmId);
  await runner.whenIdle();

  const { rev } = readStoredFilm(filmId)!, spoken = fs.readFileSync(script, "utf8");
  for (const work of [words.id, lead.work.id]) assert.match((await post(`work/${work}/undo`)).body.error, /^Nothing was taken back: the voice already says the new words of the script\.$/);
  assert.deepEqual([fs.readFileSync(script, "utf8"), readStoredFilm(filmId)!.rev], [spoken, rev]);
  assert.match(fs.readFileSync(drawing, "utf8"), /new/);
  assert.equal((await post(`work/${id}/undo`)).status, 200);
  assert.deepEqual([fs.readFileSync(drawing, "utf8"), fs.readFileSync(script, "utf8")], [drawn, spoken]);
});

test("new words, a voice and a cut: the wish that wrote the words is refused for its voice alone, and its artwork still goes back to the right words", async (t) => {
  // The owner allows the stand-in voice.
  const allowed = process.env[OTHER_VOICE_OVERRIDE_ENV];
  t.after(() => { if (allowed === undefined) delete process.env[OTHER_VOICE_OVERRIDE_ENV]; else process.env[OTHER_VOICE_OVERRIDE_ENV] = allowed; });
  process.env[OTHER_VOICE_OVERRIDE_ENV] = "1";
  const { film: filmId } = designedFilm(t), stored = () => readStoredFilm(filmId)!;
  const { voiceover: _voice, ...silent } = stored().film;
  writeFilm(filmId, silent, { owner: false, baseRev: stored().rev });
  const { folder, give, giveFor, giveScript, until, post, runner } = await desk(t, filmId), script = path.join(folder, "script.md"), design = path.join(folder, "design/design.json");
  const lead = await give(undefined, "write it, then come closer"), job = await giveScript(lead);
  assert.equal((await job.call("aideos_write_script", { filmId, content: scriptOf(...silent.shots.map((shot) => shot.scriptText!)) })).isError, false);
  job.end("Written.");
  const [asks] = await until((all) => all[0].state === "needs_you");
  speak(filmId, folder);
  assert.equal((await post(`work/${lead.work.id}/answer`, { done: true, scriptRev: asks.script!.rev })).status, 200);
  await until((all) => all[0].state === "working");
  const spoken = stored().film;

  const { work: { id }, call } = await giveFor(lead, "flow", "come closer"), closer = JSON.parse(fs.readFileSync(design, "utf8")) as { camera: Array<{ zoom?: number }> };
  closer.camera[2].zoom = 1.06;
  assert.equal((await call("aideos_write_file", { filmId, path: "design/design.json", content: JSON.stringify(closer, null, 2) })).isError, false);
  assert.match((await call("aideos_design_build", { filmId })).text, /PASS/);
  runner.stopAll(filmId);
  await runner.whenIdle();

  // Takes two seconds out, as the Studio does.
  const cut = (from: Film) => convertLayeredFilmToFilm(applyEditProgram(convertFilmToLayeredFilm(from), editProgramSchema.parse([{ op: "trim_range", fromSec: 9, toSec: 11 }])).film, from);
  writeFilm(filmId, cut(stored().film), { owner: true, baseRev: stored().rev });
  const owners = stored(), words = fs.readFileSync(script, "utf8");
  assert.notEqual(JSON.stringify(owners.film.shots), JSON.stringify(spoken.shots));
  assert.equal((await post(`work/${lead.work.id}/undo`)).body.error, "Nothing was taken back: the voice already says the new words of the script.");
  assert.deepEqual([stored().rev, fs.readFileSync(script, "utf8")], [owners.rev, words]);

  assert.equal((await post(`work/${id}/undo`)).status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(stored().film.scene)), JSON.parse(JSON.stringify(cut(spoken).scene)));
  assert.deepEqual([stored().film.shots.map(({ dur }) => dur), fs.readFileSync(script, "utf8")], [owners.film.shots.map(({ dur }) => dur), words]);
});

test("a film with a voice: its words are only offered in the chat, and the film stays as it is until the owner decides", async (t) => {
  const filmId = "words-spoken", { folder, give, giveScript, until } = await desk(t, filmId);
  const [line] = speak(filmId, folder);
  const { rev } = readStoredFilm(filmId)!, script = fs.readFileSync(path.join(folder, "script.md"), "utf8");
  const { work, turn, call } = await give("script", "clearer");
  await call("aideos_read_file", { filmId, path: "script.md" });
  assert.match((await call("aideos_write_script", { filmId, content: scriptOf("Other words.") })).text, /has a voice already/);
  for (const newLine of ["A small scene film: one stage.", "A tiny film on one stage."]) {
    const offered = await call("aideos_change_spoken_line", { filmId, line, newLine });
    assert.equal(offered.isError, false, offered.text);
  }
  const { messages } = viewChat(filmId);
  assert.deepEqual(messages.map(({ team, state, spoken }) => [team, state, spoken?.state, spoken?.before, spoken?.after]), [[work.id, "answered", "offered", line, "A tiny film on one stage."]], "a better offer takes the place of the first");
  assert.deepEqual([readStoredFilm(filmId)!.rev, fs.readFileSync(path.join(folder, "script.md"), "utf8")], [rev, script]);
  turn.end("One line is offered.");
  assert.equal((await until((all) => all[0].state === "done"))[0].change, undefined);
  assert.throws(() => resendMessage(filmId, messages[0].id, { chatAgent: () => ({ agent: "claude" }), hasAsyncDecide: () => false } as unknown as Parameters<typeof resendMessage>[2]), /cannot be sent again/);
  leaveLine(filmId, messages[0].id);
  assert.equal(viewChat(filmId).messages[0].spoken?.state, "left", "the chat's own button decides");

  // The Lead stops after the script, and says that the film is spoken already.
  const lead = await give(undefined, "clearer"), job = await giveScript(lead);
  job.end("Offered.");
  const [, asks] = await until((all) => all[1].state === "needs_you");
  assert.match(asks.question!, /New words wait in the chat/);
  assert.deepEqual([asks.script?.needs, asks.script?.spoken, asks.script?.hasDesign], ["nothing", true, true]);
});

test("after the script the yes belongs to the words the owner read, and counts only when the voice says them", async (t) => {
  const filmId = "words-yes", { folder, give, giveScript, until, post, runner, turns } = await desk(t, filmId);
  const stored = readStoredFilm(filmId)!, lines = stored.film.shots.map((shot) => shot.scriptText!);
  const lead = await give(undefined, "write it"), job = await giveScript(lead);
  await job.call("aideos_write_script", { filmId, content: scriptOf(...lines) });
  job.end("Written.");
  const asked = async () => (await until((all) => all[0].state === "needs_you"))[0];
  const yes = (scriptRev?: string) => post(`work/${lead.work.id}/answer`, { done: true, scriptRev });
  const first = (await asked()).script!;
  assert.deepEqual([first.needs, first.spoken], ["voice", false]);
  assert.match((await yes(first.rev)).body.error, /no voice yet/);

  // Something said in words is no yes: the Lead may change the script, not go on.
  await post(`work/${lead.work.id}/answer`, { text: "Why so short?" });
  await until((all) => all[0].state === "working");
  assert.match((await turns[2].call("aideos_give_job", { filmId, job: "pictures", what: "draw" })).text, /says yes to it with a button/);
  turns[2].end("Because it is a short film.");
  assert.deepEqual([(await asked()).script, (await asked()).result], [first, "Because it is a short film."]);

  // The page made the voice for these words: only the yes is asked for now.
  speak(filmId, folder);
  runner.reconsider(filmId);
  const [voiced] = await until((all) => all[0].script?.needs === "nothing");
  assert.deepEqual([voiced.script?.rev, voiced.question], [first.rev, "The script is ready. Shall the team go on with it, or what should change?"]);

  // But the words are other ones by the time of the yes.
  const file = path.join(folder, "script.md");
  fs.writeFileSync(file, scriptOf("Other words.", ...lines.slice(1)));
  const refused = await yes(first.rev);
  assert.deepEqual([refused.status, /changed since you read them/.test(refused.body.error)], [409, true]);
  const second = (await until((all) => all[0].script?.rev !== first.rev))[0].script!;
  assert.deepEqual([second.needs, second.spoken], ["voice", false], "the question comes again as things stand");
  assert.deepEqual(second.lines, ["Other words."]);
  assert.match((await yes(second.rev)).body.error, /does not say this yet: "Other words\."/);
  fs.writeFileSync(file, scriptOf(...lines));
  assert.equal((await yes(first.rev)).status, 200);
  await until((all) => all[0].state === "working");
  assert.match(turns[3].prompt, /says yes/);
  assert.equal((await turns[3].call("aideos_give_job", { filmId, job: "pictures", what: "draw" })).isError, false);
});

test("a film for the owner's own voice asks for the lines to record, also when the owner wants no stop", async (t) => {
  const filmId = "words-own", { folder, store, give, giveScript, until, post } = await desk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });
  await store.save(filmId, { stops: { afterScript: false, beforeExport: true } });
  const lead = await give(undefined, "write it"), job = await giveScript(lead);
  await job.call("aideos_write_script", { filmId, content: scriptOf("I say this.", "And this.") });
  job.end("Written.");
  const [asks] = await until((all) => all[0].state === "needs_you");
  assert.match(asks.question!, /please record these lines/);
  assert.deepEqual([asks.script!.needs, asks.script!.lines, asks.script!.hasDesign], ["recording", ["I say this.", "And this."], false]);
  speak(filmId, folder);
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf("I say this.", "And this."));
  assert.match((await post(`work/${lead.work.id}/answer`, { done: true, scriptRev: asks.script!.rev })).body.error, /recording does not say this yet: "I say this\.", "And this\."/, "a computer voice is no answer");
});

// Keeps made-up lines as a finished recording of the Voice Booth; returns how its words are heard; a line cut out of it is not heard a second time.
function recordTake(folder: string, takeId: string, at: string, ...lines: string[]) {
  let clock = 0.3;
  const words = lines.flatMap((line) => {
    const said = line.split(" ").map((word, i) => ({ word, start: clock + i * 0.5, end: clock + i * 0.5 + 0.45 }));
    clock = said[said.length - 1].end + 0.6;
    return said;
  });
  const dir = path.join(folder, "voice-booth", "takes", takeId), master = path.join(dir, "master.wav");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(master, voiceWav(clock));
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording", createdAt: at, metrics: { masterDurationSec: clock } }));
  fs.writeFileSync(path.join(dir, "words.json"), JSON.stringify({ masterSha256: sha256File(master), words }));
  return (file: string) => (file === master ? words : undefined);
}

test("the Lead sees the owner's recordings, offers them in the conversation, and taking one is the yes, also where the owner said a line differently (first film, 27 December 2026)", async (t) => {
  const filmId = "words-recorded", { folder, runner, give, giveScript, until, post, turns } = await desk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });
  const script = ["The harbour is quiet before the boats come in.", "A keeper climbs the tower and lights the old lamp.", "Every ship out there can read that light.", "By morning the lamp is cold and nobody remembers it."];
  const lead = await give(undefined, "write it"), job = await giveScript(lead);
  await job.call("aideos_write_script", { filmId, content: scriptOf(...script) });
  job.end("Written.");
  const [asks] = await until((all) => all[0].state === "needs_you");
  assert.equal(asks.script!.takes, undefined);

  // He repeats himself in the second line and leaves a part of the last one out.
  const said = [script[0], "A keeper climbs the tower, climbs the tower and lights the old lamp.", script[2], "By morning the lamp is cold."];
  const earlier = "long-20261227T180000Z-aaaaaa", newest = "long-20261227T181500Z-bbbbbb";
  recordTake(folder, earlier, "2026-12-27T18:00:00.000Z", ...script.slice(0, 2));
  const align = recordTake(folder, newest, "2026-12-27T18:15:00.000Z", ...said);
  runner.reconsider(filmId);
  const [offers] = await until((all) => all[0].script?.takes !== undefined);
  assert.deepEqual(offers.script!.takes!.map(({ id }) => id), [newest, earlier], "the newest first");
  assert.match(offers.question!, /You have recorded this film/);

  // An unrelated question while recordings exist: the Lead reads recordingsNote, and whatever it asks, the recordings stay in the conversation.
  await post(`work/${lead.work.id}/answer`, { text: "Can we keep the ending quiet?" });
  await until((all) => all[0].state === "working");
  const turn = turns[turns.length - 1];
  assert.match(turn.prompt, /keep the ending quiet[\s\S]*recorded this film already[\s\S]*begins "The harbour is quiet[\s\S]*Never ask them to record again/);
  await turn.call("aideos_ask_owner", { filmId, question: "Where is it?" });
  turn.end("Asked.");
  const [still] = await until((all) => all[0].state === "needs_you");
  assert.deepEqual([still.script?.takes?.length, still.result], [2, "Where is it?"]);

  // What he said twice never becomes the script (28 December 2026); what he left out does.
  const wanted = [{ line: 4, written: script[3], said: said[3] }];
  assert.deepEqual((await whatWasSaid({ filmId, takeId: newest, align })).said, wanted);
  assert.equal(runner.recorded(filmId), false, "nothing was taken yet");
  const taken = await attachVoiceBoothTake({ filmId, takeId: newest, align, asSpoken: true });
  assert.deepEqual([taken.captions.status, taken.said], ["retimed", wanted]);
  assert.equal(runner.recorded(filmId), true);
  await until((all) => all[0].state === "working");
  assert.match(turns[turns.length - 1].prompt, /says yes/);
  assert.doesNotMatch(turns[turns.length - 1].prompt, /recorded this film already/);
  const { film } = readStoredFilm(filmId)!;
  assert.deepEqual(film.shots.map(({ scriptText }) => scriptText), [script[0], script[1], script[2], said[3]], "the scenes say what the owner said, once");
  assert.ok(film.voiceover?.src);
});

test("a Studio that was started again shows the recordings that wait at once, and taking one lets the team go on (first film, 28 December 2026)", async (t) => {
  const filmId = "words-restarted", { folder, give, giveScript, until, turns, make } = await desk(t, filmId);
  const stored = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...stored.film, scene: undefined, production: { ...stored.film.production, narrator: "owner" } }, { owner: true, baseRev: stored.rev });
  const script = ["The harbour is quiet before the boats come in.", "A keeper climbs the tower and lights the old lamp.", "Every ship out there can read that light."], takeId = "long-20261227T181500Z-bbbbbb";
  const lead = await give(undefined, "a film about a lighthouse"), job = await giveScript(lead);
  await job.call("aideos_write_script", { filmId, content: scriptOf(...script) });
  job.end("Written.");
  await until((all) => all[0].state === "needs_you");
  assert.equal(make().list(filmId)[0].state, "stopped", "without a recording there is nothing to ask again");
  const align = recordTake(folder, takeId, "2026-12-27T18:15:00.000Z", ...script);

  // The first look of the new Studio, and one after a Studio that only noted the stop.
  const stopped = JSON.parse(fs.readFileSync(path.join(folder, "work.json"), "utf8"));
  Object.assign(stopped[0], { state: "stopped", result: "The Studio was closed while this was not finished. What is in the film stays." });
  for (const saved of [null, stopped]) {
    if (saved) fs.writeFileSync(path.join(folder, "work.json"), JSON.stringify(saved));
    const [asks] = make().list(filmId);
    assert.deepEqual([asks.state, asks.script?.takes?.map(({ id }) => id), asks.result, asks.endedAt], ["needs_you", [takeId], undefined, undefined]);
    assert.match(asks.question!, /You have recorded this film/);
  }

  const again = make(), before = turns.length;
  again.list(filmId);
  await attachVoiceBoothTake({ filmId, takeId, align, asSpoken: true });
  assert.equal(again.recorded(filmId), true);
  for (let i = 0; turns.length === before && i < 400; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.match(turns[before].prompt, /a film about a lighthouse[^]*says yes/, "a maker that starts anew gets the whole order");
  again.stopAll(filmId);
  await again.whenIdle();
  // An owner who stopped the team is not asked again.
  assert.equal(make().list(filmId)[0].state, "stopped");
});

test("the words job corrects titles: a scene's in the script and the film's own (first film, 27 December 2026)", async (t) => {
  const filmId = "words-titles", { folder, give } = await teamDesk(t, filmId), file = path.join(folder, "script.md");
  fs.writeFileSync(file, scriptOf("The sea is calm.", "The light is on."));
  const { call } = await give("script", "better titles");
  await call("aideos_read_file", { filmId, path: "script.md" });
  const answer = await call("aideos_write_script", { filmId, content: fs.readFileSync(file, "utf8").replace("Scene 1", "Calm water"), title: "A calm sea" });
  assert.match(answer.text, /called "A calm sea" now/);
  assert.match(fs.readFileSync(file, "utf8"), /## Calm water/);
  assert.equal(readStoredFilm(filmId)!.film.title, "A calm sea");
});
