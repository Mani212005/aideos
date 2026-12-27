/**
 * File Description: Exercises the OpenCode film chat against a local stand-in of its ACP server: a conversation that is continued and, when OpenCode has lost it, started anew once; its own free models refused before a question is asked; a shell request refused; Stop; an old version; and the permission file written for each run and removed after it.
 * Inputs and outputs: a stand-in `opencode` on a temporary PATH and a fixture film -> the stored conversation, the driver's outcome and what the stand-in was asked.
 * Used by: the backend unit suite.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readPackageFilm } from "../pipeline/filmStore";
import { sendMessage, viewChat } from "../studioChat/chat";
import { installFakeOpencode, onlyFakeClaude } from "../testSupport/fakeClaude";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { acpDriver } from "./acpDriver";
import { agentEnvironment } from "./agents";
import { probeAgent } from "./connectionProbes";
import type { RunEvent } from "./driver";
import { acpLaunchFor } from "./launchTable";
import { AgentRunner } from "./runner";

// A folder with the stand-in, a runner that answers chat with OpenCode, and a fixture film to talk about.
function setup(t: test.TestContext, name: string, model: string | null = "deepseek/deepseek-flash") {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aideos-opencode-chat-")));
  const asked = installFakeOpencode(dir);
  // A refused or failed run makes the studio ask every maker how it is doing; those questions must reach stand-ins, never the owner's own programs.
  const realMakersBack = onlyFakeClaude(dir);
  const film = `opencode-${name}`;
  writeFixtureFilm(film, { ...readPackageFilm("hello-scene")!, id: film });
  const runner = new AgentRunner(path.join(dir, "choice.json"), { env: { PATH: dir }, chatDefault: "opencode" });
  runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 1 });
  runner.choose("opencode", model ?? undefined);
  t.after(() => {
    runner.cancel();
    realMakersBack();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, asked, film, runner };
}

// Sends one message and waits for the answer.
async function say(film: string, runner: AgentRunner, text: string) {
  const messages = viewChat(film, runner).messages;
  sendMessage(film, { id: `m-${messages.length + 1}`, text, pictures: [] }, runner);
  await runner.whenIdle();
  return viewChat(film, runner).messages[messages.length];
}

test("an OpenCode chat continues its own session, on the owner's model, under the studio's permission file", async (t) => {
  const { asked, film, runner } = setup(t, "memory");
  const first = await say(film, runner, "remember apricot");
  assert.equal(first.state, "answered", first.error ?? "");
  assert.match(first.answer ?? "", /OpenCode heard: remember apricot/);
  const second = await say(film, runner, "which fruit");
  assert.equal(second.state, "answered", second.error ?? "");

  const calls = asked();
  assert.deepEqual(calls.map((call) => call.method), ["session/new", "session/prompt", "session/resume", "session/prompt"]);
  const [opened, firstPrompt, resumed, secondPrompt] = calls;
  assert.equal(resumed.sessionId, firstPrompt.sessionId, "the second message continues the first one's session");
  assert.equal(secondPrompt.sessionId, firstPrompt.sessionId);
  assert.doesNotMatch(secondPrompt.prompt ?? "", /remember apricot/, "the agent remembers by itself, so the earlier messages are not sent again");
  assert.equal(firstPrompt.model, "deepseek/deepseek-flash", "the owner's own model, never its free default");
  assert.deepEqual((opened.mcp ?? []).map((entry: { type: string; name: string }) => [entry.type, entry.name]), [["http", "aideos"]]);
  assert.deepEqual(opened.config, acpLaunchFor("opencode")!.config!.content, "every action is refused except the aideos tools");
  assert.ok(opened.folder && opened.folder === opened.xdg, "its config folder is an empty folder of the run, so the owner's global servers and plugins never start");
  assert.ok(opened.folder && opened.configFile && !fs.existsSync(opened.folder) && !fs.existsSync(opened.configFile), "the permission file is removed when the run ends");
});

test("an OpenCode chat whose session is gone starts a new one once, with the earlier messages", async (t) => {
  const { dir, asked, film, runner } = setup(t, "lost");
  await say(film, runner, "remember apricot");
  fs.rmSync(path.join(dir, "opencode-sessions.txt"));
  const again = await say(film, runner, "which fruit");
  assert.equal(again.state, "answered", again.error ?? "");
  const calls = asked();
  assert.deepEqual(calls.map((call) => call.method), ["session/new", "session/prompt", "session/resume", "session/new", "session/prompt"]);
  assert.match(calls[calls.length - 1].prompt ?? "", /remember apricot[\s\S]*which fruit/);
});

test("OpenCode's own free model is refused before anything is asked of it", async (t) => {
  const { asked, film, runner } = setup(t, "free", null);
  const refused = await say(film, runner, "make the title red");
  assert.equal(refused.state, "failed");
  assert.match(refused.error ?? "", /opencode\/free-model, which works only inside its own app/);
  assert.match(refused.error ?? "", /opencode models/);
  assert.ok(!asked().some((call) => call.method === "session/prompt"), "no question was asked, so nothing was spent");
});

test("a shell request of OpenCode is refused and shown, and Stop ends a running turn at once", async (t) => {
  const { dir, asked } = setup(t, "shell");
  const events: RunEvent[] = [];
  const run = (prompt: string, signal: AbortSignal) =>
    acpDriver.run(
      { agent: "opencode", prompt, scratch: dir, model: "deepseek/deepseek-flash", env: { PATH: dir }, mcpUrl: "http://127.0.0.1:1/api/mcp?film=x", timeoutMs: 8000, idleTimeoutMs: 6000, killGraceMs: 200, cancelWaitMs: 500 },
      (event) => events.push(event),
      signal,
    );
  const done = await run("shell, list the files", new AbortController().signal);
  assert.equal(done.ok, true, done.output);
  assert.deepEqual(events.filter((event) => event.type === "blocked"), [{ type: "blocked", title: "shell" }]);
  assert.equal(asked().find((call) => call.shellAnswer)?.shellAnswer?.optionId, "reject");

  const controller = new AbortController();
  const started = Date.now();
  const hanging = run("hang until stopped", controller.signal);
  setTimeout(() => controller.abort(), 300);
  assert.equal((await hanging).stop, "cancelled");
  assert.ok(Date.now() - started < 2000, `Stop took ${Date.now() - started} ms`);
});

test("an OpenCode account with no money left says so in plain words", async (t) => {
  const { film, runner } = setup(t, "broke");
  const failed = await say(film, runner, "broke, change the title");
  assert.equal(failed.state, "failed");
  assert.equal(failed.error, "Your OpenCode account has no money left. Add some there, or choose another one.");
});

test("the owner's own OpenCode config variables never reach a run or a check", async (t) => {
  const { dir, asked } = setup(t, "variables");
  const loose = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }), OPENCODE_PERMISSION: '{"bash":"allow"}' };
  const outcome = await acpDriver.run(
    { agent: "opencode", prompt: "hello", scratch: dir, model: "deepseek/deepseek-flash", env: { PATH: dir, ...loose }, mcpUrl: "http://127.0.0.1:1/api/mcp?film=x", timeoutMs: 8000, idleTimeoutMs: 6000, killGraceMs: 200, cancelWaitMs: 500 },
    () => undefined,
    new AbortController().signal,
  );
  assert.equal(outcome.ok, true, outcome.output);
  assert.deepEqual(asked().find((call) => call.method === "session/new")?.inline, [], "the run started without them");
  assert.deepEqual(Object.keys(agentEnvironment("opencode", { PATH: dir, ...loose })), ["PATH"], "so does the check, which starts the program through the same function");
});

test("an OpenCode older than the one the permission file was checked against is not run", async (t) => {
  const { dir, asked } = setup(t, "old");
  const outcome = await acpDriver.run(
    { agent: "opencode", prompt: "hello", scratch: dir, model: "deepseek/deepseek-flash", env: { PATH: dir, FAKE_OPENCODE_VERSION: "2.4.0" }, mcpUrl: "http://127.0.0.1:1/api/mcp?film=x", timeoutMs: 8000, idleTimeoutMs: 6000, killGraceMs: 200, cancelWaitMs: 500 },
    () => undefined,
    new AbortController().signal,
  );
  assert.equal(outcome.ok, false);
  assert.match(outcome.hint ?? "", /update OpenCode to 2\.5\.1/);
  assert.ok(!asked().some((call) => call.method === "session/prompt"));
});

test("the Connect check offers only the models OpenCode runs outside its own app, and says when OpenCode is too old", async (t) => {
  const { dir } = setup(t, "connect");
  const connected = await probeAgent("opencode", { env: { PATH: dir }, timeoutMs: 5000 });
  assert.equal(connected.state, "connected");
  assert.deepEqual(connected.models.map((model) => model.id), ["deepseek/deepseek-flash"]);
  assert.match(connected.message ?? "", /New here and little tested\.$/);
  const old = await probeAgent("opencode", { env: { PATH: dir, FAKE_OPENCODE_VERSION: "2.4.0" }, timeoutMs: 5000 });
  assert.equal(old.state, "problem");
  assert.match(old.message ?? "", /update it to 2\.5\.1/);
});
