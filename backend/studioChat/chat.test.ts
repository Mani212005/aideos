/**
 * File Description: Tests for the Studio's film chat as the owner asked for it: a message goes to Claude without a key, the panel says "changed" only for what is really in the film, one Undo takes a message's change back, follow-ups continue the conversation, an error loses nothing, and the agent can touch only this film. A stand-in claude does the agent's part through the real tools.
 * Inputs and outputs: a scratch copy of hello-scene, the real runner and MCP endpoint, a stand-in claude -> the film on disk and what the panel is told.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleMcpRequest } from "../agentRun/mcpRoute";
import { AgentRunner } from "../agentRun/runner";
import { FILMS_DIR, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { REPO_ROOT } from "../paths";
import { installFakeClaude } from "../testSupport/fakeClaude";
import { getVideosDir } from "../videoPackageLoader";
import { resendMessage, sendMessage, undoMessage, viewChat } from "./chat";
import type { ChatMessage } from "./types";

let made = 0;

// A scratch film, the runner with the stand-in on its PATH, and the real endpoint its tools reach.
async function desk(t: test.TestContext) {
  const film = `chat-film-${process.pid}-${++made}`;
  const pkg = path.join(getVideosDir(), film);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), pkg, { recursive: true });
  const filmFile = path.join(pkg, "film.json");
  fs.writeFileSync(filmFile, fs.readFileSync(filmFile, "utf8").replace(/examples\/hello-scene\//g, `videos/${film}/`).replace('"id": "hello-scene"', `"id": "${film}"`));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-chat-"));
  const calls = installFakeClaude(path.join(root, "bin"));
  const runner = new AgentRunner(path.join(root, "agent.json"), { env: { PATH: path.join(root, "bin") }, tmpDir: root, defaultAgent: "claude" });
  const server = http.createServer((req, res) => void handleMcpRequest(req, res, runner));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  runner.noteStudioAddress(server.address() as AddressInfo);
  t.after(async () => {
    runner.cancel();
    await runner.whenIdle();
    server.close();
    for (const call of calls()) fs.rmSync(call.cwd, { recursive: true, force: true });
    for (const dir of [root, pkg]) fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(FILMS_DIR, `${film}.ts`), { force: true });
  });
  const last = (): ChatMessage => viewChat(film, runner).messages.slice(-1)[0];
  let sent = 0;
  // Sends a message and waits until the agent is done with it.
  const say = async (text: string): Promise<ChatMessage> => {
    sendMessage(film, { id: `m-test-${++sent}-${made}`, text, moment: { atSec: 1, format: "long" }, pictures: [] }, runner);
    await runner.whenIdle();
    return last();
  };
  const accent = () => readStoredFilm(film)!.film.accent?.toLowerCase();
  return { film, pkg, runner, calls, say, last, accent };
}

test("a message reaches Claude without a choice or a key, changes the film, and is reported from the film", async (t) => {
  const { say, accent, calls, runner } = await desk(t);
  assert.equal(runner.status().agentLabel, "Claude Code", "Claude Code is there by default when it is installed");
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

test("until a rebuild keeps the owner's own changes, a chat never rebuilds the film: with the chapter bar turned off it stays off", async (t) => {
  const { film, pkg, say } = await desk(t);
  const stored = readStoredFilm(film)!;
  writeFilm(film, { ...stored.film, production: { ...stored.film.production, chapterRail: "off" } }, { owner: true, baseRev: stored.rev });
  const barIs = () => readStoredFilm(film)!.film.production?.chapterRail;
  const filmFile = path.join(pkg, "film.json");
  const before = fs.readFileSync(filmFile, "utf8");

  const refused = await say("build it again");
  assert.equal(refused.answer, "refused refused refused", "the design, a new drawing and the build are all refused with the reason");
  assert.equal(refused.change, undefined);
  assert.equal(fs.readFileSync(filmFile, "utf8"), before, "nothing was written");
  assert.ok(!fs.existsSync(path.join(pkg, "design/design.json")));

  // A drawing that is in the film changes without a build, and Undo brings it back.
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
  const { film, runner, say, last } = await desk(t);
  const failed = await say("sign in problem");
  assert.equal(failed.state, "failed");
  assert.match(failed.error ?? "", /logged in/);
  assert.equal(failed.text, "sign in problem");
  resendMessage(film, failed.id, runner);
  await runner.whenIdle();
  assert.equal(viewChat(film, runner).messages.length, 1, "sending again does not double the message");

  sendMessage(film, { id: "m-test-wait-1", text: "wait", pictures: [] }, runner);
  sendMessage(film, { id: "m-test-wait-2", text: "make it orange", pictures: [] }, runner);
  assert.equal(last().state, "waiting", "the next message waits its turn");
  assert.equal(runner.cancel("m-test-wait-2"), true);
  assert.equal(runner.cancel("m-test-wait-1"), true);
  await runner.whenIdle();
  assert.deepEqual(viewChat(film, runner).messages.slice(1).map((message) => message.state), ["stopped", "stopped"]);
});
