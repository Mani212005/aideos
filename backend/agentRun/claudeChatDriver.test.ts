/**
 * File Description: Checks what is left of a Claude run that ends without an answer: its plain words, and never a line of its stream (owner's review of the team, 2026-12-27).
 * Inputs and outputs: stand-ins for the claude program that break off in different ways -> assertions on the outcome.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeChatDriver } from "./claudeChatDriver";

// Runs a stand-in that starts its stream and then does `then`.
async function brokenRun(t: test.TestContext, then: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-broken-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "claude"), `#!${process.execPath}\nconsole.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }));\n${then}\nprocess.exitCode = 1;\n`, { mode: 0o755 });
  return claudeChatDriver.run({ agent: "claude", prompt: "draw", mcpUrl: "http://127.0.0.1:1/", scratch: dir, env: { ...process.env, PATH: dir }, conversation: {}, timeoutMs: 20_000, killGraceMs: 100, cancelWaitMs: 100, idleTimeoutMs: 20_000 }, () => {}, new AbortController().signal);
}

test("Claude chat: a run that breaks off without a word leaves nothing, not its stream", async (t) => {
  const { ok, output, errorText } = await brokenRun(t, "");
  assert.deepEqual([ok, output, errorText], [false, "", undefined]);
});

test("Claude chat: what a broken run said in plain words is kept", async (t) => {
  assert.equal((await brokenRun(t, `console.error("It fell over.");`)).output, "It fell over.");
  assert.equal((await brokenRun(t, `console.log("Invalid key");`)).output, "Invalid key");
});
