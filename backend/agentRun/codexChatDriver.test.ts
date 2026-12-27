/**
 * File Description: Exercises the ChatGPT film chat against a local app-server stand-in.
 * Inputs and outputs: Scripted protocol messages -> streamed events, refusal, interruption and error assertions.
 * Used by: the backend unit suite.
 */
import "../testSupport/fixtureVideosDir";
import { AgentRunner } from "./runner";
import { sendMessage, viewChat } from "../studioChat/chat";
import { readPackageFilm } from "../pipeline/filmStore";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { codexChatDriver } from "./codexChatDriver";
import type { RunEvent } from "./driver";

const server = `#!/usr/bin/env node
const send = packet => console.log(JSON.stringify(packet));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params, result } = JSON.parse(line);
  const reply = result => send({ id, result });
  const event = (method, data) => send({ method, params: { threadId: "thread", turnId: "turn", ...data } });
  const assert = require("node:assert/strict");
  if (method === "initialize") {
    assert.equal(process.argv[2], "app-server");
    if (!process.env.LOG) assert.ok(process.argv.some(arg => arg.includes("http://localhost/api/mcp?film=example")));
    reply({});
  } else if (method === "thread/start" || method === "thread/resume") {
    if (process.env.LOG) {
      require("node:fs").appendFileSync(process.env.LOG, JSON.stringify({method,cwd:process.cwd()})+"\\n");
      if (method === "thread/resume") return send({id,error:{code:-32600,message:"no rollout found for thread id thread"}});
    }
    assert.equal(method, process.env.RESUME ? "thread/resume" : "thread/start");
    assert.equal(params.threadId, process.env.RESUME);
    assert.equal(params.sandbox, "read-only");
    assert.equal(params.config["mcp_servers.other.enabled"], false);
    reply({ thread: { id: "thread" } });
  } else if (method === "mcpServerStatus/list") {
    reply({ data: [{ name: "other", runtimeStatus: params.threadId ? "disabled" : "connected", tools: {} },
      { name: "aideos", tools: { aideos_edit_film: {} } }] });
  } else if (method === "turn/start") {
    if (process.env.LOG) require("node:fs").appendFileSync(process.env.LOG,JSON.stringify({prompt:params.input[0].text})+"\\n");
    else assert.equal(params.model, "picked");
    if (!process.env.LOG) assert.equal(params.effort, "low");
    reply({ turn: { id: "turn" } });
    if (params.input[0].text === "limit") {
      event("account/rateLimits/updated", { rateLimits: { primary: {usedPercent: 3, resetsAt: 100}, secondary: {usedPercent: 100, resetsAt: 200} } });
      event("turn/completed", {turn: {status: "failed", error: {message: "usage limit"}}});
      return;
    }
    event("item/agentMessage/delta", {itemId: "note", delta: "looking"});
    event("item/completed", {item: {id: "note", type: "agentMessage", text: "looking"}});
    event("item/started", {item:{type:"mcpToolCall",server:"aideos",tool:"aideos_edit_film",id:"tool"}});
    event("item/agentMessage/delta", {itemId: "msg", delta: "hello"});
    if (params.input[0].text !== "stop") send({id: 44, method: "item/commandExecution/requestApproval", params: {}});
  } else if (id === 44) {
    assert.equal(result.decision, "decline");
    event("item/completed", {item: {id: "msg", type: "agentMessage", text: "hello"}});
    event("turn/completed", {turn: {status: "completed"}});
  } else if (method === "turn/interrupt") {
    assert.deepEqual(params, {threadId:"thread", turnId:"turn"});
    require("node:fs").writeFileSync("interrupt", "yes");
    reply({});
    event("turn/completed", {turn:{status:"interrupted"}});
  }
});`;

test("Codex chat streams, resumes, refuses shell, interrupts and reports the empty window", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-app-server-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  fs.writeFileSync(path.join(scratch, "codex"), server, { mode: 0o755 });
  const events: RunEvent[] = [];
  const run = (prompt: string, session?: string) => {
    const controller = new AbortController();
    return codexChatDriver.run({
      scratch, prompt, agent: "codex", conversation: { session }, model: "picked", effort: "low",
      env: { PATH: scratch + path.delimiter + process.env.PATH, RESUME: session },
      mcpUrl: "http://localhost/api/mcp?film=example", timeoutMs: 5000, idleTimeoutMs: 4000, killGraceMs: 100, cancelWaitMs: 500,
    }, event => {
      events.push(event);
      if (prompt === "stop" && event.type === "text") controller.abort();
    }, controller.signal);
  };
  const first = await run("edit");
  assert.equal(first.output, "hello");
  assert.equal(first.errorText, undefined);
  assert.deepEqual(events.map(e => e.type), ["session", "text", "tool", "text", "blocked"]);
  assert.equal((await run("stop", "thread")).stop, "cancelled");
  assert.equal(fs.readFileSync(path.join(scratch, "interrupt"), "utf8"), "yes");
  assert.match((await run("limit")).errorText!, /usage limit.*1970-01-01T00:03:20/);
});

test("a missing Codex thread starts fresh once with the previous messages", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-lost-thread-"));
  const log = path.join(dir, "calls");
  const film = "codex-lost-thread";
  writeFixtureFilm(film, { ...readPackageFilm("hello-scene")!, id: film });
  fs.writeFileSync(path.join(dir, "codex"), server.replace("#!/usr/bin/env node", "#!" + process.execPath), { mode: 0o755 });
  const runner = new AgentRunner(path.join(dir, "choice.json"), { env: { PATH: dir, LOG: log }, chatDefault: "codex" });
  runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 1 });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const text of ["remember apricot", "which fruit"]) {
    sendMessage(film, { id: "m-test-" + text.length, text, pictures: [] }, runner);
    await runner.whenIdle();
  }
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  t.after(() => fs.rmSync(calls[0].cwd, { recursive: true, force: true }));
  assert.deepEqual(calls.flatMap(call => call.method ?? []), ["thread/start", "thread/resume", "thread/start"]);
  assert.match(calls[calls.length - 1].prompt, /remember apricot[\s\S]*which fruit/);
  assert.equal(viewChat(film, runner).messages[1]?.state, "answered");
});
