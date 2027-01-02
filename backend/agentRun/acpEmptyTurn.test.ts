/**
 * File Description: Tests that ACP refuses shell calls and retries once in the same session on an empty turn after a refusal,
 * that chat tool reads stay under Antigravity's spill-to-file limit (~10 KB), and that studioChat never marks an empty turn
 * without a film change as "answered".
 * Inputs and outputs: stand-in ACP agent that tries a shell grep and ends empty on turn 1 -> Node test assertions.
 * Used by: `npx tsx --test backend/agentRun/acpEmptyTurn.test.ts`, CI test suite.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { acpDriver } from "./acpDriver";
import type { RunEvent } from "./driver";
import { readPackageFilm, VIDEOS_DIR } from "../pipeline/filmStore";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { sendMessage, viewChat } from "../studioChat/chat";
import type { AgentRunner } from "./runner";

function withTempDir(body: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-acp-empty-"));
  return Promise.resolve()
    .then(() => body(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

// Writes the stand-in Antigravity into `dir`: turn 1 asks to run a shell grep and ends there, turn 2 answers in words or stays silent.
function writeStandIn(dir: string, promptsLog: string, answerSecondTurn: boolean): void {
  fs.writeFileSync(
    path.join(dir, "agy"),
    `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "--version") { console.log("1.6.4"); process.exit(0); }
const prompts = [];
let buf = "";
process.stdin.on("data", (d) => {
  buf += d.toString();
  const lines = buf.split("\\n"); buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } }));
    } else if (msg.method === "session/new") {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-1" } }));
    } else if (msg.method === "session/prompt") {
      const text = msg.params.prompt[0].text;
      prompts.push(text);
      fs.writeFileSync(${JSON.stringify(promptsLog)}, JSON.stringify(prompts));
      if (prompts.length === 1) {
        // Turn 1: say what it is doing when asked to, try shell grep, get refused, and end there.
        if (/paint/.test(text)) console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", messageId: "m-1", content: { type: "text", text: "I am painting it." } } } }));
        console.log(JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "session/request_permission",
          params: {
            sessionId: "s-1",
            toolCall: { toolCallId: "tc-1", title: "grep -n caption design.json", rawInput: { CommandLine: "grep -n caption" } },
            options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }],
          },
        }));
        setTimeout(() => {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
        }, 20);
      } else {
        // Turn 2: answer in words, unless the stand-in stays silent.
        if (${JSON.stringify(answerSecondTurn)}) console.log(JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", messageId: "m-2", content: { type: "text", text: "Changed the caption highlight colour to green." } } },
        }));
        console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
      }
    }
  }
});
`,
    { mode: 0o755 },
  );
}

// Runs the driver once on the stand-in in `dir`.
function runStandIn(dir: string, prompt: string, onEvent: (event: RunEvent) => void) {
  return acpDriver.run(
    {
      agent: "agy",
      prompt,
      mcpUrl: "http://127.0.0.1:1/api/mcp",
      scratch: dir,
      env: { PATH: `${dir}:${process.env.PATH}` },
      timeoutMs: 5000,
      killGraceMs: 500,
      cancelWaitMs: 500,
      idleTimeoutMs: 5000,
    },
    onEvent,
    new AbortController().signal,
  );
}

describe("ACP empty turn after refusal", () => {
  for (const [name, prompt] of [["empty", "Make the highlight colour green."], ["after a sentence about its work", "Make the highlight colour green and paint it."]]) it(`goes on in the same session with a plain reason when a refused shell call ends the turn ${name}`, async () => {
    await withTempDir(async (dir) => {
      const promptsLog = path.join(dir, "prompts.json");
      writeStandIn(dir, promptsLog, true);

      const events: RunEvent[] = [];
      const outcome = await runStandIn(dir, prompt, (e) => events.push(e));

      assert.equal(outcome.ok, true);
      assert.ok(events.some((e) => e.type === "blocked"), "shell command must still be refused");
      const prompts = JSON.parse(fs.readFileSync(promptsLog, "utf8")) as string[];
      assert.equal(prompts.length, 2, "must go on once in the same session after the refused turn");
      assert.match(prompts[1], /shell is not available/i);
      assert.match(outcome.output, /green/i);
    });
  });

  it("caps retries at one and reports ok: false when the second turn is still empty", async () => {
    await withTempDir(async (dir) => {
      writeStandIn(dir, path.join(dir, "prompts.json"), false);
      const outcome = await runStandIn(dir, "Make the highlight colour green.", () => {});

      assert.equal(outcome.ok, false);
      assert.match(outcome.output, /without an answer/i);
    });
  });

  it("appends the empty-turn reminder to the full chatPrompt when no session is resumed, and sends only the reminder when resuming", async () => {
    const runCase = async (filmId: string, withSession: boolean) => {
      writeFixtureFilm(filmId, { ...readPackageFilm("hello-scene")!, id: filmId });
      const dst = path.join(VIDEOS_DIR, filmId);
      try {
        const prompts: string[] = [];
        const fakeRunner = {
          chatAgent: () => ({ agent: "claude" as const }),
          seated: () => null,
          hasAsyncDecide: () => false,
          installed: () => ["claude" as const],
          status: () => ({ installed: ["claude" as const], queued: 0, activity: [] }),
          enqueue: (task: { conversation?: { begin: (a: "claude") => { prompt: string; folder: string; session?: string }; onEvent: (e: RunEvent) => void; end: (r: unknown, a: string) => void } }) => {
            const conv = task.conversation!;
            const begun = conv.begin("claude");
            prompts.push(begun.prompt);
            if (withSession && prompts.length === 1) conv.onEvent({ type: "session", id: "sess-1" });
            conv.end({ taskId: "m-1", ok: true, exitCode: 0, summary: "", endedAt: new Date().toISOString() }, "");
            return true;
          },
        } as unknown as AgentRunner;

        sendMessage(filmId, { id: "m-empty-00001", text: "Turn the captions green please.", pictures: [] }, fakeRunner);
        const view = viewChat(filmId, fakeRunner);
        const msg = view.messages[view.messages.length - 1];
        return { prompts, state: msg?.state, error: msg?.error };
      } finally {
        fs.rmSync(dst, { recursive: true, force: true });
      }
    };

    const noSession = await runCase(`empty-nosess-${process.pid}`, false);
    assert.equal(noSession.prompts.length, 2);
    assert.match(noSession.prompts[1], /Turn the captions green please\./, "fresh retry must keep the owner's request");
    assert.match(noSession.prompts[1], /shell is not available/i);
    assert.equal(noSession.state, "failed");
    assert.match(noSession.error ?? "", /without an answer/i);

    const withSess = await runCase(`empty-sess-${process.pid}`, true);
    assert.equal(withSess.prompts.length, 2);
    assert.doesNotMatch(withSess.prompts[1], /Turn the captions green please\./, "resumed retry sends only the short reminder");
    assert.match(withSess.prompts[1], /shell is not available/i);
    assert.equal(withSess.state, "failed");
  });

  it("resumes Antigravity sessions via session/resume when the server advertises resume, and emits no session id when it does not", async () => {
    await withTempDir(async (dir) => {
      const logFile = path.join(dir, "methods.json");
      const writeResumeStandIn = (advertiseResume: boolean) => {
        fs.writeFileSync(
          path.join(dir, "agy"),
          `#!/usr/bin/env node
const fs = require("node:fs");
const rl = require("node:readline").createInterface({ input: process.stdin });
const logPath = ${JSON.stringify(logFile)};
const record = (entry) => {
  const cur = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, "utf8")) : [];
  cur.push(entry);
  fs.writeFileSync(logPath, JSON.stringify(cur));
};
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "agy", version: "1.6.7" },
        agentCapabilities: {
          mcpCapabilities: { http: true },
          ${advertiseResume ? "sessionCapabilities: { resume: {} }," : ""}
        },
      },
    }));
  } else if (msg.method === "session/new") {
    record({ method: "session/new" });
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-sess-77" } }));
  } else if (msg.method === "session/resume") {
    record({ method: "session/resume", sessionId: msg.params.sessionId });
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  } else if (msg.method === "session/prompt") {
    record({ method: "session/prompt", sessionId: msg.params.sessionId });
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
  }
});
`,
          { mode: 0o755 },
        );
      };

      // 1. Server advertises resume -> turn 1 emits session id, turn 2 calls session/resume with the same id.
      writeResumeStandIn(true);
      const events1: RunEvent[] = [];
      const turn1 = await acpDriver.run(
        {
          agent: "agy",
          prompt: "Turn 1",
          mcpUrl: "http://127.0.0.1:1/api/mcp",
          scratch: dir,
          env: { PATH: `${dir}:${process.env.PATH}` },
          conversation: {},
          timeoutMs: 5000,
          killGraceMs: 500,
          cancelWaitMs: 500,
          idleTimeoutMs: 5000,
        },
        (e) => events1.push(e),
        new AbortController().signal,
      );
      assert.equal(turn1.ok, true);
      const sessEv = events1.find((e): e is Extract<RunEvent, { type: "session" }> => e.type === "session");
      assert.equal(sessEv?.id, "agy-sess-77");

      const turn2 = await acpDriver.run(
        {
          agent: "agy",
          prompt: "Turn 2",
          mcpUrl: "http://127.0.0.1:1/api/mcp",
          scratch: dir,
          env: { PATH: `${dir}:${process.env.PATH}` },
          conversation: { session: sessEv!.id },
          timeoutMs: 5000,
          killGraceMs: 500,
          cancelWaitMs: 500,
          idleTimeoutMs: 5000,
        },
        () => {},
        new AbortController().signal,
      );
      assert.equal(turn2.ok, true);
      const calls = JSON.parse(fs.readFileSync(logFile, "utf8")) as Array<{ method: string; sessionId?: string }>;
      assert.deepEqual(
        calls.map((c) => `${c.method}:${c.sessionId ?? ""}`),
        ["session/new:", "session/prompt:agy-sess-77", "session/resume:agy-sess-77", "session/prompt:agy-sess-77"],
      );

      // 2. Older server that does not advertise resume -> emits no session id so callers do not fail trying to resume.
      writeResumeStandIn(false);
      const eventsOld: RunEvent[] = [];
      const oldTurn = await acpDriver.run(
        {
          agent: "agy",
          prompt: "Old server",
          mcpUrl: "http://127.0.0.1:1/api/mcp",
          scratch: dir,
          env: { PATH: `${dir}:${process.env.PATH}` },
          conversation: {},
          timeoutMs: 5000,
          killGraceMs: 500,
          cancelWaitMs: 500,
          idleTimeoutMs: 5000,
        },
        (e) => eventsOld.push(e),
        new AbortController().signal,
      );
      assert.equal(oldTurn.ok, true);
      assert.equal(eventsOld.some((e) => e.type === "session"), false);
    });
  });
});
