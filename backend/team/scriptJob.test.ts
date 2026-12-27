/**
 * File Description: Tests for the words of a film in the hands of its team: a film nobody has spoken yet gets a new script that goes back with one press and never runs over what the owner wrote; a film with a voice gets offers in the chat and nothing else. Real tools over HTTP, a stand-in maker.
 * Inputs and outputs: script jobs on small films with and without a voice -> assertions on script.md, the chat, the work list and the answers.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readNarrationLog } from "../narrationLog";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { leaveLine, resendMessage, viewChat } from "../studioChat/chat";
import { voiceWav } from "../testSupport/designedFilm";
import { teamDesk } from "../testSupport/teamDesk";

// The words as a tagged script, one scene for each line.
const scriptOf = (...lines: string[]) => lines.map((line, i) => `## Scene ${i + 1}\n\n[NARRATION]\n${line}\n`).join("\n");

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

test("a film without a voice: the script job writes the words, never over the owner's, and they go back with one press", async (t) => {
  const filmId = "words-new", { folder, give, until, post } = await teamDesk(t, filmId);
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
  assert.equal(read(), first);
  assert.match((await write("A calm sea.", "A light.")).text, /Written: 2 spoken lines/);
  assert.match((await write("A calm sea.", "One light.")).text, /Written/, "its own writing is no reason to read again");
  assert.ok(readNarrationLog(folder)!.entries.every(({ source }) => source === "agent"));

  const owners = read().replace("One light.", "Two lights.");
  fs.writeFileSync(file, owners);
  const refused = await write("Something else.");
  assert.deepEqual([refused.isError, /owner changed the script/.test(refused.text), read()], [true, true, owners]);
  fs.writeFileSync(file, owners.replace("Two lights.", "One light."));
  turn.end("Shorter now.");
  const done = (await until((all) => all[1].state === "done"))[1];
  assert.equal(done.change?.title, "The script");
  assert.equal((await post(`work/${work.id}/undo`)).status, 200);
  assert.equal(read(), first);
});

test("Undo of a script the owner changed since takes nothing back and names the script", async (t) => {
  const filmId = "words-owner", { folder, give, until, post } = await teamDesk(t, filmId);
  const { work, turn, call } = await give("script", "write it");
  assert.match((await call("aideos_write_script", { filmId, content: scriptOf("A calm sea.") })).text, /Written: 1 spoken line\./, "without a script there is nothing to read first");
  turn.end("Written.");
  await until((all) => all[0].state === "done");
  const file = path.join(folder, "script.md"), owners = scriptOf("A wild sea.");
  fs.writeFileSync(file, owners);
  assert.match((await post(`work/${work.id}/undo`)).body.error, /Nothing was taken back[^]*the script/);
  assert.equal(fs.readFileSync(file, "utf8"), owners);
});

test("a film with a voice: its words are only offered in the chat, and the film stays as it is until the owner decides", async (t) => {
  const filmId = "words-spoken", { folder, give, until, runner, turns } = await teamDesk(t, filmId);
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

  // The Lead's question says where the new words wait.
  const lead = await give(undefined, "clearer");
  const { id } = await runner.give(lead.work.id, "script", "say it better");
  lead.turn.end("Given.");
  await until((all) => all.some((one) => one.id === id && one.state === "working"));
  turns.find(({ mcpUrl }) => mcpUrl.endsWith(id))!.end("Offered.");
  assert.match((await until((all) => all[1].state === "needs_you"))[1].question!, /New words wait in the chat/);
});
