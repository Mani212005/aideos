/**
 * File Description: Tests for the studio-run agent. The real runner starts stand-in agent programs (small Node scripts named
 * claude, agy, opencode, placed on a temporary PATH) with the exact command line it gives the real agents; the stand-ins
 * call the real aideos MCP endpoint served on a loopback port. The Antigravity stand-in speaks ACP over stdio. The tests
 * check what the owner sees (status, activity, the last result and its hint), how the task queue follows the process,
 * cancelling, the ACP approval policy (an aideos tool is allowed, anything else refused and shown), that the endpoint refuses
 * browser and proxied callers, and the per-agent confinement flags and design file rules.
 * Inputs and outputs: stand-in agent scripts and a loopback HTTP server -> runner status, task states and HTTP replies.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { taskQueue } from "../agentBridge/taskQueue";
import { resolveFilmFile } from "../mcp/designTools";
import { agentCommand, installedAgents, runFailureHint } from "./agents";
import { acpLaunchFor } from "./launchTable";
import { handleMcpRequest } from "./mcpRoute";
import { runTaskPrompt } from "./prompt";
import { AgentRunner } from "./runner";

// The stand-in agent: finds the studio MCP url the way each real agent is given it, makes real MCP calls, prints a summary.
// The script runs on whatever JavaScript runtime runs the tests (node or bun), so its first line is built per run.
const FAKE_AGENT_BODY = `
const fs = require("node:fs");
const path = require("node:path");
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const log = process.env.FAKE_AGENT_LOG;
if (log) fs.appendFileSync(log, JSON.stringify({ name, args, cwd: process.cwd() }) + "\\n");
const mode = process.env.FAKE_AGENT_MODE || "work";
if (mode === "stubborn") {
  process.on("SIGTERM", () => {});
  fetch(process.env.FAKE_READY_URL).then(() => setInterval(() => {}, 1000));
}
else if (mode === "hang") setInterval(() => {}, 1000);
else if (mode === "fail") { console.error("Error: invalid api key"); process.exit(1); }
else {
  let url;
  if (name === "claude") url = JSON.parse(fs.readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8")).mcpServers.aideos.url;
  else url = JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, "utf8")).mcp.aideos.url;
  const call = async (id, method, params) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
    if (!res.ok) throw new Error(method + " HTTP " + res.status);
    return res.json();
  };
  (async () => {
    await call(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } });
    const tools = await call(2, "tools/list", {});
    const names = tools.result.tools.map((t) => t.name);
    await call(3, "tools/call", { name: "aideos_report_step", arguments: { title: "stand-in step", filmId: "demo" } });
    console.log("tools: " + names.length + (names.includes("aideos_produce_film") ? " with produce" : " confined"));
    console.log("done: stand-in changed nothing");
  })().catch((err) => { console.error(String(err)); process.exit(2); });
}
`;
const FAKE_AGENT = `#!${process.execPath}${FAKE_AGENT_BODY}`;

// The Antigravity stand-in: answers `agy mcp list|remove` like the real CLI and otherwise serves ACP over stdio. In "work" mode
// it asks permission for an aideos tool (then really calls it through the MCP url it was handed in session/new) and for a shell
// command (which the studio must refuse), then ends its turn. Other modes: signed-out, hang (never answers the prompt), ignore-cancel.
const FAKE_ACP_BODY = `
const fs = require("node:fs");
const readline = require("node:readline");
const args = process.argv.slice(2);
const log = process.env.FAKE_AGENT_LOG;
const note = (extra) => { if (log) fs.appendFileSync(log, JSON.stringify({ name: "agy", args, cwd: process.cwd(), pid: process.pid, ...extra }) + "\\n"); };
const mode = process.env.FAKE_AGENT_MODE || "work";
if (args[0] === "mcp") {
  note({});
  if (args[1] === "list") console.log(process.env.FAKE_AGY_MCP_LIST || "No MCP servers configured.");
  process.exit(0);
}
note({});
process.on("SIGTERM", () => { if (mode !== "stubborn") process.exit(0); });
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const waiting = new Map();
let nextId = 100;
const ask = (method, params) => new Promise((resolve) => { const id = nextId++; waiting.set(id, resolve); send({ id, method, params }); });
let mcpUrl = "";
let promptId = null;
const callTool = async () => {
  const post = async (id, method, params) => (await fetch(mcpUrl, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) })).json();
  await post(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agy", version: "1" } });
  await post(3, "tools/call", { name: "aideos_report_step", arguments: { title: "acp stand-in step", filmId: "demo" } });
};
const work = async (sessionId) => {
  const update = (u) => send({ method: "session/update", params: { sessionId, update: u } });
  update({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "starting" } });
  const options = [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }];
  const shell = await ask("session/request_permission", { sessionId, options, toolCall: { toolCallId: "t-shell", title: "rm -rf /tmp/x", name: "run_command", kind: "execute", rawInput: { CommandLine: "rm -rf /tmp/x" } } });
  note({ shellAnswer: shell.outcome });
  const other = await ask("session/request_permission", { sessionId, options, toolCall: { toolCallId: "t-other", title: "MCP Tool other_tool", name: "call_mcp_tool", kind: "execute", rawInput: { ServerName: "someone-else", ToolName: "aideos_report_step" } } });
  note({ otherAnswer: other.outcome });
  const tool = await ask("session/request_permission", { sessionId, options, toolCall: { toolCallId: "t-aideos", title: "MCP Tool aideos_report_step", name: "call_mcp_tool", kind: "execute", rawInput: { ServerName: "aideos", ToolName: "aideos_report_step" } } });
  note({ toolAnswer: tool.outcome });
  if (tool.outcome.optionId === "allow") await callTool();
  update({ sessionUpdate: "tool_call", toolCallId: "t-aideos", title: "MCP Tool aideos_report_step", status: "completed" });
  update({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "all done" } });
  send({ id: promptId, result: { stopReason: "end_turn" } });
};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === undefined) { const done = waiting.get(m.id); waiting.delete(m.id); if (done) done(m.result || m.error); return; }
  if (m.method === "initialize") { note({ init: m.params }); send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: {} }, agentInfo: { name: "stand-in", version: process.env.FAKE_ACP_VERSION || "1.5.30" }, authMethods: [] } }); }
  else if (m.method === "session/new") {
    note({ sessionNew: m.params });
    mcpUrl = (m.params.mcpServers[0] || {}).url;
    if (mode === "signed-out") send({ id: m.id, error: { code: -32000, message: "Authentication required" } });
    else send({ id: m.id, result: { sessionId: "s1", modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] } } });
  }
  else if (m.method === "session/prompt") { promptId = m.id; note({ prompt: m.params.prompt[0].text }); if (mode === "work") work(m.params.sessionId); }
  else if (m.method === "session/cancel") { note({ cancel: true }); if (mode !== "ignore-cancel" && promptId !== null) send({ id: promptId, result: { stopReason: "cancelled" } }); }
});
`;
const FAKE_ACP_AGENT = `#!${process.execPath}${FAKE_ACP_BODY}`;

// A runner with stand-in agents on PATH and the real MCP endpoint on a loopback port.
async function harness(t: test.TestContext, agents: string[] = ["claude", "agy", "opencode"]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-run-"));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  for (const name of agents) fs.writeFileSync(path.join(bin, name), name === "agy" ? FAKE_ACP_AGENT : FAKE_AGENT, { mode: 0o755 });
  const log = path.join(root, "calls.jsonl");
  const env: NodeJS.ProcessEnv = { PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}`, FAKE_AGENT_LOG: log };
  const runner = new AgentRunner(path.join(root, "agent.json"), { env, tmpDir: root, cancelWaitMs: 100 });
  const server = http.createServer((req, res) => void handleMcpRequest(req, res, runner));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  runner.noteStudioAddress({ address: "127.0.0.1", port, family: "IPv4" });
  t.after(() => {
    runner.cancel();
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { name: string; args: string[]; cwd: string; pid: number } & Record<string, any>) : []);
  return { runner, env, root, port, calls };
}

// Puts a task in the queue the way the dispatcher does and hands it to the runner.
function send(runner: AgentRunner, id: string, prompt = "design the film"): boolean {
  taskQueue.createTask({ id, eventType: "design_film", filmId: "demo", filmTitle: "Demo", prompt, context: { filmId: "demo", filmTitle: "Demo" }, dispatchedChannels: ["agent_run"], timeoutMs: 1000 });
  return runner.enqueue({ id, eventType: "design_film", filmId: "demo", prompt });
}

test("AgentRun: a chosen agent runs a task at once through the studio's MCP tools, and the task ends with the process", async (t) => {
  const { runner, calls } = await harness(t);
  assert.deepEqual(runner.status().installed, ["claude", "agy", "opencode"], "only agents on PATH are offered");
  assert.equal(send(runner, "task-run-none"), false, "nothing is taken while no agent is chosen");
  assert.equal(taskQueue.getTask("task-run-none")!.status, "pending", "it stays with the other channels");

  runner.choose("claude");
  assert.equal(send(runner, "task-run-1"), true);
  assert.equal(runner.status().running?.taskId, "task-run-1", "the task starts at once");
  assert.equal(taskQueue.getTask("task-run-1")!.status, "claimed");
  await runner.whenIdle();

  const status = runner.status();
  assert.equal(status.running, undefined);
  assert.equal(status.lastResult?.ok, true, String(status.lastResult?.summary));
  assert.match(status.lastResult!.summary, /tools: \d+ confined/, "the agent gets the confined toolset");
  assert.match(status.lastResult!.summary, /done: stand-in changed nothing/);
  assert.equal(taskQueue.getTask("task-run-1")!.status, "completed");
  assert.ok(status.activity.some((a) => a.text === "report_step demo"), JSON.stringify(status.activity));
  assert.deepEqual(status.activity.map((a) => a.text).filter((x) => /^(started|task)/.test(x)), ["started design_film for demo", "task finished"]);

  const run = calls().find((c) => c.name === "claude")!;
  assert.ok(run.args.includes("--strict-mcp-config") && run.args[run.args.indexOf("--tools") + 1] === "", "no built-in tools");
  assert.ok(!fs.existsSync(run.cwd), "the scratch folder is removed after the run");
});

test("AgentRun: only design tasks are taken; reel cuts and frame reviews stay with the other channels", async (t) => {
  const { runner, calls } = await harness(t);
  runner.choose("claude");
  for (const eventType of ["reel_cut", "frame_review"] as const) {
    const id = `task-skip-${eventType}`;
    taskQueue.createTask({ id, eventType, filmId: "demo", filmTitle: "Demo", prompt: "do it", context: { filmId: "demo", filmTitle: "Demo" }, dispatchedChannels: ["mcp_queue"], timeoutMs: 1000 });
    assert.equal(runner.enqueue({ id, eventType, filmId: "demo", prompt: "do it" }), false, `${eventType} is not taken`);
    assert.equal(taskQueue.getTask(id)!.status, "pending");
  }
  assert.equal(runner.status().running, undefined);
  assert.equal(send(runner, "task-skip-design"), true, "a design task is taken");
  await runner.whenIdle();
  assert.equal(taskQueue.getTask("task-skip-design")!.status, "completed");
  assert.equal(calls().filter((c) => c.name === "claude").length, 1, "the agent ran once, for the design task only");
});

test("AgentRun: tasks run one at a time in order, and the choice outlives a studio restart", async (t) => {
  const { runner, env, root, calls } = await harness(t);
  runner.choose("opencode", "anthropic/claude-sonnet-4-5");
  send(runner, "task-order-1", "first");
  send(runner, "task-order-2", "second");
  assert.equal(runner.status().queued, 1, "the second waits for the first");
  await runner.whenIdle();
  const runs = calls().filter((c) => c.name === "opencode");
  assert.deepEqual(runs.map((c) => c.args[c.args.length - 1]), ["first", "second"]);
  assert.deepEqual(runs[0].args.slice(1, 3), ["--model", "anthropic/claude-sonnet-4-5"]);
  assert.equal(taskQueue.getTask("task-order-2")!.status, "completed");

  const restarted = new AgentRunner(path.join(root, "agent.json"), { env, tmpDir: root });
  assert.deepEqual(restarted.chosen(), { agent: "opencode", model: "anthropic/claude-sonnet-4-5" });
});

test("AgentRun: Antigravity runs over ACP, the studio hands its endpoint over in the session, and nothing is written to its global config", async (t) => {
  const { runner, env, root, calls } = await harness(t);
  env.FAKE_AGY_MCP_LIST = "NAME    TYPE  STATUS   COMMAND/URL\naideos  http  enabled  http://127.0.0.1:45873/api/mcp\nother   http  enabled  http://127.0.0.1:9999/mcp";
  runner.choose("agy");
  send(runner, "task-agy-1");
  await runner.whenIdle();
  const status = runner.status();
  assert.equal(status.lastResult?.ok, true, String(status.lastResult?.summary));
  assert.equal(status.lastResult?.stop, "end_turn");
  assert.equal(status.lastResult?.summary, "all done", "the summary is what the agent said last");
  assert.equal(taskQueue.getTask("task-agy-1")!.status, "completed");

  const all = calls();
  const acp = all.find((c) => c.args[0] === "acp")!;
  assert.deepEqual(acp.args, ["acp", "--sandbox"], "the agent's own sandbox, no skip-permissions flag");
  const init = all.find((c) => c.init)!.init;
  assert.deepEqual([init.clientCapabilities.fs, init.clientCapabilities.terminal], [{ readTextFile: false, writeTextFile: false }, false], "no client file access and no terminal");
  const session = all.find((c) => c.sessionNew)!.sessionNew;
  assert.deepEqual(session.mcpServers, [{ type: "http", name: "aideos", url: runner.mcpUrl(), headers: [] }], "the endpoint travels in the session");
  assert.equal(session.cwd, acp.cwd);
  assert.ok(!fs.existsSync(acp.cwd), "the scratch folder is removed after the run");

  assert.equal(all.find((c) => c.toolAnswer)!.toolAnswer.optionId, "allow", "an aideos tool is allowed once");
  assert.equal(all.find((c) => c.shellAnswer)!.shellAnswer.optionId, "deny", "a shell command is refused");
  assert.equal(all.find((c) => c.otherAnswer)!.otherAnswer.optionId, "deny", "another server's tool is refused even under an aideos tool name");
  assert.ok(status.activity.some((a) => a.text === "report_step demo"), "the allowed tool really reached the studio endpoint");
  assert.ok(status.activity.some((a) => a.text === "refused: rm -rf /tmp/x"), "a refused request is shown: " + JSON.stringify(status.activity));
  assert.ok(status.activity.some((a) => a.text.startsWith("removed the old aideos server from Antigravity's global MCP config")), "the one-time clean-up says what it did");

  const mcp = all.filter((c) => c.args[0] === "mcp").map((c) => c.args.slice(1).join(" "));
  assert.deepEqual(mcp, ["list", "remove aideos"], "only the old loopback aideos entry is removed, never added to or any other server touched");
  assert.ok(fs.existsSync(path.join(root, "agy-global-mcp-cleaned")), "the clean-up leaves a marker");
  send(runner, "task-agy-2");
  await runner.whenIdle();
  assert.deepEqual(calls().filter((c) => c.args[0] === "mcp").length, 2, "the clean-up never runs again");
});

test("AgentRun: a signed-out Antigravity ends the run with the command to sign in, and an old one is not run", async (t) => {
  const { runner, env } = await harness(t);
  runner.choose("agy");
  env.FAKE_AGENT_MODE = "signed-out";
  send(runner, "task-agy-out");
  await runner.whenIdle();
  const result = runner.status().lastResult!;
  assert.equal(result.ok, false);
  assert.equal(result.stop, "needs_sign_in");
  assert.match(result.hint ?? "", /Run `agy login`/);
  assert.equal(taskQueue.getTask("task-agy-out")!.status, "failed");

  env.FAKE_AGENT_MODE = "work";
  env.FAKE_ACP_VERSION = "1.4.0";
  send(runner, "task-agy-old");
  await runner.whenIdle();
  assert.equal(runner.status().lastResult?.ok, false);
  assert.match(runner.status().lastResult!.summary, /1\.4\.0 is older than 1\.5\.1/);
});

test("AgentRun: cancelling an Antigravity run asks the agent to stop; one that ignores it is killed, and a silent one is stopped", async (t) => {
  const { runner, env, root, port, calls } = await harness(t);
  runner.choose("agy");
  const waitFor = async (what: () => boolean) => {
    for (let i = 0; i < 400 && !what(); i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(what(), "the stand-in never reached the prompt");
  };
  env.FAKE_AGENT_MODE = "hang";
  send(runner, "task-agy-cancel");
  await waitFor(() => calls().some((c) => c.prompt));
  assert.equal(runner.cancel(), true);
  await runner.whenIdle();
  assert.equal(runner.status().lastResult?.cancelled, true);
  assert.ok(calls().some((c) => c.cancel), "the agent was asked to cancel its prompt");
  assert.equal(taskQueue.getTask("task-agy-cancel")!.status, "failed");

  env.FAKE_AGENT_MODE = "ignore-cancel";
  const before = calls().length;
  send(runner, "task-agy-ignore");
  await waitFor(() => calls().slice(before).some((c) => c.prompt));
  runner.cancel();
  await runner.whenIdle();
  const pid = calls().slice(before).find((c) => c.args[0] === "acp")!.pid;
  assert.throws(() => process.kill(pid, 0), "the agent that ignored the cancel was stopped");
  assert.equal(runner.status().lastResult?.cancelled, true);

  env.FAKE_AGENT_MODE = "hang";
  const silent = new AgentRunner(path.join(root, "agent-silent.json"), { env, tmpDir: root, idleTimeoutMs: 300, cancelWaitMs: 50, killGraceMs: 50 });
  silent.noteStudioAddress({ address: "127.0.0.1", port, family: "IPv4" });
  silent.choose("agy");
  send(silent, "task-agy-silent");
  await silent.whenIdle();
  assert.equal(silent.status().lastResult?.stop, "timeout");
  assert.match(silent.status().lastResult!.summary, /went silent/);
});

test("AgentRun: a failed run fails the task and says what to fix; a cancel stops the run", async (t) => {
  const { runner, env } = await harness(t);
  runner.choose("claude");
  env.FAKE_AGENT_MODE = "fail";
  send(runner, "task-fail-1");
  await runner.whenIdle();
  const failed = runner.status().lastResult!;
  assert.equal(failed.ok, false);
  assert.equal(failed.exitCode, 1);
  assert.match(failed.hint ?? "", /model or login problem with Claude Code/);
  assert.equal(taskQueue.getTask("task-fail-1")!.status, "failed");

  env.FAKE_AGENT_MODE = "hang";
  send(runner, "task-cancel-1");
  assert.equal(runner.status().running?.taskId, "task-cancel-1");
  assert.equal(runner.cancel(), true);
  await runner.whenIdle();
  assert.equal(runner.status().lastResult?.cancelled, true);
  assert.equal(taskQueue.getTask("task-cancel-1")!.status, "failed");
  assert.equal(runner.cancel(), false, "nothing left to cancel");
});

test("AgentRun: an agent that ignores the stop signal is killed after the grace period and the queue moves on", async (t) => {
  const { runner: base, env, root, port } = await harness(t);
  const runner = new AgentRunner(path.join(root, "agent-stubborn.json"), { env, tmpDir: root, killGraceMs: 20 });
  runner.noteStudioAddress({ address: "127.0.0.1", port, family: "IPv4" });
  runner.choose("claude");
  let ready!: () => void;
  const started = new Promise<void>((resolve) => (ready = resolve));
  const readyServer = http.createServer((_req, res) => {
    res.end("ok");
    ready();
  });
  await new Promise<void>((resolve) => readyServer.listen(0, "127.0.0.1", resolve));
  t.after(() => readyServer.close());
  env.FAKE_READY_URL = `http://127.0.0.1:${(readyServer.address() as AddressInfo).port}/`;
  env.FAKE_AGENT_MODE = "stubborn";
  send(runner, "task-stubborn-1");
  await started;
  assert.equal(runner.cancel(), true);
  await runner.whenIdle();
  assert.equal(runner.status().lastResult?.cancelled, true);
  assert.equal(taskQueue.getTask("task-stubborn-1")!.status, "failed");
  assert.equal(base.status().running, undefined);
});

test("AgentRun: a scratch folder that cannot be made fails that task and never wedges the queue", async (t) => {
  const { env, root, port } = await harness(t);
  const runner = new AgentRunner(path.join(root, "agent-notmp.json"), { env, tmpDir: path.join(root, "missing", "deeper") });
  runner.noteStudioAddress({ address: "127.0.0.1", port, family: "IPv4" });
  runner.choose("claude");
  send(runner, "task-notmp-1");
  send(runner, "task-notmp-2");
  await runner.whenIdle();
  assert.equal(runner.status().running, undefined);
  assert.equal(runner.status().queued, 0);
  for (const id of ["task-notmp-1", "task-notmp-2"]) assert.equal(taskQueue.getTask(id)!.status, "failed", id);
  assert.equal(runner.status().lastResult?.ok, false);
});

test("AgentRun: agents reach the studio on loopback for a wildcard or loopback bind and on the bound address for a specific interface", () => {
  const cases: Array<[string, "IPv4" | "IPv6", string]> = [
    ["0.0.0.0", "IPv4", "http://127.0.0.1:3000/api/mcp"],
    ["::", "IPv6", "http://[::1]:3000/api/mcp"],
    ["127.0.0.1", "IPv4", "http://127.0.0.1:3000/api/mcp"],
    ["::1", "IPv6", "http://[::1]:3000/api/mcp"],
    ["192.168.1.5", "IPv4", "http://192.168.1.5:3000/api/mcp"],
    ["fd00::5", "IPv6", "http://[fd00::5]:3000/api/mcp"],
  ];
  for (const [address, family, expected] of cases) {
    const runner = new AgentRunner(path.join(os.tmpdir(), "agent-url-unused.json"), { env: { PATH: "" } });
    assert.equal(runner.mcpUrl(), null, "unknown until the studio is bound");
    runner.noteStudioAddress(null);
    runner.noteStudioAddress("/tmp/studio.sock");
    assert.equal(runner.mcpUrl(), null, "a missing or pipe address is not a studio address");
    runner.noteStudioAddress({ address, port: 3000, family });
    runner.noteStudioAddress({ address: "10.9.9.9", port: 4000, family: "IPv4" });
    assert.equal(runner.mcpUrl(), expected, address);
  }
});

test("AgentRun: removing the agent fails the tasks still waiting", async (t) => {
  const { runner, env } = await harness(t);
  runner.choose("claude");
  env.FAKE_AGENT_MODE = "hang";
  send(runner, "task-clear-1");
  send(runner, "task-clear-2");
  runner.clear();
  await runner.whenIdle();
  assert.equal(taskQueue.getTask("task-clear-2")!.status, "failed");
  assert.match(taskQueue.getTask("task-clear-2")!.error ?? "", /removed in the studio/);
  assert.equal(runner.chosen(), null);
});

test("AgentRun: an agent that is not installed cannot be chosen", async (t) => {
  const { runner } = await harness(t, ["claude"]);
  assert.throws(() => runner.choose("codex"), /Codex is not installed on this machine/);
  assert.throws(() => runner.choose("gpt"), /agent must be one of/);
  assert.equal(runner.chosen(), null);
  assert.deepEqual(installedAgents(""), []);
});

test("AgentRun: the MCP endpoint refuses browser pages and proxied callers", async (t) => {
  const { port } = await harness(t);
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  const post = (headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${port}/api/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body });
  assert.equal((await post({})).status, 200, "an agent process on this machine is served");
  assert.equal((await post({ Origin: `http://127.0.0.1:${port}` })).status, 403, "a browser page is not");
  assert.equal((await post({ "X-Forwarded-For": "203.0.113.9" })).status, 403, "a proxied (hosted) caller is not");
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/mcp`)).status, 405);
});

test("AgentRun: every agent command is confined to the aideos MCP tools", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agent-cmd-"));
  const opts = { mcpUrl: "http://127.0.0.1:3001/api/mcp", scratch };
  const claude = agentCommand("claude", "do it", opts);
  assert.deepEqual(JSON.parse(fs.readFileSync(claude.args[claude.args.indexOf("--mcp-config") + 1], "utf8")), { mcpServers: { aideos: { type: "http", url: opts.mcpUrl } } });
  assert.deepEqual(claude.args.slice(claude.args.indexOf("--allowedTools"), claude.args.indexOf("--allowedTools") + 2), ["--allowedTools", "mcp__aideos"]);
  const codex = agentCommand("codex", "do it", opts);
  assert.deepEqual(codex.args.slice(codex.args.indexOf("--sandbox"), codex.args.indexOf("--sandbox") + 2), ["--sandbox", "read-only"]);
  assert.ok(codex.args.includes(`mcp_servers.aideos.url="${opts.mcpUrl}"`));
  assert.equal(codex.args[codex.args.length - 1], "do it", "the prompt stays the last arg");
  assert.deepEqual(acpLaunchFor("agy")?.args, ["acp", "--sandbox"], "Antigravity starts inside its own sandbox and never skips permission prompts");
  const oc = agentCommand("opencode", "do it", opts);
  assert.deepEqual(JSON.parse(fs.readFileSync(oc.env.OPENCODE_CONFIG, "utf8")).permission, { edit: "deny", bash: "deny", webfetch: "deny" });
  assert.ok(!agentCommand("claude", "x", opts).args.includes("--model"), "no model flag without a model");
  fs.rmSync(scratch, { recursive: true, force: true });
});

test("AgentRun: a free-tier refusal and a spent usage limit are explained, an unrelated crash is not guessed at", () => {
  const refusal = "Error: Error from provider (Console): OpenCode's free tier can only be used from within OpenCode";
  assert.match(runFailureHint("opencode", refusal, undefined)!, /free-tier models only work inside .*opencode models/);
  assert.match(runFailureHint("codex", "ERROR: You've hit your usage limit. Upgrade to Pro", undefined)!, /Codex hit its account's usage limit/);
  assert.equal(runFailureHint("opencode", "some unrelated crash", undefined), null);
});

test("AgentRun: task prompts map shell steps onto the aideos tools", () => {
  const p = runTaskPrompt("t-9", "Run `aideos design build demo` until PASS.");
  assert.match(p, /task t-9/);
  assert.match(p, /aideos_design_build/);
  assert.match(p, /Run `aideos design build demo` until PASS\.$/);
});

test("AgentRun: design tools only touch a film's design spec and visuals", () => {
  const writable = /^(design\/design\.json|visuals\/[a-z0-9-]+\.svg)$/;
  assert.match(resolveFilmFile("speculative-decoding-designed", "design/design.json", writable), /speculative-decoding-designed\/design\/design\.json$/);
  assert.match(resolveFilmFile("speculative-decoding-designed", "./visuals/road-2.svg", writable), /visuals\/road-2\.svg$/);
  for (const bad of ["film.json", "../../package.json", "visuals/../film.json", "visuals/Road.svg", "design/base-film.json"]) {
    assert.throws(() => resolveFilmFile("speculative-decoding-designed", bad, writable), /not a file this tool may touch/, bad);
  }
  assert.throws(() => resolveFilmFile("../etc", "design/design.json", writable), /not a film id/);
  assert.throws(() => resolveFilmFile("no-such-film", "design/design.json", writable), /no film/);
});
