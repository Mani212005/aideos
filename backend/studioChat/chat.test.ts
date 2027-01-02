/**
 * File Description: Tests for the Studio's film chat as the owner asked for it: a message goes to Claude without a key, the panel says "changed" only for what is really in the film, one Undo takes a message's change back, follow-ups continue the conversation, an error loses nothing, and the agent can touch only this film. A stand-in claude does the agent's part through the real tools.
 * Inputs and outputs: a scratch copy of hello-scene, the real runner and MCP endpoint, a stand-in claude -> the film on disk and what the panel is told.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentRunner } from "../agentRun/runner";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { installFakeClaude } from "../testSupport/fakeClaude";
import { chatDesk as desk } from "../testSupport/chatDesk";
import { clearChat, resendMessage, sendComments, sendMessage, undoMessage, viewChat, putOffered } from "./chat";
import { describeChange } from "./changes";
import { addComment, closeComment, deleteComment, editComment, reopenComment } from "./comments";

test("a message reaches Claude without a choice or a key, changes the film, and is reported from the film", async (t) => {
  const { say, accent, calls, runner } = await desk(t);
  assert.equal(runner.status().chatAgent, "claude", "Claude Code answers by default when it is installed");
  assert.equal(runner.enqueue({ id: "design-1", eventType: "design_film", filmId: "any", prompt: "" }), false, "nothing but the chat starts it without the owner's choice");
  const message = await say("Please make it orange.\nThe second line stays too.");
  assert.equal(accent(), "#ff5500");
  assert.equal(message.state, "answered", String(message.error));
  assert.equal(message.answer, "The colour is orange now.");
  assert.equal(message.change?.title, "The colours");
  const [call] = calls();
  assert.match(call.prompt, /Please make it orange\.\nThe second line stays too\.$/);
  assert.match(call.prompt, /They are at 0:01 .* in scene 1 /);
  assert.equal(call.args[call.args.indexOf("--tools") + 1], "", "Claude gets no built-in tools");
  assert.equal(call.args[call.args.indexOf("--setting-sources") + 1], "", "the owner's own hooks and instructions stay out");
});

test("a message waits, and has not failed, while it is still decided who answers it", async (t) => {
  const { film } = await desk(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-chat-decide-"));
  installFakeClaude(path.join(root, "bin"));
  let decided = (): void => {};
  const decision = new Promise<{ agent: "claude" }>((resolve) => (decided = () => resolve({ agent: "claude" })));
  const runner = new AgentRunner(path.join(root, "agent.json"), { env: { PATH: path.join(root, "bin") }, tmpDir: root, decide: () => decision });
  runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 1 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  sendMessage(film, { id: "m-test-decide", text: "hello", pictures: [] }, runner);
  const seen = viewChat(film, runner).messages.slice(-1)[0];
  decided();
  await runner.whenIdle();
  assert.equal(seen.state, "waiting", String(seen.error));
  assert.equal(viewChat(film, runner).messages.slice(-1)[0].state, "answered");
});

test("an answer without a change never claims one", async (t) => {
  const { say } = await desk(t);
  const message = await say("Did you change anything?");
  assert.equal(message.state, "answered");
  assert.equal(message.change, undefined);
});

test("one Undo takes back everything a message changed, and later messages come first", async (t) => {
  const { film, say, accent } = await desk(t);
  const start = accent();
  const first = await say("make it orange");
  const second = await say("make it green, then blue");
  assert.equal(accent(), "#1155ff");
  assert.throws(() => undoMessage(film, first.id), /Undo the later change first/);
  undoMessage(film, second.id);
  assert.equal(accent(), "#ff5500", "both writes of the second message are gone");
  undoMessage(film, first.id);
  assert.equal(accent(), start);
  assert.throws(() => undoMessage(film, first.id), /nothing to undo/);
});

test("an Undo never takes away what the owner edited afterwards", async (t) => {
  const { film, say } = await desk(t);
  const message = await say("make it orange");
  const now = readStoredFilm(film)!;
  writeFilm(film, { ...now.film, title: "The owner's title" }, { owner: true, baseRev: now.rev });
  assert.throws(() => undoMessage(film, message.id), /changed again after this/);
  assert.equal(readStoredFilm(film)!.film.title, "The owner's title");
});

test("an Undo gives back the film file byte for byte, also one that no tool wrote", async (t) => {
  const { film, pkg, say } = await desk(t);
  const file = path.join(pkg, "film.json");
  // Written by hand: another layout, a number spelled out, defaults left out.
  const { captions: _captions, ...stored } = JSON.parse(fs.readFileSync(file, "utf8"));
  const byHand = `${JSON.stringify(stored, null, 1).replace(/"dur": (\d+)(,|\n)/, '"dur": $1.0$2')}\n\n`;
  fs.writeFileSync(file, byHand);
  const message = await say("make it orange");
  assert.notEqual(fs.readFileSync(file, "utf8"), byHand);
  undoMessage(film, message.id);
  assert.equal(fs.readFileSync(file, "utf8"), byHand);
});

for (const [when, text] of [["while Claude works", "make it orange, then look"], ["after Claude's last step", "make it orange, then stop"]]) {
  test(`what the owner edits ${when} is not called Claude's change, and Undo does not take it away`, async (t) => {
    const { film, pkg, bin, runner, last } = await desk(t);
    sendMessage(film, { id: "m-test-meanwhile", text, pictures: [] }, runner);
    // The stand-in goes on when it finds the file below.
    while (readStoredFilm(film)!.film.accent?.toLowerCase() !== "#ff5500") {
      await new Promise((done) => fs.watch(pkg).once("change", function (this: fs.FSWatcher) { this.close(); done(null); }));
    }
    const now = readStoredFilm(film)!;
    writeFilm(film, { ...now.film, title: "The owner's title" }, { owner: true, baseRev: now.rev });
    fs.writeFileSync(path.join(bin, "look-now"), "");
    await runner.whenIdle();
    assert.equal(last().change?.title, "The colours");
    assert.equal(readStoredFilm(film)!.film.title, "The owner's title");
    assert.throws(() => undoMessage(film, "m-test-meanwhile"), /changed again after this/);
  });
}

test("follow-ups continue the conversation, and one Claude has forgotten is told again", async (t) => {
  const { say, calls } = await desk(t);
  await say("the first message");
  await say("the second message");
  const [first, second] = calls();
  assert.equal(second.cwd, first.cwd, "Claude finds a session only in the folder it was made in");
  assert.ok(second.args.includes("--resume"));
  assert.doesNotMatch(second.prompt, /the first message/);

  fs.rmSync(path.join(first.cwd, "sessions.txt"));
  const third = await say("the third message");
  assert.equal(third.state, "answered", String(third.error));
  const retold = calls().slice(-1)[0];
  assert.ok(!retold.args.includes("--resume"));
  assert.match(retold.prompt, /OWNER: the first message[\s\S]*OWNER: the second message[\s\S]*THE OWNER WRITES\nthe third message$/);
});

test("the agent of a chat cannot touch another film", async (t) => {
  const { say } = await desk(t);
  const message = await say("touch another film");
  assert.match(message.answer ?? "", /may not touch \\?"another-film/);
});

test("no tool of a chat reaches another film, whichever argument names it", async (t) => {
  const [open, other] = [await desk(t), await desk(t)];
  const url = `${open.runner.mcpUrl()!}?film=${open.film}`;
  const call = async (method: string, params: object) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    return { status: res.status, body: await res.text() };
  };
  const everyFile = () => fs.readdirSync(other.pkg, { recursive: true, encoding: "utf8" }).sort().map((name) => {
    const file = path.join(other.pkg, name);
    return fs.statSync(file).isFile() ? `${name} ${fs.readFileSync(file, "base64")}` : name;
  });
  const before = everyFile();
  const { rev } = readStoredFilm(other.film)!;
  const rest = { rev, request: "make it red", plan: "Red.", ops: [{ op: "set_accent", hex: "#ff0000" }], path: "visuals/nodes.svg", content: "<svg/>", changes: [{ old: 'id="node-a"', new: 'id="node-z"' }], atSec: [1], answers: ["Yes"], samples: [] };

  const { tools } = (JSON.parse((await call("tools/list", {})).body) as { result: { tools: Array<{ name: string }> } }).result;
  assert.ok(tools.length > 10);
  for (const { name } of tools) {
    for (const films of [
      { filmId: open.film, slug: other.film },
      { filmId: other.film, slug: open.film },
      { filmId: open.film, slug: open.film, film: other.film },
      { slug: other.film },
      { filmId: other.film },
      { filmId: [other.film], slug: open.film },
      {},
    ]) {
      const { status, body } = await call("tools/call", { name, arguments: { ...rest, ...films } });
      assert.equal(status, 403, `${name} with ${JSON.stringify(films)} was let through: ${body.slice(0, 200)}`);
    }
  }
  assert.deepEqual(everyFile(), before, "the other film is as it was");
  assert.equal((await call("tools/call", { name: "aideos_edit_context", arguments: { slug: open.film } })).status, 200, "its own film stays within reach");
});

test("drawing changes apply immediately, undo cleanly, and leave the film file untouched", async (t) => {
  const { film, pkg, say } = await desk(t);
  const stored = readStoredFilm(film)!;
  writeFilm(film, { ...stored.film, production: { ...stored.film.production, chapterRail: "off" } }, { owner: true, baseRev: stored.rev });
  const barIs = () => readStoredFilm(film)!.film.production?.chapterRail;
  const filmFile = path.join(pkg, "film.json");
  const before = fs.readFileSync(filmFile, "utf8");

  const drawing = path.join(pkg, "visuals/nodes.svg");
  const drawn = fs.readFileSync(drawing, "utf8");
  const bigger = await say("make the dots bigger");
  assert.match(fs.readFileSync(drawing, "utf8"), /id="node-a" cx="-180" cy="0" r="40"/);
  assert.ok(bigger.change, "the changed drawing is a change of the film");
  assert.equal(fs.readFileSync(filmFile, "utf8"), before);
  const broken = await say("break the drawing");
  assert.match(broken.answer ?? "", /does not work with this drawing/, "a part that a movement holds on to cannot go");
  const second = await say("make the dots bigger, the other one");
  assert.throws(() => undoMessage(film, bigger.id), /Undo the later change first/, "undoing the first drawing change would take the second with it");
  undoMessage(film, second.id);
  undoMessage(film, bigger.id);
  assert.equal(fs.readFileSync(drawing, "utf8"), drawn);
  assert.equal(fs.readFileSync(filmFile, "utf8"), before, "an Undo of a drawing leaves the film's own file alone");

  const orange = await say("make it orange");
  assert.equal(orange.change?.title, "The colours");
  assert.equal(barIs(), "off");
  undoMessage(film, orange.id);
  assert.equal(barIs(), "off");
});

test("a question comes back with answers to choose from", async (t) => {
  const { say } = await desk(t);
  const message = await say("ask me");
  assert.equal(message.answer, "Which colour do you want?");
  assert.deepEqual(message.choices, ["Make it orange", "Leave it"]);
});

test("a failed message says what to do, keeps the words, and can be sent again; a stopped one stops", async (t) => {
  const { film, runner, say, last, calls } = await desk(t);
  const failed = await say("sign in problem");
  assert.equal(calls().length, 1);
  assert.equal(failed.state, "failed");
  assert.match(failed.error ?? "", /logged in/);
  assert.equal(failed.text, "sign in problem");
  resendMessage(film, failed.id, runner);
  await runner.whenIdle();
  assert.equal(viewChat(film, runner).messages.length, 1, "sending again does not double the message");
  assert.equal(calls().length, 2, "the agent got the message a second time");

  sendMessage(film, { id: "m-test-wait-1", text: "wait", pictures: [] }, runner);
  sendMessage(film, { id: "m-test-wait-2", text: "make it orange", pictures: [] }, runner);
  assert.equal(last().state, "waiting", "the next message waits its turn");
  assert.equal(runner.cancel("m-test-wait-2"), true);
  assert.equal(runner.cancel("m-test-wait-1"), true);
  await runner.whenIdle();
  assert.deepEqual(viewChat(film, runner).messages.slice(1).map((message) => message.state), ["stopped", "stopped"]);
});

const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("comments on the film go to Claude with their moment, spot and still, are done when the film changed, and open again after Undo", async (t) => {
  const { film, pkg, runner, calls } = await desk(t);
  const comments = () => viewChat(film, runner).comments;
  const states = () => comments().map(({ number, state }) => [number, state]);
  addComment(film, { id: "c-second", text: "This one too", atSec: 4, format: "reel", spot: { kind: "point", x: 0.75, y: 0.2 } });
  addComment(film, { id: "c-first1", text: "make the dots bigger", atSec: 1, format: "long", spot: { kind: "point", x: 0.25, y: 0.5 }, picture: PIXEL });
  addComment(film, { id: "c-first1", text: "make the dots bigger", atSec: 1, format: "long", spot: { kind: "point", x: 0.25, y: 0.5 }, picture: PIXEL });
  assert.deepEqual(states(), [[1, "open"], [2, "open"]], "a repeated request places a comment once");
  assert.deepEqual(comments()[1].scene, { id: readStoredFilm(film)!.film.shots[0].id, number: 1, atSec: 1 });

  sendComments(film, "m-comments-1", ["c-second", "c-first1"], runner);
  assert.deepEqual(states(), [[1, "sent"], [2, "sent"]]);
  assert.throws(() => sendComments(film, "m-comments-2", ["c-first1"], runner), /not open/);
  assert.throws(() => deleteComment(film, "c-first1", viewChat(film, runner).messages), /with Claude/);
  await runner.whenIdle();
  const { prompt } = calls()[0];
  assert.match(prompt, /COMMENT 2 is at 0:01 \(second 1\.00, frame \d+\) of the wide \(16:9\) film, in scene 1[^]*25% from the left and 50% from the top[^]*COMMENT 1 is at 0:04 [^]*tall \(9:16\)[^]*75% from the left and 20% from the top/);
  assert.match(prompt, /THE OWNER WRITES\nComment 2 at 0:01: make the dots bigger\nComment 1 at 0:04: This one too$/);
  const [message] = viewChat(film, runner).messages;
  assert.equal(message.state, "answered", String(message.error));
  assert.deepEqual(message.pictures.map(({ kind, comment }) => [kind, comment]), [["moment", 2]]);
  assert.deepEqual(states(), [[1, "open"], [2, "done"]], "the dots are in the first scene only, so the comment on the second one is not done");
  undoMessage(film, message.id);
  assert.deepEqual(states(), [[1, "open"], [2, "open"]], "the film is as before, so nothing is done");

  // The still stays with the message that was sent when its comment goes.
  deleteComment(film, "c-first1", viewChat(film, runner).messages);
  assert.deepEqual(fs.readdirSync(path.join(pkg, "comments/pictures")), []);
  assert.ok(fs.existsSync(path.join(pkg, "chat/pictures", message.pictures[0].file)));
});

test("a comment between two changed scenes stays open, and one change without a moment closes none of several", async (t) => {
  const { film, runner } = await desk(t);
  const stored = readStoredFilm(film)!.film;
  const ends = { ...stored, shots: stored.shots.map((shot, i) => (i === 1 ? shot : { ...shot, scriptText: `${shot.scriptText ?? ""} now` })) };
  assert.deepEqual(describeChange(stored, ends)?.stretches, [{ fromSec: 0, toSec: 3 }, { fromSec: 6.5, toSec: 10 }]);
  const longer = { ...stored, shots: stored.shots.map((shot, i) => (i === 0 ? { ...shot, dur: shot.dur + 1 } : shot)) };
  assert.deepEqual(describeChange(stored, longer)?.stretches, [{ fromSec: 0, toSec: 3 }], "scenes that only moved along did not change");
  for (const [id, atSec] of [["c-orange1", 1], ["c-orange2", 4]] as const) addComment(film, { id, text: "make it orange", atSec, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 } });
  sendComments(film, "m-orange-both", ["c-orange1", "c-orange2"], runner);
  await runner.whenIdle();
  assert.deepEqual(viewChat(film, runner).comments.map(({ state }) => state), ["open", "open"]);
  closeComment(film, "c-orange1", viewChat(film, runner).messages);
  assert.deepEqual(viewChat(film, runner).comments.map(({ state }) => state), ["done", "open"]);
});

test("of two comments at the same moment only the one Claude says it carried out is done", async (t) => {
  const { film, runner } = await desk(t);
  for (const [id, text] of [["c-dots-01", "make the dots bigger"], ["c-beside1", "Something else here"]] as const) addComment(film, { id, text, atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 } });
  sendComments(film, "m-same-moment", ["c-dots-01", "c-beside1"], runner);
  await runner.whenIdle();
  assert.deepEqual(viewChat(film, runner).comments.map(({ state }) => state), ["done", "open"]);
});

test("a comment without a change stays open, a done one can be opened again, and a new conversation keeps them all", async (t) => {
  const { film, runner } = await desk(t);
  const states = () => viewChat(film, runner).comments.map(({ state }) => state);
  const place = (id: string, text: string) => addComment(film, { id, text, atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 } });
  place("c-orange", "make the dots bigger");
  place("c-nothing", "just saying");
  sendComments(film, "m-nothing-1", ["c-nothing"], runner);
  await runner.whenIdle();
  sendComments(film, "m-orange-1", ["c-orange"], runner);
  await runner.whenIdle();
  assert.deepEqual(states(), ["done", "open"]);
  clearChat(film);
  assert.deepEqual([viewChat(film, runner).messages.length, states()], [0, ["done", "open"]]);
  reopenComment(film, "c-orange", []);
  assert.deepEqual(states(), ["open", "open"]);
  editComment(film, "c-nothing", "just saying more", []);
  assert.equal(viewChat(film, runner).comments[1].text, "just saying more");
});

test("a comment sent alone stays open when only the colour of the whole film changed", async (t) => {
  const { film, runner } = await desk(t);
  addComment(film, { id: "c-alone-1", text: "make it orange", atSec: 2, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 } });
  sendComments(film, "m-alone-1", ["c-alone-1"], runner);
  await runner.whenIdle();
  const { messages: [message], comments } = viewChat(film, runner);
  assert.deepEqual([message.change?.stretches, message.carriedOut, comments[0].state], [[], [1], "open"]);
});

test("a comment sent alone stays open when the film had changed before it was sent", async (t) => {
  const { film, runner } = await desk(t);
  addComment(film, { id: "c-moved-1", text: "make the dots bigger", atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 } });
  const { film: now, rev } = readStoredFilm(film)!;
  writeFilm(film, { ...now, shots: now.shots.map((shot, i) => (i === 0 ? { ...shot, dur: shot.dur + 10 / now.fps } : shot)) }, { owner: true, baseRev: rev });
  sendComments(film, "m-moved-1", ["c-moved-1"], runner);
  await runner.whenIdle();
  const after = viewChat(film, runner);
  assert.ok(after.messages[0].change?.stretches?.length);
  assert.deepEqual([after.messages[0].comments?.[0].filmChanged, after.messages[0].carriedOut, after.comments[0].state], [true, [1], "open"]);
});

test("comments that cannot be read leave the chat open and their file as it is", async (t) => {
  const { film, pkg, runner, say } = await desk(t);
  addComment(film, { id: "c-kept-01", text: "bigger", atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 }, picture: PIXEL });
  const file = path.join(pkg, "comments/comments.json"), stills = fs.readdirSync(path.join(pkg, "comments/pictures"));
  const good = JSON.parse(fs.readFileSync(file, "utf8"));
  const newer = { ...good, comments: [{ ...good.comments[0], spot: { kind: "area", points: [] } }] };
  for (const broken of ["{ not json", JSON.stringify({ ...good, version: 2 }), JSON.stringify({ version: 1, comments: [null] }), JSON.stringify(newer)]) {
    fs.writeFileSync(file, broken);
    const view = viewChat(film, runner);
    assert.deepEqual(view.comments, []);
    assert.match(view.commentsUnreadable ?? "", /comments cannot be read/);
    const refused = { name: "Error", status: 409, message: /comments cannot be read/ };
    assert.throws(() => addComment(film, { id: "c-other-1", text: "more", atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 }, picture: PIXEL }), refused);
    assert.throws(() => deleteComment(film, "c-kept-01", []), refused);
    assert.throws(() => sendComments(film, "m-broken-1", ["c-kept-01"], runner), refused);
    assert.equal((await say("just saying")).state, "answered");
    clearChat(film);
    assert.equal(viewChat(film, runner).messages.length, 0);
    assert.equal(fs.readFileSync(file, "utf8"), broken);
    assert.deepEqual(fs.readdirSync(path.join(pkg, "comments/pictures")), stills);
  }
});

test("a still that is empty, not the picture it claims to be, or over 10 MB is refused and nothing is kept", async (t) => {
  const { film, pkg, runner } = await desk(t);
  const png = Buffer.from(PIXEL.split(",")[1], "base64");
  const asUrl = (type: string, bytes: Buffer) => `data:image/${type};base64,${bytes.toString("base64")}`;
  const place = (picture: string) => addComment(film, { id: "c-still-1", text: "bigger", atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 }, picture });
  for (const picture of ["", "data:image/png;base64,", "data:image/png;base64,=", asUrl("jpeg", png), asUrl("webp", png), asUrl("png", Buffer.from("just some words"))]) {
    assert.throws(() => place(picture), { status: 400, message: /not a picture/ }, picture.slice(0, 40));
  }
  assert.throws(() => place(asUrl("png", Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]))), { status: 413, message: /10 MB/ });
  assert.deepEqual([viewChat(film, runner).comments, fs.existsSync(path.join(pkg, "comments"))], [[], false]);
  place(PIXEL);
  assert.equal(viewChat(film, runner).comments.length, 1);
});

test("a comment says so when the film was cut before its moment, and Claude is told", async (t) => {
  const { film, runner, calls } = await desk(t);
  const { film: before, rev } = readStoredFilm(film)!;
  const fps = before.fps, first = before.shots[0];
  addComment(film, { id: "c-early1", text: "bigger", atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 } });
  writeFilm(film, { ...before, accent: "#123456" }, { owner: true, baseRev: rev });
  assert.equal(viewChat(film, runner).comments[0].filmChanged, undefined, "another colour moves no moment");
  const stored = readStoredFilm(film)!;
  writeFilm(film, { ...stored.film, shots: [{ ...first, dur: first.dur + 10 / fps }, ...stored.film.shots.slice(1)] }, { owner: true, baseRev: stored.rev });
  assert.equal(viewChat(film, runner).comments[0].filmChanged, true);
  sendComments(film, "m-changed-1", ["c-early1"], runner);
  await runner.whenIdle();
  assert.match(calls()[0].prompt, /The film has changed since this comment was placed[^]*1\.00 seconds into what was scene 1/);
});

const NEW_SCRIPT = "[NARRATION]\nThe sky is not blue by itself.\n\n[NARRATION]\nSunlight scatters in the air.";
const tools = (...steps: Array<[string, unknown]>) => `use the tools ${JSON.stringify(steps)}`;
const read: [string, unknown] = ["aideos_read_file", { path: "script.md" }];
const write: [string, unknown] = ["aideos_write_script", { content: NEW_SCRIPT, part: "full" }];
const writeShort = (content = NEW_SCRIPT): [string, unknown] => ["aideos_write_script", { content, part: "short" }];
const ownWords = "[NARRATION]\nMy own first line.\n";

test("the chat puts a whole script into a film without a voice, and one Undo takes it back", async (t) => {
  const { film, pkg, say } = await desk(t);
  const file = path.join(pkg, "script.md");
  const message = await say(tools(write));
  assert.match(fs.readFileSync(file, "utf8"), /Sunlight scatters in the air\./);
  assert.deepEqual([message.change?.title, message.change?.script], ["The script", "only"]);
  undoMessage(film, message.id);
  assert.equal(fs.existsSync(file), false, "the film had no script file before");
});

test("the owner's saved script is never replaced without their yes", async (t) => {
  const { pkg, say } = await desk(t);
  const file = path.join(pkg, "script.md");
  fs.writeFileSync(file, ownWords);
  const unread = await say(tools(write));
  assert.match(unread.answer ?? "", /read script\.md first/);
  const unasked = await say(tools(read, write));
  assert.match(unasked.answer ?? "", /holds the owner's own saved words/);
  assert.equal(fs.readFileSync(file, "utf8"), ownWords);
  assert.equal(unasked.change, undefined);
  await say(tools(read, write, ["aideos_ask_owner", { answers: ["Yes, replace my words", "No"] }]));
  const yes = await say(tools(read, write));
  assert.match(yes.answer ?? "", /Written: 2 spoken lines/);
});

test("a save of the owner between reading and writing is refused, and an Undo keeps what they changed later", async (t) => {
  const { film, pkg, bin, runner, say, last } = await desk(t);
  const file = path.join(pkg, "script.md");
  fs.writeFileSync(file, "[NARRATION]\nThe first line.\n");
  sendMessage(film, { id: "m-test-stale", text: tools(read, ["wait for", "saved"], write), pictures: [] }, runner);
  while (!fs.existsSync(path.join(bin, "waiting-for-saved"))) await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(file, ownWords);
  fs.writeFileSync(path.join(bin, "saved"), "");
  await runner.whenIdle();
  assert.match(last().answer ?? "", /the owner changed the script since you read it/);
  assert.equal(fs.readFileSync(file, "utf8"), ownWords);

  fs.rmSync(file);
  fs.rmSync(path.join(pkg, "narration_log.json"), { force: true });
  const written = await say(tools(write));
  fs.writeFileSync(file, ownWords);
  assert.throws(() => undoMessage(film, written.id), /You changed the script after this/);
  assert.equal(fs.readFileSync(file, "utf8"), ownWords);
});

test("a film with a voice takes no new script from the chat", async (t) => {
  const { pkg, say } = await desk(t);
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), "a recording");
  const message = await say(tools(write));
  assert.match(message.answer ?? "", /has a voice already/);
  assert.equal(fs.existsSync(path.join(pkg, "script.md")), false);
});

test("on the empty Short tab the script goes into the Short, also when the full film has a voice, and one Undo takes it back", async (t) => {
  const { film, pkg, runner, calls, last } = await desk(t);
  const full = path.join(pkg, "script.md"), short = path.join(pkg, "reel", "script.md");
  fs.writeFileSync(full, ownWords);
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), "a recording");
  sendMessage(film, { id: "m-test-short", text: tools(writeShort()), moment: { atSec: 1, format: "long", script: "short" }, pictures: [] }, runner);
  await runner.whenIdle();
  assert.match(calls()[0].prompt, /Script page open, on the Short tab\.[^]*full film's script is written\. The Short's script is empty/);
  assert.match(fs.readFileSync(short, "utf8"), /Sunlight scatters in the air\./);
  assert.equal(fs.readFileSync(full, "utf8"), ownWords);
  assert.deepEqual([last().change?.title, last().change?.scriptParts], ["The Short's script", ["short"]]);
  undoMessage(film, "m-test-short");
  assert.equal(fs.existsSync(short), false);
  assert.equal(fs.readFileSync(full, "utf8"), ownWords);
});

test("a Short with a voice or the owner's words is left alone, and talk to the owner never becomes narration", async (t) => {
  const { pkg, say } = await desk(t);
  const short = path.join(pkg, "reel", "script.md");
  const chatter = await say(tools(writeShort(`[NARRATION]\nHere is the revised short script:\n\n${NEW_SCRIPT}`)));
  assert.match(chatter.answer ?? "", /is talk to the owner/);
  assert.equal(fs.existsSync(short), false);
  fs.mkdirSync(path.dirname(short), { recursive: true });
  fs.writeFileSync(short, ownWords);
  const unasked = await say(tools(["aideos_read_file", { path: "reel/script.md" }], writeShort()));
  assert.match(unasked.answer ?? "", /reel\/script\.md holds the owner's own saved words/);
  fs.writeFileSync(path.join(pkg, "reel", "voiceover.wav"), "a recording");
  const voiced = await say(tools(writeShort()));
  assert.match(voiced.answer ?? "", /the Short has a voice already/);
  assert.equal(fs.readFileSync(short, "utf8"), ownWords);
});

test("a script that was only shown is written by its button, exactly as shown, and one Undo takes it back", async (t) => {
  const { film, pkg, say, last } = await desk(t);
  for (const [part, file] of [["full", path.join(pkg, "script.md")], ["short", path.join(pkg, "reel", "script.md")]] as const) {
    const shown = await say(tools(["aideos_offer_script", { content: NEW_SCRIPT, part }]));
    assert.equal(fs.existsSync(file), false, "showing writes nothing");
    assert.deepEqual(shown.offered?.lines, ["The sky is not blue by itself.", "Sunlight scatters in the air."]);
    putOffered(film, shown.id);
    assert.equal(fs.readFileSync(file, "utf8"), shown.offered?.script);
    assert.deepEqual(last().change?.scriptParts, [part]);
    assert.throws(() => putOffered(film, shown.id), /in already/);
    undoMessage(film, last().id);
    assert.equal(fs.existsSync(file), false);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, ownWords);
    assert.throws(() => putOffered(film, shown.id), /changed since this was shown/);
    assert.equal(fs.readFileSync(file, "utf8"), ownWords);
    fs.rmSync(file);
  }
});

test("aideos_undo_step in a follow-up chat message reverts the agent's previous message byte for byte and refuses if the owner edited since", async (t) => {
  const { film, pkg, say, runner } = await desk(t);
  const file = path.join(pkg, "film.json");
  const before = fs.readFileSync(file, "utf8");

  const changed = await say("make it orange");
  assert.ok(changed.change, "first message changed the film");
  assert.notEqual(fs.readFileSync(file, "utf8"), before);

  // Follow-up message asks the agent to undo via aideos_undo_step: must revert the earlier message byte-for-byte.
  const undone = await say(tools(["aideos_undo_step", { slug: film }]));
  assert.equal(undone.state, "answered");
  assert.equal(fs.readFileSync(file, "utf8"), before, "film.json must match byte-for-byte after follow-up aideos_undo_step");
  const messagesAfter = viewChat(film, runner).messages;
  assert.equal(messagesAfter.find((m) => m.id === changed.id)?.change?.undone, true, "reverted message must be marked undone");
  assert.equal(undone.change, undefined, "a pure undo message must not create a second change card");
  assert.equal(undone.undid, true, "a pure undo message must be marked undid so the chat does not say 'The film did not change.'");

  // If the owner hand-edited film.json after the agent's change, follow-up aideos_undo_step must refuse cleanly without clobbering.
  await say("make it orange");
  const now = readStoredFilm(film)!;
  writeFilm(film, { ...now.film, title: "Owner hand edit" }, { owner: true, baseRev: now.rev });
  const refused = await say(tools(["aideos_undo_step", { slug: film }]));
  assert.match(refused.answer ?? "", /changed again after this|no earlier change/i);
  assert.equal(readStoredFilm(film)!.film.title, "Owner hand edit");
});
