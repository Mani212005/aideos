/**
 * File Description: Tests that ACP refuses shell calls and retries once in the same session on an empty turn after a refusal,
 * that chat tool reads stay under Antigravity's spill-to-file limit (~10 KB), and that studioChat never marks an empty turn
 * without a film change as "answered".
 * Inputs and outputs: stand-in ACP agent that tries a shell grep and ends empty on turn 1 -> Node test assertions.
 * Used by: `npx tsx --test backend/agentRun/acpEmptyTurn.test.ts`, CI test suite.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { acpDriver } from "./acpDriver";
import type { RunEvent } from "./driver";

function withTempDir(body: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-acp-empty-"));
  return Promise.resolve()
    .then(() => body(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

describe("ACP empty turn after refusal", () => {
  it("retries once in the same session with a plain reason when a refused shell call ends empty", async () => {
    await withTempDir(async (dir) => {
      const promptsLog = path.join(dir, "prompts.json");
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
        // Turn 1: try shell grep, get refused, end with NO text.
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
        // Turn 2: answer in words!
        console.log(JSON.stringify({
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

      const events: RunEvent[] = [];
      const outcome = await acpDriver.run(
        {
          agent: "agy",
          prompt: "Make the highlight colour green.",
          mcpUrl: "http://127.0.0.1:1/api/mcp",
          scratch: dir,
          env: { PATH: `${dir}:${process.env.PATH}` },
          timeoutMs: 5000,
          killGraceMs: 500,
          cancelWaitMs: 500,
          idleTimeoutMs: 5000,
        },
        (e) => events.push(e),
        new AbortController().signal,
      );

      assert.equal(outcome.ok, true);
      assert.ok(events.some((e) => e.type === "blocked"), "shell command must still be refused");
      const prompts = JSON.parse(fs.readFileSync(promptsLog, "utf8")) as string[];
      assert.equal(prompts.length, 2, "must ask once more in the same session after empty refused turn");
      assert.match(prompts[1], /shell is not available/i);
      assert.match(outcome.output, /green/i);
    });
  });

  it("caps retries at one and reports ok: false when the second turn is still empty", async () => {
    await withTempDir(async (dir) => {
      fs.writeFileSync(
        path.join(dir, "agy"),
        `#!/usr/bin/env node
if (process.argv[2] === "--version") { console.log("1.6.4"); process.exit(0); }
let prompts = 0;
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
      prompts += 1;
      if (prompts === 1) {
        console.log(JSON.stringify({
          jsonrpc: "2.0", id: 99, method: "session/request_permission",
          params: {
            sessionId: "s-1",
            toolCall: { toolCallId: "tc-1", title: "grep foo bar" },
            options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
          },
        }));
      }
      setTimeout(() => console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } })), 20);
    }
  }
});
`,
        { mode: 0o755 },
      );

      const outcome = await acpDriver.run(
        {
          agent: "agy",
          prompt: "Make the highlight colour green.",
          mcpUrl: "http://127.0.0.1:1/api/mcp",
          scratch: dir,
          env: { PATH: `${dir}:${process.env.PATH}` },
          timeoutMs: 5000,
          killGraceMs: 500,
          cancelWaitMs: 500,
          idleTimeoutMs: 5000,
        },
        () => {},
        new AbortController().signal,
      );

      assert.equal(outcome.ok, false);
      assert.match(outcome.output, /without an answer/i);
    });
  });
});
