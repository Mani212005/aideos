/**
 * File Description: Tests for the live work view (thinking and command streaming across Claude, Codex, OpenCode, and Antigravity drivers, LiveActivityStore coalescing/redaction/durations, plain command descriptions, silence notices) and the plain-language error box translator.
 * Inputs and outputs: stand-in driver scripts, synthetic RunEvents, and raw model/system error strings -> structured live activity snapshots and plain three-part user errors.
 * Used by: npm test.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { acpDriver } from "../agentRun/acpDriver";
import { claudeChatDriver } from "../agentRun/claudeChatDriver";
import { codexChatDriver } from "../agentRun/codexChatDriver";
import type { Job } from "../agentRun/connectionTypes";
import type { RunEvent } from "../agentRun/driver";
import { teamDesk } from "../testSupport/teamDesk";
import { LiveActivityStore } from "./liveActivity";
import {
  activeCommandLabel,
  describeLiveCommand,
  formatBriefDuration,
  formatSignOfLifeAge,
  MAKER_THINKING_SUPPORT,
  silenceNotice,
} from "./liveActivityTypes";
import { explainError, plainErrorSummary } from "../../editor/src/components/chat/plainError";
import { plainStoryboardError } from "../../src/storyboard/storyboardSlots";

test("describeLiveCommand gives plain labels and plain sentences for hard commands", () => {
  assert.deepEqual(describeLiveCommand("aideos_write_storyboard_frame", { order: 9, plannedCount: 16 }), {
    label: "Drawing picture 9 of 16",
    plainNote: "Draws and checks one storyboard picture.",
  });
  assert.deepEqual(describeLiveCommand("aideos_give_job", { job: "pictures" }), {
    label: "Starting Pictures",
    plainNote: "Assigns the next piece of work to a role on the team.",
  });
  assert.deepEqual(describeLiveCommand("aideos_design_build"), {
    label: "Building the film design",
    plainNote: "Compiles the drawings into playable film shots.",
  });
  assert.deepEqual(describeLiveCommand("execute"), {
    label: "Running a helper script",
    plainNote: "Runs a short sandboxed script to call aideos film tools.",
  });
  const unknown = describeLiveCommand("custom_check_alpha");
  assert.equal(unknown.label, "Custom check alpha");
  assert.ok(unknown.plainNote && unknown.plainNote.length > 10, "unknown command gets a plain sentence");
});

test("describeLiveCommand strips folder paths to file names only and maps prefixed MCP tool titles", () => {
  const geminiFile = describeLiveCommand(
    "File ../../../../../../var/folders/s1/7v01lc2s6rzgv828/T/chat_ac7b5feca160131a/.aideos_gemini/antigravity/look_at_film.json",
  );
  assert.equal(geminiFile.label, "Reading look_at_film.json");
  assert.equal(geminiFile.label.includes("/"), false);
  assert.equal(geminiFile.label.includes(".."), false);
  assert.equal(geminiFile.label.includes("var"), false);

  const geminiRead = describeLiveCommand("Read File /tmp/private/work/deep/script.md");
  assert.equal(geminiRead.label, "Reading script.md");

  const geminiColon = describeLiveCommand("File: ../../../../../../var/folders/s1/abc/look_at_film.json (lines 1-40)");
  assert.equal(geminiColon.label, "Reading look_at_film.json");
  assert.equal(geminiColon.label.includes("/"), false);

  const geminiWrite = describeLiveCommand("Write /Users/someone/videos/demo/scene.svg");
  assert.equal(geminiWrite.label, "Writing scene.svg");
  assert.equal(geminiWrite.label.includes("/"), false);

  const mcpLook = describeLiveCommand("MCP Tool aideos_look_at_film");
  assert.equal(mcpLook.label, "Looking at the film");

  const mcpSpaced = describeLiveCommand("MCP Tool aideos edit context");
  assert.equal(mcpSpaced.label, "Listening to the timeline");

  const mcpDoubleUnderscore = describeLiveCommand("mcp__aideos__aideos_look_at_film");
  assert.equal(mcpDoubleUnderscore.label, "Looking at the film");

  const mcpRead = describeLiveCommand("MCP Tool aideos_read_file", { path: "videos/hello-scene/visuals/hero.svg" });
  assert.equal(mcpRead.label, "Reading hero.svg");
  assert.equal(mcpRead.label.includes("/"), false);

  const barePath = describeLiveCommand("../../../../var/folders/tmp/read_file.json");
  assert.equal(barePath.label, "Reading read_file.json");
  assert.equal(barePath.label.includes("/"), false);

  const fallbackWithPath = describeLiveCommand("inspect_asset /var/folders/tmp/nested/frame_01.png");
  assert.equal(fallbackWithPath.label.includes("/"), false);
  assert.equal(fallbackWithPath.label.includes("var"), false);
  assert.match(fallbackWithPath.label, /frame_01\.png/);
});

test("MAKER_THINKING_SUPPORT honestly describes all four official maker interfaces", () => {
  assert.equal(MAKER_THINKING_SUPPORT.claude, "summary");
  assert.equal(MAKER_THINKING_SUPPORT.codex, "summary");
  assert.equal(MAKER_THINKING_SUPPORT.agy, "summary");
  assert.equal(MAKER_THINKING_SUPPORT.opencode, "model_dependent");
});

test("durations, sign-of-life ages, and silence notices format cleanly", () => {
  assert.equal(formatBriefDuration(4200), "4s");
  assert.equal(formatBriefDuration(72_000), "1m 12s");
  assert.equal(formatBriefDuration(120_000), "2m");
  assert.equal(formatSignOfLifeAge(1), "just now");
  assert.equal(formatSignOfLifeAge(14), "14s ago");
  assert.equal(silenceNotice(20), null);
  const soft = silenceNotice(65);
  assert.equal(soft?.tone, "soft");
  assert.match(soft?.text ?? "", /No sign of life for 1m 5s/);
  const warn = silenceNotice(150);
  assert.equal(warn?.tone, "warn");
  assert.match(warn?.text ?? "", /Silent for 2m 30s/);
});

test("LiveActivityStore coalesces thoughts, redacts secrets, tracks command duration, and closes on endRun", () => {
  const store = new LiveActivityStore();
  const seen: number[] = [];
  const off = store.subscribeAll((snap) => seen.push(snap.entries.length));

  store.startRun({
    filmId: "harbor-film",
    runId: "work-1",
    wishId: "wish-1",
    agent: "claude",
    model: "opus",
    effort: "high",
    job: "pictures",
    now: "2027-01-02T04:00:00.000Z",
  });

  store.recordEvent("harbor-film", "work-1", { type: "thought", text: "Planning ", kind: "summary" }, "2027-01-02T04:00:01.000Z");
  store.recordEvent("harbor-film", "work-1", { type: "thought", text: "picture 9.", kind: "summary" }, "2027-01-02T04:00:02.000Z");
  store.recordEvent(
    "harbor-film",
    "work-1",
    {
      type: "tool",
      id: "t1",
      title: "aideos_write_storyboard_frame",
      status: "in_progress",
      input: { order: 9, plannedCount: 16, apiKey: "sk-1234567890abcdef" },
    },
    "2027-01-02T04:00:03.000Z",
  );

  assert.equal(activeCommandLabel(store.snapshot("harbor-film"), "wish-1"), "Drawing picture 9 of 16");

  store.recordEvent(
    "harbor-film",
    "work-1",
    {
      type: "tool",
      id: "t1",
      title: "aideos_write_storyboard_frame",
      status: "completed",
      output: "Saved frame 9 with Bearer supersecrettoken12345678",
    },
    "2027-01-02T04:00:15.000Z",
  );

  store.recordEvent("harbor-film", "work-1", { type: "thought", text: "Checking result.", kind: "summary" }, "2027-01-02T04:00:16.000Z");
  store.recordEvent("harbor-film", "work-1", { type: "blocked", title: "bash" }, "2027-01-02T04:00:17.000Z");
  store.endRun("harbor-film", "work-1", true, "2027-01-02T04:00:18.000Z");
  off();

  const snap = store.snapshot("harbor-film");
  assert.equal(snap.runs[0].active, false);
  assert.equal(snap.entries.length, 4);
  assert.equal(snap.entries[0].entryKind, "thought");
  if (snap.entries[0].entryKind === "thought") {
    assert.equal(snap.entries[0].thought.text, "Planning picture 9.");
    assert.equal(snap.entries[0].thought.kind, "summary");
  }
  assert.equal(snap.entries[1].entryKind, "command");
  if (snap.entries[1].entryKind === "command") {
    assert.equal(snap.entries[1].step.label, "Drawing picture 9 of 16");
    assert.equal(snap.entries[1].step.status, "done");
    assert.equal(snap.entries[1].step.durationMs, 12_000);
    assert.ok(snap.entries[1].step.args?.includes("[redacted]"), "secret key redacted from args");
    assert.ok(!snap.entries[1].step.args?.includes("sk-1234567890abcdef"));
    assert.ok(snap.entries[1].step.answer?.includes("[redacted]"), "bearer token redacted from answer");
    assert.ok(!snap.entries[1].step.answer?.includes("supersecrettoken"));
  }
  assert.equal(snap.entries[2].entryKind, "thought");
  assert.equal(snap.entries[3].entryKind, "command");
  if (snap.entries[3].entryKind === "command") {
    assert.equal(snap.entries[3].step.status, "blocked");
  }
  assert.equal(activeCommandLabel(snap, "wish-1"), null);
  assert.ok(seen.length >= 3);
});

test("claudeChatDriver emits thinking_delta thoughts and tool_result answers", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-live-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, "claude"),
    `#!${process.execPath}
const say = (o) => console.log(JSON.stringify(o));
say({ type: "system", subtype: "init", session_id: "s-live" });
say({ type: "stream_event", event: { type: "message_start" } });
say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Check scene 1 first." } } });
say({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu-1", name: "mcp__aideos__aideos_design_check", input: { filmId: "demo" } }] } });
say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu-1", content: [{ type: "text", text: "PASS: 0 faults" }], is_error: false }] } });
say({ type: "result", subtype: "success", is_error: false, result: "All checked.", session_id: "s-live" });
`,
    { mode: 0o755 },
  );
  const events: RunEvent[] = [];
  const outcome = await claudeChatDriver.run(
    { agent: "claude", prompt: "check", mcpUrl: "http://127.0.0.1:1/", scratch: dir, env: { ...process.env, PATH: dir }, conversation: {}, timeoutMs: 20_000, killGraceMs: 100, cancelWaitMs: 100, idleTimeoutMs: 20_000 },
    (e) => events.push(e),
    new AbortController().signal,
  );
  assert.equal(outcome.ok, true);
  assert.ok(events.some((e) => e.type === "thought" && e.text === "Check scene 1 first." && e.kind === "summary"));
  assert.ok(events.some((e) => e.type === "tool" && e.status === "completed" && e.output === "PASS: 0 faults"));
});

test("codexChatDriver emits reasoning summaries and mcpToolCall answers", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-live-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, "codex"),
    `#!${process.execPath}
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const say = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") return say({ id: req.id, result: {} });
  if (req.method === "mcpServerStatus/list") return say({ id: req.id, result: { data: [{ name: "aideos", runtimeStatus: "running", tools: { aideos_design_build: {} } }] } });
  if (req.method === "thread/start") return say({ id: req.id, result: { thread: { id: "th-1" } } });
  if (req.method === "turn/start") {
    say({ id: req.id, result: { turn: { id: "turn-1" } } });
    say({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: "turn-1", itemId: "r1", summaryIndex: 0, delta: "Reviewing timeline beats." } });
    say({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { id: "mc1", type: "mcpToolCall", server: "aideos", tool: "aideos_design_build", arguments: { filmId: "demo" } } } });
    say({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { id: "mc1", type: "mcpToolCall", server: "aideos", tool: "aideos_design_build", status: "completed", result: { content: [{ type: "text", text: "BUILD PASS" }] } } } });
    say({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: "Built cleanly." } });
    say({ method: "turn/completed", params: { threadId: "th-1", turnId: "turn-1", turn: { status: "completed" } } });
  }
});
`,
    { mode: 0o755 },
  );
  const events: RunEvent[] = [];
  const outcome = await codexChatDriver.run(
    { agent: "codex", prompt: "build", mcpUrl: "http://127.0.0.1:1/", scratch: dir, env: { ...process.env, PATH: dir }, conversation: {}, timeoutMs: 20_000, killGraceMs: 100, cancelWaitMs: 100, idleTimeoutMs: 20_000 },
    (e) => events.push(e),
    new AbortController().signal,
  );
  assert.equal(outcome.ok, true);
  assert.ok(events.some((e) => e.type === "thought" && e.text === "Reviewing timeline beats." && e.kind === "summary"));
  assert.ok(events.some((e) => e.type === "tool" && e.status === "completed" && e.output === "BUILD PASS"));
});

test("acpDriver emits agent_thought_chunk and tool rawInput/rawOutput for OpenCode and Antigravity", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-live-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const makeFakeAcp = (name: string, version: string, mode: string) => {
    fs.writeFileSync(
      path.join(dir, name),
      `#!${process.execPath}
if (process.argv.includes("--version")) { console.log(${JSON.stringify(version)}); process.exit(0); }
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const say = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") return say({ id: req.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } }, agentInfo: { name: ${JSON.stringify(name)}, version: ${JSON.stringify(version)} } } });
  if (req.method === "session/new") return say({ id: req.id, result: { sessionId: "s-acp", modes: { currentModeId: ${JSON.stringify(mode)}, availableModes: [{ id: ${JSON.stringify(mode)}, name: ${JSON.stringify(mode)} }] } } });
  if (req.method === "session/prompt") {
    say({ method: "session/update", params: { sessionId: "s-acp", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Comparing frame framing." } } } });
    say({ method: "session/update", params: { sessionId: "s-acp", update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "aideos_write_storyboard_frame", status: "in_progress", rawInput: { order: 3, plannedCount: 8 } } } });
    say({ method: "session/update", params: { sessionId: "s-acp", update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed", rawOutput: "Frame 3 saved" } } });
    say({ method: "session/update", params: { sessionId: "s-acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
    return say({ id: req.id, result: { stopReason: "end_turn" } });
  }
});
`,
      { mode: 0o755 },
    );
  };
  makeFakeAcp("opencode", "2.5.1", "build");
  makeFakeAcp("agy", "1.6.7", "default");

  const ocEvents: RunEvent[] = [];
  const ocOut = await acpDriver.run(
    { agent: "opencode", prompt: "draw", mcpUrl: "http://127.0.0.1:1/", scratch: dir, env: { ...process.env, PATH: dir }, timeoutMs: 20_000, killGraceMs: 100, cancelWaitMs: 100, idleTimeoutMs: 20_000 },
    (e) => ocEvents.push(e),
    new AbortController().signal,
  );
  assert.equal(ocOut.ok, true);
  assert.ok(ocEvents.some((e) => e.type === "thought" && e.text === "Comparing frame framing." && e.kind === "full"));
  assert.ok(ocEvents.some((e) => e.type === "tool" && e.status === "in_progress" && e.input?.order === 3));
  assert.ok(ocEvents.some((e) => e.type === "tool" && e.status === "completed" && e.output === "Frame 3 saved"));

  const agyEvents: RunEvent[] = [];
  const agyOut = await acpDriver.run(
    { agent: "agy", prompt: "draw", mcpUrl: "http://127.0.0.1:1/", scratch: dir, env: { ...process.env, PATH: dir }, timeoutMs: 20_000, killGraceMs: 100, cancelWaitMs: 100, idleTimeoutMs: 20_000 },
    (e) => agyEvents.push(e),
    new AbortController().signal,
  );
  assert.equal(agyOut.ok, true);
  assert.ok(agyEvents.some((e) => e.type === "thought" && e.text === "Comparing frame framing." && e.kind === "summary"));
});

test("explainError turns raw model notes and schema faults into plain three-part guidance while keeping raw text", () => {
  const rawModelDump = [
    "Wave 1 worked: scenes 4 through 8 saved successfully, and only scene 9 timed out while fixing a text-validator issue.",
    "I'll check the board's actual frame list to detect any clobbering from parallel writes.",
    "stopped: the agent ran past its time limit or went silent",
    "Still at work: Pictures. What they do stays in the film. Not started any more: Pictures.",
  ].join("\n");

  const explained = explainError(rawModelDump, { kind: "team", hasChanges: true });
  assert.equal(explained.whatHappened, "The model stopped because it ran out of time or went silent.");
  assert.match(explained.whatIsSafe, /Everything already saved in your film and storyboard is safe\./);
  assert.match(explained.whatIsSafe, /Pictures is still finishing/);
  assert.equal(explained.whatToPress, "Press Go on to continue from where it stopped.");
  assert.equal(explained.raw, rawModelDump);
  assert.doesNotMatch(explained.whatHappened, /clobbering|text-validator|Wave 1/i);
  assert.equal(plainErrorSummary(rawModelDump), "The model stopped because it ran out of time or went silent.");

  const quota = explainError("OpenCode's free usage limit was reached (429).", { kind: "chat", hasAlternatives: true });
  assert.equal(quota.whatHappened, "This model reached its usage limit.");
  assert.equal(quota.whatIsSafe, "Your film was not changed.");
  assert.match(quota.whatToPress, /Pick another model below/);

  const schemaErr = explainError("ZodError: invalid_union at shots[0].blocks", { kind: "chat", hasChanges: false });
  assert.equal(schemaErr.whatHappened, "The model hit a check failure while updating the film and stopped.");
  assert.doesNotMatch(schemaErr.whatHappened, /ZodError|invalid_union/);
});

test("explainError keeps every Studio-authored plain error sentence verbatim and handles money separately from usage limits", () => {
  const studioMessages = [
    // connections.ts & agents.ts - money / paid balance
    "This model costs money and your OpenCode account has no money left. Use a free model, add credit there, or choose another maker.",
    "This model (deepseek/deepseek-flash) costs money and your OpenCode account has no money left. Use a free model, add credit there, or choose another maker.",
    "Your Claude account has no money left. Add some there, or choose another one.",
    "Your Claude account has no money left. Add credit there, or choose another maker.",
    // connections.ts & agents.ts - rate/usage limits & allowance
    "OpenCode's free models are used up for now. OpenCode does not say when they open again. Use another maker or try later.",
    "Claude hit its account's usage limit. Wait for it to reset, or choose another maker.",
    "DeepSeek V4.1 Flash Free hit its rate limit right now. Try another free model, or choose another maker.",
    "Allowance empty, back at 14:30.",
    "Allowance empty.",
    // connections.ts & agents.ts - model capability / availability / sign-in
    "DeepSeek V4.1 Flash Free cannot look at pictures. Choose a model that can see pictures, or choose another maker.",
    "DeepSeek V4.1 Flash Free cannot use the aideos tools. Try another free model, or choose another maker.",
    "DeepSeek V4.1 Flash Free is not offered in your region. Try another free model, or choose another maker.",
    "DeepSeek V4.1 Flash Free is no longer available on OpenCode. Try another free model, or choose another maker.",
    "DeepSeek V4.1 Flash Free is busy right now. Try another free model, or choose another maker.",
    "Sign in to Claude to continue.",
    "Sign in to OpenCode on the Connect screen of the Studio, then send this again.",
    "this looks like a model or login problem with Claude. Check that it is logged in, or choose another model.",
    // acpDriver.ts / chat.ts / teamRunner.ts / recordedIntent.ts
    "update OpenCode to 1.2.0 or newer",
    "OpenCode 1.0.0 is older than 1.2.0",
    "The agent ended without an answer or a change. Send it again to try once more.",
    "The Studio was closed while this was being done. Send it again.",
    "The agent could not start. Send it again in a moment.",
    "Claude stopped without an answer.",
    "Your disk is full. Free up disk space, then try again.",
    "The storyboard could not be drawn.",
    // Plain sentences containing "json" or "schema" must NOT be rewritten by overly broad patterns
    "The color schema for this chapter could not be loaded.",
    "The saved json note was left untouched.",
  ];

  for (const sentence of studioMessages) {
    const out = explainError(sentence, { kind: "chat", hasAlternatives: true });
    assert.equal(out.whatHappened, sentence, `Studio sentence must stay verbatim: ${sentence}`);
    if (/costs money|no money left/i.test(sentence)) {
      assert.doesNotMatch(out.whatToPress, /allowance|reset|wait/i, `Money error must not say wait for reset: ${sentence}`);
      assert.match(out.whatToPress, /free model/i, `Money error should offer a free model first: ${sentence}`);
    }
  }

  // Raw provider money errors (402 / insufficient balance / credit / billing) become their own money case, never usage limit.
  for (const rawMoney of [
    "HTTP 402 Payment Required",
    "Insufficient balance",
    "Your credit balance is too low to access the API.",
    "billing hard limit reached",
  ]) {
    const out = explainError(rawMoney, { kind: "chat", hasAlternatives: true });
    assert.match(out.whatHappened, /costs money.*balance is empty/i, `Raw money error should map to money case: ${rawMoney}`);
    assert.doesNotMatch(out.whatHappened, /usage limit/i);
    assert.doesNotMatch(out.whatToPress, /allowance|reset|wait/i);
    assert.match(out.whatToPress, /free model/i);
  }

  // Team runner trailer lines ("Still at work" / TAKEN_BACK) preserve the plain core sentence cleanly.
  const withTrailer = "Claude stopped without an answer.\nStill at work: Script.";
  const trailerOut = explainError(withTrailer, { kind: "team" });
  assert.equal(trailerOut.whatHappened, "Claude stopped without an answer.");
  assert.match(trailerOut.whatIsSafe, /Script is still finishing/);
});

test("live view and plain errors work for a solo worker (All jobs, one session, no Lead role tag)", async (t) => {
  const film = "solo-live-view-test";
  const store = new LiveActivityStore();
  const workMeta = new Map<string, { filmId: string; wishId: string; job: Job; solo: boolean }>();
  let releaseTurn!: (ok: boolean, output: string) => void;
  let emitEvent!: (event: RunEvent) => void;
  let started!: () => void;
  const turnStarted = new Promise<void>((resolve) => { started = resolve; });

  const desk = await teamDesk(
    t,
    film,
    {
      runSeat: async (options, onEvent, _onNote, signal) => {
        const workId = new URL(options.mcpUrl).searchParams.get("work")!;
        const meta = workMeta.get(workId)!;
        store.startRun({
          filmId: meta.filmId,
          runId: workId,
          wishId: meta.wishId,
          agent: options.agent,
          model: options.model,
          effort: options.effort,
          ...(meta.solo ? {} : { job: meta.job }),
        });
        emitEvent = (event) => {
          store.recordEvent(meta.filmId, workId, event);
          onEvent(event);
        };
        started();
        const result = await new Promise<{ ok: boolean; output: string; cancelled?: boolean }>((resolve) => {
          releaseTurn = (ok, output) => resolve({ ok, output });
          signal.addEventListener("abort", () => resolve({ ok: false, output: "", cancelled: true }), { once: true });
        });
        store.endRun(meta.filmId, workId, result.ok && !result.cancelled);
        return {
          ok: result.ok && !result.cancelled,
          cancelled: Boolean(result.cancelled),
          stop: result.cancelled ? "cancelled" : result.ok ? "end_turn" : "error",
          exitCode: result.ok ? 0 : 1,
          output: result.output,
        };
      },
    },
    { solo: true },
  );

  desk.runner.listenAll((filmId, works) => {
    for (const work of works) {
      workMeta.set(work.id, { filmId, wishId: work.by ?? work.id, job: work.job, solo: work.solo === true });
    }
  });

  const lead = await desk.runner.start(film, "orchestrator", "Make a short explainer film");
  await turnStarted;
  assert.equal(lead.solo, true, "single-model team starts one solo worker");
  assert.equal(desk.runner.list(film).length, 1, "solo worker spawns no child jobs");

  emitEvent({ type: "thought", text: "Planning picture 4 and pacing.", kind: "summary" });
  emitEvent({
    type: "tool",
    id: "solo-t1",
    title: "aideos_write_storyboard_frame",
    status: "in_progress",
    input: { order: 4, plannedCount: 8 },
  });

  const midSnap = store.snapshot(film);
  assert.equal(activeCommandLabel(midSnap, lead.id), "Drawing picture 4 of 8");
  assert.equal(midSnap.runs.length, 1);
  assert.equal(midSnap.runs[0].wishId, lead.id);
  assert.equal(midSnap.runs[0].job, undefined, "solo worker run is not mislabelled as Lead");
  assert.equal(midSnap.entries.length, 2);
  for (const entry of midSnap.entries) {
    if (entry.entryKind === "thought") {
      assert.equal(entry.thought.wishId, lead.id);
      assert.equal(entry.thought.job, undefined);
    } else {
      assert.equal(entry.step.wishId, lead.id);
      assert.equal(entry.step.job, undefined);
    }
  }

  emitEvent({
    type: "tool",
    id: "solo-t1",
    title: "aideos_write_storyboard_frame",
    status: "completed",
    output: "Frame 4 saved",
  });

  const rawFailure = "Wave 1 worked cleanly, then text-validator failed due to clobbering during parallel writes.";
  releaseTurn(false, rawFailure);
  await desk.until((works) => works.some((w) => w.id === lead.id && w.state === "failed"));

  const finalSnap = store.snapshot(film);
  assert.equal(finalSnap.runs[0].active, false);
  assert.equal(activeCommandLabel(finalSnap, lead.id), null);
  assert.equal(finalSnap.entries.length, 2, "thinking and command history stay visible under All jobs after stop");

  const failedLead = desk.runner.list(film).find((w) => w.id === lead.id)!;
  const explained = explainError(failedLead.result, { kind: "team", hasChanges: false });
  assert.equal(explained.whatHappened, "The model hit a check failure while updating the film and stopped.");
  assert.equal(plainErrorSummary(failedLead.result), explained.whatHappened);
  assert.doesNotMatch(explained.whatHappened, /clobbering|text-validator|Wave 1/i);
  assert.equal(explained.raw, rawFailure);
});

test("chat/team errors and storyboard errors use the exact same plain sentences and always name the real button", () => {
  const cases = [
    "Wave 1 worked: scenes 4 through 8 saved. I'll check for clobbering.\nstopped: the agent ran past its time limit or went silent",
    "ZodError: invalid_type at path [\"frames\", 0, \"order\"]",
    "aideos_write_storyboard_frame failed: viewBox mismatch",
    "The Studio was restarted while the storyboard was drawing.",
    "HTTP 402 Payment Required",
    "OpenCode's free usage limit was reached (429).",
    "This model costs money and your OpenCode account has no money left. Use a free model, add credit there, or choose another maker.",
    "Your disk is full. Free up disk space, then try again.",
    "Sign in to Claude to continue.",
  ];
  for (const raw of cases) {
    assert.equal(
      plainStoryboardError(raw),
      explainError(raw, { kind: "team" }).whatHappened,
      `Storyboard and chat/team must say the exact same plain sentence for: ${raw}`,
    );
  }

  // Naming the button that is actually shown (and never naming a button that is absent).
  const tryAgain = explainError("ZodError: bad", { kind: "storyboard", retryLabel: "Try again" });
  assert.match(tryAgain.whatToPress, /Press Try again/);
  assert.doesNotMatch(tryAgain.whatToPress, /Go on/);

  const drawMissing = explainError("ZodError: bad", { kind: "storyboard", retryLabel: "Draw 3 missing pictures" });
  assert.match(drawMissing.whatToPress, /Press Draw 3 missing pictures/);

  const goOn = explainError("ZodError: bad", { kind: "team", retryLabel: "Go on" });
  assert.match(goOn.whatToPress, /Press Go on/);

  const noRetryBtn = explainError("ZodError: bad", { kind: "team", retryLabel: null });
  assert.doesNotMatch(noRetryBtn.whatToPress, /Go on|Try again|Send again/);
  assert.match(noRetryBtn.whatToPress, /Send a new message below/);
});

test("all four makers mark error tool results as failed without misclassifying ordinary answers containing the word error", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tool-err-all-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const mcpValidationError =
    "Error: MCP error -32602: Input validation error for tool aideos_edit_context: Invalid input: expected string, received undefined at slug\n    at <program>:1:14";
  const ordinaryWithWordError = "The film has 3 scenes and mentions how an error in the script was fixed.";
  const jsonOkWithErrorWord = JSON.stringify({ slug: "demo", note: "No error found", error: null, errors: [] });
  const jsonErrorBody = JSON.stringify({ slug: "demo", applied: false, error: "This rev is not one aideos_edit_context gave lately." });

  // 1. OpenCode & Antigravity (ACP): outer status "completed" wrapping an inner error vs ordinary answers
  const makeFakeAcp = (name: string, version: string, mode: string) => {
    fs.writeFileSync(
      path.join(dir, name),
      `#!${process.execPath}
if (process.argv.includes("--version")) { console.log(${JSON.stringify(version)}); process.exit(0); }
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const say = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") return say({ id: req.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } }, agentInfo: { name: ${JSON.stringify(name)}, version: ${JSON.stringify(version)} } } });
  if (req.method === "session/new") return say({ id: req.id, result: { sessionId: "s-err", modes: { currentModeId: ${JSON.stringify(mode)}, availableModes: [{ id: ${JSON.stringify(mode)}, name: ${JSON.stringify(mode)} }] } } });
  if (req.method === "session/prompt") {
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "tool_call", toolCallId: "t-bad-1", title: "execute", status: "in_progress", rawInput: { code: "return await tools.aideos.aideos_edit_context({filmId:\\"demo\\"})" } } } });
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "tool_call_update", toolCallId: "t-bad-1", status: "completed", rawOutput: ${JSON.stringify(mcpValidationError)} } } });
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "tool_call", toolCallId: "t-bad-2", title: "aideos_edit_film", status: "in_progress", rawInput: { slug: "demo" } } } });
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "tool_call_update", toolCallId: "t-bad-2", status: "completed", rawOutput: ${JSON.stringify(jsonErrorBody)} } } });
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "tool_call", toolCallId: "t-ok-1", title: "aideos_get_film", status: "in_progress", rawInput: { slug: "demo" } } } });
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "tool_call_update", toolCallId: "t-ok-1", status: "completed", rawOutput: ${JSON.stringify(ordinaryWithWordError)} } } });
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "tool_call", toolCallId: "t-ok-2", title: "aideos_edit_context", status: "in_progress", rawInput: { slug: "demo" } } } });
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "tool_call_update", toolCallId: "t-ok-2", status: "completed", rawOutput: ${JSON.stringify(jsonOkWithErrorWord)} } } });
    say({ method: "session/update", params: { sessionId: "s-err", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
    return say({ id: req.id, result: { stopReason: "end_turn" } });
  }
});
`,
      { mode: 0o755 },
    );
  };
  makeFakeAcp("opencode", "2.5.1", "build");
  makeFakeAcp("agy", "1.6.7", "default");

  for (const agent of ["opencode", "agy"] as const) {
    const events: RunEvent[] = [];
    const out = await acpDriver.run(
      { agent, prompt: "check", mcpUrl: "http://127.0.0.1:1/", scratch: dir, env: { ...process.env, PATH: dir }, timeoutMs: 20_000, killGraceMs: 100, cancelWaitMs: 100, idleTimeoutMs: 20_000 },
      (e) => events.push(e),
      new AbortController().signal,
    );
    assert.equal(out.ok, true);
    const doneOf = (id: string) => events.filter((e): e is Extract<RunEvent, { type: "tool" }> => e.type === "tool" && e.id === id).pop();
    assert.equal(doneOf("t-bad-1")?.status, "failed", `${agent}: wrapped MCP validation error must be failed`);
    assert.equal(doneOf("t-bad-2")?.status, "failed", `${agent}: JSON { error } tool result must be failed`);
    assert.equal(doneOf("t-ok-1")?.status, "completed", `${agent}: prose mentioning "error" must stay completed`);
    assert.equal(doneOf("t-ok-2")?.status, "completed", `${agent}: JSON with error:null and "error" in note must stay completed`);
  }

  // 2. Claude Code: tool_result without is_error wrapping an inner JSON error or MCP error vs ordinary prose
  fs.writeFileSync(
    path.join(dir, "claude"),
    `#!${process.execPath}
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s-cl" }));
console.log(JSON.stringify({ type: "assistant", message: { content: [
  { type: "tool_use", id: "cl-bad", name: "mcp__aideos__aideos_edit_film", input: { slug: "demo" } },
  { type: "tool_use", id: "cl-ok", name: "mcp__aideos__aideos_get_film", input: { slug: "demo" } },
] } }));
console.log(JSON.stringify({ type: "user", message: { content: [
  { type: "tool_result", tool_use_id: "cl-bad", is_error: false, content: ${JSON.stringify(jsonErrorBody)} },
  { type: "tool_result", tool_use_id: "cl-ok", is_error: false, content: ${JSON.stringify(ordinaryWithWordError)} },
] } }));
console.log(JSON.stringify({ type: "result", is_error: false, result: "Done." }));
`,
    { mode: 0o755 },
  );
  const clEvents: RunEvent[] = [];
  await claudeChatDriver.run(
    { agent: "claude", prompt: "check", mcpUrl: "http://127.0.0.1:1/", scratch: dir, env: { ...process.env, PATH: dir }, conversation: {}, timeoutMs: 20_000, killGraceMs: 100, cancelWaitMs: 100, idleTimeoutMs: 20_000 },
    (e) => clEvents.push(e),
    new AbortController().signal,
  );
  const clDone = (id: string) => clEvents.filter((e): e is Extract<RunEvent, { type: "tool" }> => e.type === "tool" && e.id === id).pop();
  assert.equal(clDone("cl-bad")?.status, "failed", "claude: JSON error inside tool_result must be failed");
  assert.equal(clDone("cl-ok")?.status, "completed", "claude: prose mentioning 'error' must stay completed");

  // 3. Codex: mcpToolCall status "completed" with result.isError or JSON error vs ordinary prose
  fs.writeFileSync(
    path.join(dir, "codex"),
    `#!${process.execPath}
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const say = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") return say({ id: req.id, result: {} });
  if (req.method === "mcpServerStatus/list") return say({ id: req.id, result: { data: [{ name: "aideos", runtimeStatus: "running", tools: { aideos_edit_film: {}, aideos_get_film: {} } }] } });
  if (req.method === "thread/start") return say({ id: req.id, result: { thread: { id: "th-e" } } });
  if (req.method === "turn/start") {
    say({ id: req.id, result: { turn: { id: "turn-e" } } });
    say({ method: "item/started", params: { threadId: "th-e", turnId: "turn-e", item: { id: "cx-bad", type: "mcpToolCall", server: "aideos", tool: "aideos_edit_film", arguments: { slug: "demo" } } } });
    say({ method: "item/completed", params: { threadId: "th-e", turnId: "turn-e", item: { id: "cx-bad", type: "mcpToolCall", server: "aideos", tool: "aideos_edit_film", status: "completed", result: { content: [{ type: "text", text: ${JSON.stringify(mcpValidationError)} }] } } } });
    say({ method: "item/started", params: { threadId: "th-e", turnId: "turn-e", item: { id: "cx-iserr", type: "mcpToolCall", server: "aideos", tool: "aideos_edit_film", arguments: { slug: "demo" } } } });
    say({ method: "item/completed", params: { threadId: "th-e", turnId: "turn-e", item: { id: "cx-iserr", type: "mcpToolCall", server: "aideos", tool: "aideos_edit_film", status: "completed", result: { isError: true, content: [{ type: "text", text: "Shot 9 missing." }] } } } });
    say({ method: "item/started", params: { threadId: "th-e", turnId: "turn-e", item: { id: "cx-ok", type: "mcpToolCall", server: "aideos", tool: "aideos_get_film", arguments: { slug: "demo" } } } });
    say({ method: "item/completed", params: { threadId: "th-e", turnId: "turn-e", item: { id: "cx-ok", type: "mcpToolCall", server: "aideos", tool: "aideos_get_film", status: "completed", result: { content: [{ type: "text", text: ${JSON.stringify(ordinaryWithWordError)} }] } } } });
    say({ method: "item/agentMessage/delta", params: { threadId: "th-e", turnId: "turn-e", itemId: "m1", delta: "Done." } });
    say({ method: "turn/completed", params: { threadId: "th-e", turnId: "turn-e", turn: { status: "completed" } } });
  }
});
`,
    { mode: 0o755 },
  );
  const cxEvents: RunEvent[] = [];
  await codexChatDriver.run(
    { agent: "codex", prompt: "check", mcpUrl: "http://127.0.0.1:1/", scratch: dir, env: { ...process.env, PATH: dir }, conversation: {}, timeoutMs: 20_000, killGraceMs: 100, cancelWaitMs: 100, idleTimeoutMs: 20_000 },
    (e) => cxEvents.push(e),
    new AbortController().signal,
  );
  const cxDone = (id: string) => cxEvents.filter((e): e is Extract<RunEvent, { type: "tool" }> => e.type === "tool" && e.id === id).pop();
  assert.equal(cxDone("cx-bad")?.status, "failed", "codex: wrapped MCP error text must be failed");
  assert.equal(cxDone("cx-iserr")?.status, "failed", "codex: result.isError=true must be failed");
  assert.equal(cxDone("cx-ok")?.status, "completed", "codex: prose mentioning 'error' must stay completed");

  // 4. LiveActivityStore also marks a completed tool event carrying an inner error as failed
  const store = new LiveActivityStore();
  store.startRun({ filmId: "f1", runId: "r1", wishId: "w1", agent: "opencode", now: "2027-01-02T10:00:00.000Z" });
  store.recordEvent("f1", "r1", { type: "tool", id: "e1", title: "aideos_edit_context", status: "completed", output: mcpValidationError }, "2027-01-02T10:00:01.000Z");
  store.recordEvent("f1", "r1", { type: "tool", id: "e2", title: "aideos_get_film", status: "completed", output: ordinaryWithWordError }, "2027-01-02T10:00:02.000Z");
  const snap = store.snapshot("f1");
  const steps = snap.entries.filter((e): e is Extract<typeof e, { entryKind: "command" }> => e.entryKind === "command").map((e) => e.step);
  assert.equal(steps[0]?.status, "failed");
  assert.equal(steps[1]?.status, "done");
});
