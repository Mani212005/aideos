/**
 * File Description: Exercises the OpenCode film chat against a local stand-in of its ACP server: a conversation that is continued and, when OpenCode has lost it, started anew once; free models working by default (preferring DeepSeek V4.1 Flash Free); shell and file-read requests refused on free models too; Code Mode, where aideos tools arrive and any other nested tool is refused; Stop; an old version; paid no-money recovery to a free model without marking OpenCode empty; free-model error recovery (gone, busy, rate limited, region, no tools); and the permission file written for each run and removed after it.
 * Inputs and outputs: a stand-in `opencode` on a temporary PATH and a fixture film -> the stored conversation, the driver's outcome and what the stand-in was asked.
 * Used by: the backend unit suite.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readPackageFilm } from "../pipeline/filmStore";
import { resendMessage, sendMessage, viewChat } from "../studioChat/chat";
import { installFakeOpencode, onlyFakeClaude } from "../testSupport/fakeClaude";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { acpDriver } from "./acpDriver";
import { agentEnvironment } from "./agents";
import { probeAgent } from "./connectionProbes";
import type { RunEvent } from "./driver";
import { acpLaunchFor } from "./launchTable";
import { handleMcpRequest } from "./mcpRoute";
import { AgentRunner } from "./runner";

// A folder with the stand-in, a runner that answers chat with OpenCode, and a fixture film to talk about.
function setup(t: test.TestContext, name: string, model: string | null = "deepseek/deepseek-flash", toolPort = 1) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aideos-opencode-chat-")));
  const asked = installFakeOpencode(dir);
  // A refused or failed run makes the studio ask every maker how it is doing; those questions must reach stand-ins, never the owner's own programs.
  const realMakersBack = onlyFakeClaude(dir);
  const film = `opencode-${name}`;
  writeFixtureFilm(film, { ...readPackageFilm("hello-scene")!, id: film });
  const runner = new AgentRunner(path.join(dir, "choice.json"), { env: { PATH: dir }, chatDefault: "opencode" });
  runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: toolPort });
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

test("OpenCode defaults to DeepSeek V4.1 Flash Free when no model is chosen and answers over ACP", async (t) => {
  const { asked, film, runner } = setup(t, "free", null);
  const reply = await say(film, runner, "make the title red");
  assert.equal(reply.state, "answered", reply.error ?? "");
  assert.match(reply.answer ?? "", /OpenCode heard: make the title red/);
  const promptCall = asked().find((call) => call.method === "session/prompt");
  assert.equal(promptCall?.model, "opencode/deepseek-v4.1-flash-free", "prefers DeepSeek V4.1 Flash Free while offered");
});

// Runs the stand-in OpenCode once with the model, tool address and limits every run test here uses; only the prompt, the environment, the event sink and the stop signal differ.
function runOpencode(
  dir: string,
  prompt: string,
  env: Record<string, string>,
  onEvent: (event: RunEvent) => void = () => undefined,
  signal: AbortSignal = new AbortController().signal,
  model = "deepseek/deepseek-flash",
) {
  return acpDriver.run(
    { agent: "opencode", prompt, scratch: dir, model, env, mcpUrl: "http://127.0.0.1:1/api/mcp?film=x", timeoutMs: 8000, idleTimeoutMs: 6000, killGraceMs: 200, cancelWaitMs: 500 },
    onEvent,
    signal,
  );
}

test("shell and file-read requests on a free OpenCode model are refused under the strict permission file, and Stop ends a turn at once", async (t) => {
  const { dir, asked } = setup(t, "shell");
  const events: RunEvent[] = [];
  const freeModel = "opencode/deepseek-v4.1-flash-free";
  const run = (prompt: string, signal: AbortSignal) => runOpencode(dir, prompt, { PATH: dir }, (event) => events.push(event), signal, freeModel);
  const shellDone = await run("shell, list the files", new AbortController().signal);
  assert.equal(shellDone.ok, true, shellDone.output);
  assert.deepEqual(events.filter((event) => event.type === "blocked"), [{ type: "blocked", title: "shell" }]);
  assert.equal(asked().find((call) => call.shellAnswer)?.shellAnswer?.optionId, "reject");

  const readDone = await run("readfile, inspect /etc/passwd", new AbortController().signal);
  assert.equal(readDone.ok, true, readDone.output);
  assert.ok(events.some((event) => event.type === "blocked" && event.title === "read_file"), "file read was refused too");
  assert.equal(asked().find((call) => call.readAnswer)?.readAnswer?.optionId, "reject");
  assert.deepEqual(
    asked().find((call) => call.method === "session/new")?.config,
    {
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        { action: "execute", resource: "*", effect: "allow" },
        { action: "aideos_*", resource: "*", effect: "allow" },
      ],
    },
    "strict permission file stays intact for free models",
  );

  const controller = new AbortController();
  const started = Date.now();
  const hanging = run("hang until stopped", controller.signal);
  setTimeout(() => controller.abort(), 300);
  assert.equal((await hanging).stop, "cancelled");
  assert.ok(Date.now() - started < 2000, `Stop took ${Date.now() - started} ms`);
});

test("inside OpenCode's Code Mode an aideos tool arrives and is shown, and any other nested tool is refused", async (t) => {
  const studio: { runner?: AgentRunner } = {};
  const server = http.createServer((req, res) => void handleMcpRequest(req, res, studio.runner!));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close());
  const { dir, asked, film, runner } = setup(t, "nested", "opencode/deepseek-v4.1-flash-free", (server.address() as AddressInfo).port);
  studio.runner = runner;
  const reply = await say(film, runner, "nested, look at the film and a web page");
  assert.equal(reply.state, "answered", reply.error ?? "");
  assert.equal(asked().find((call) => call.nestedAnswer)?.nestedAnswer?.optionId, "reject");
  const activity = runner.status().activity.map((line) => line.text);
  assert.ok(activity.includes("edit_context opencode-nested"), "the aideos call made from inside execute reached the studio: " + JSON.stringify(activity));
  assert.ok(activity.includes("refused: webfetch"), JSON.stringify(activity));

  const events: RunEvent[] = [];
  await runOpencode(dir, "nested", { PATH: dir }, (event) => events.push(event));
  assert.deepEqual(
    events.flatMap((event) => (event.type === "tool" ? [event.title] : [])),
    ["execute", "aideos_edit_context", "aideos_edit_context"],
    "the step is named after the aideos tool its code calls, not after execute",
  );
});

test("no money on a paid OpenCode model offers Use a free model and resends the same message with it", async (t) => {
  const { asked, film, runner } = setup(t, "broke", "deepseek/deepseek-flash");
  const failed = await say(film, runner, "broke, change the title");
  assert.equal(failed.state, "failed");
  assert.match(failed.error ?? "", /This model costs money/);
  assert.equal(failed.alternatives?.[0]?.label, "Use a free model");
  assert.equal(failed.alternatives?.[0]?.id, "opencode");
  assert.equal(failed.alternatives?.[0]?.model, "opencode/deepseek-v4.1-flash-free");

  // Choosing the offered free model and resending sends the exact same message on the free model and succeeds.
  runner.choose("opencode", failed.alternatives![0].model);
  resendMessage(film, failed.id, runner);
  await runner.whenIdle();
  const retried = viewChat(film, runner).messages.find((m) => m.id === failed.id)!;
  assert.equal(retried.state, "answered", retried.error ?? "");
  assert.match(retried.answer ?? "", /OpenCode heard: broke, change the title/);
  const prompts = asked().filter((call) => call.method === "session/prompt");
  assert.equal(prompts[0]?.model, "deepseek/deepseek-flash");
  assert.equal(prompts[1]?.model, "opencode/deepseek-v4.1-flash-free");
});

test("a free OpenCode model that is gone, busy, rate limited, region-blocked or lacks tools explains plainly and offers another free one", async (t) => {
  const { film, runner } = setup(t, "free-errors", "opencode/deepseek-v4.1-flash-free");
  for (const [prompt, expected] of [
    ["region check", /not offered in your region/i],
    ["busy check", /busy right now/i],
    ["ratelimit check", /rate limit right now/i],
  ] as const) {
    const failed = await say(film, runner, prompt);
    assert.equal(failed.state, "failed", prompt);
    assert.match(failed.error ?? "", expected, prompt);
    assert.equal(failed.alternatives?.[0]?.id, "opencode", prompt);
    assert.ok(failed.alternatives?.[0]?.model && failed.alternatives[0].model !== "opencode/deepseek-v4.1-flash-free", `offers another free model for ${prompt}`);
  }

  // The second request reaches ACP again even though the first included a retry delay.
  for (const prompt of ["freelimit check", "freelimit-notime check"]) {
    const shared = await say(film, runner, prompt);
    assert.equal(shared.state, "failed");
    assert.equal(shared.error, "OpenCode's free models are used up for now. OpenCode does not say when they open again. Use another maker or try later.");
    assert.ok(!shared.alternatives?.some((a) => a.id === "opencode"));
  }

  // A model that cannot use tools says so plainly and offers another working free model.
  runner.choose("opencode", "opencode/big-pickle");
  const noTools = await say(film, runner, "notools check");
  assert.equal(noTools.state, "failed");
  assert.match(noTools.error ?? "", /cannot use the aideos tools/i);
  assert.equal(noTools.alternatives?.[0]?.model, "opencode/deepseek-v4.1-flash-free");

  // A gone free model fails plainly without silently falling back to a paid model.
  runner.choose("opencode", "opencode/vanished-free");
  const gone = await say(film, runner, "hello");
  assert.equal(gone.state, "failed");
  assert.match(gone.error ?? "", /no longer available on OpenCode/i);
  assert.equal(gone.alternatives?.[0]?.id, "opencode");
  assert.equal(gone.alternatives?.[0]?.model, "opencode/deepseek-v4.1-flash-free");
});

test("the owner's own OpenCode config variables never reach a run or a check", async (t) => {
  const { dir, asked } = setup(t, "variables");
  const loose = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }), OPENCODE_PERMISSION: '{"bash":"allow"}' };
  const outcome = await runOpencode(dir, "hello", { PATH: dir, ...loose });
  assert.equal(outcome.ok, true, outcome.output);
  assert.deepEqual(asked().find((call) => call.method === "session/new")?.inline, [], "the run started without them");
  assert.deepEqual(Object.keys(agentEnvironment("opencode", { PATH: dir, ...loose })), ["PATH"], "so does the check, which starts the program through the same function");
});

test("an OpenCode older than the one the permission file was checked against is not run", async (t) => {
  const { dir, asked } = setup(t, "old");
  const outcome = await runOpencode(dir, "hello", { PATH: dir, FAKE_OPENCODE_VERSION: "2.4.0" });
  assert.equal(outcome.ok, false);
  assert.match(outcome.hint ?? "", /update OpenCode to 2\.5\.1/);
  assert.ok(!asked().some((call) => call.method === "session/prompt"));
});

test("the Connect check offers all OpenCode chat models with free ones first, and says when OpenCode is too old", async (t) => {
  const { dir } = setup(t, "connect");
  const connected = await probeAgent("opencode", { env: { PATH: dir }, timeoutMs: 5000 });
  assert.equal(connected.state, "connected");
  assert.deepEqual(
    connected.models.map((model) => [model.id, Boolean(model.free), Boolean(model.usual)]),
    [
      ["opencode/deepseek-v4.1-flash-free", true, true],
      ["opencode/free-model", true, false],
      ["opencode/big-pickle", true, false],
      ["deepseek/deepseek-flash", false, false],
    ],
  );
  assert.match(connected.message ?? "", /New here and little tested\.$/);
  const old = await probeAgent("opencode", { env: { PATH: dir, FAKE_OPENCODE_VERSION: "2.4.0" }, timeoutMs: 5000 });
  assert.equal(old.state, "problem");
  assert.match(old.message ?? "", /update it to 2\.5\.1/);
});
