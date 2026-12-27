/**
 * File Description: Tests that Antigravity running out of allowance in the middle of a turn counts as a failed run, not as an answer: its own notice, as the last message of the turn, ends the run with the notice as the maker's error and shows the owner "Allowance empty, back at ...", while an answer that only talks about quotas stays an answer.
 * Inputs and outputs: a stand-in agy that ends its turn with scripted messages -> the driver's outcome and the film chat's message.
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
import { onlyFakeClaude } from "../testSupport/fakeClaude";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { acpDriver } from "./acpDriver";
import { AgentRunner } from "./runner";

/** What Antigravity printed in a real run when it ran out in the middle of the work. */
const NOTICE = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 8m57s.";

// A stand-in agy that ends its turn after saying the messages in FAKE_AGY_SAYS (each one its own message).
const AGY = `#!${process.execPath}
if (process.argv[2] === "--version") { console.log("1.6.4"); process.exit(0); }
if (process.argv[2] === "mcp") process.exit(0);
const say = (packet) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") return say({ id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } });
  if (method === "session/new") return say({ id, result: { sessionId: "s-1" } });
  if (method !== "session/prompt") return;
  JSON.parse(process.env.FAKE_AGY_SAYS).forEach((text, at) => say({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", messageId: "m-" + at, content: { type: "text", text } } } }));
  say({ id, result: { stopReason: "end_turn" } });
});
`;

function desk(t: test.TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aideos-quota-")));
  fs.writeFileSync(path.join(dir, "agy"), AGY, { mode: 0o755 });
  const realMakersBack = onlyFakeClaude(dir);
  t.after(() => {
    realMakersBack();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  // Runs one turn of the stand-in through the real driver.
  const run = (says: string[]) =>
    acpDriver.run(
      { agent: "agy", prompt: "Make it green.", scratch: dir, env: { PATH: dir, FAKE_AGY_SAYS: JSON.stringify(says) }, mcpUrl: "http://127.0.0.1:1/api/mcp?film=x", timeoutMs: 8000, idleTimeoutMs: 6000, killGraceMs: 200, cancelWaitMs: 500 },
      () => undefined,
      new AbortController().signal,
    );
  return { dir, run };
}

test("a turn Antigravity ends with its out-of-allowance notice is a failed run with the notice as the maker's error", async (t) => {
  const { run } = desk(t);
  const alone = await run([NOTICE]);
  assert.equal(alone.ok, false);
  assert.equal(alone.errorText, NOTICE);
  const afterWork = await run(["Started on the caption.", NOTICE]);
  assert.equal(afterWork.ok, false, "partial work does not make it an answer");
  assert.equal(afterWork.errorText, NOTICE);
  const sameMessage = await run([`Started on the caption.\n${NOTICE}`]);
  assert.equal(sameMessage.ok, false, "also when the notice is the last line of the last message");
  assert.equal(sameMessage.errorText, NOTICE);
});

test("an answer that only talks about quotas stays an answer", async (t) => {
  const { run } = desk(t);
  for (const answer of [
    "The film explains that the API quota reached its cap, and that it resets in 5m.",
    `Scene 3 now shows the line "${NOTICE}" on a phone screen.\nThe captions are green.`,
    `${NOTICE.replace("⚠ ", "")} is what the film's error card says.`,
    "Done. Individual quota reached. is not what this says.",
  ]) {
    const outcome = await run([answer]);
    assert.equal(outcome.ok, true, answer);
    assert.equal(outcome.errorText, undefined, answer);
  }
});

test("the film chat shows an Antigravity that ran out as empty, not as an answer", async (t) => {
  const { dir } = desk(t);
  const film = `quota-chat-${process.pid}`;
  writeFixtureFilm(film, { ...readPackageFilm("hello-scene")!, id: film });
  const runner = new AgentRunner(path.join(dir, "choice.json"), { env: { PATH: dir, FAKE_AGY_SAYS: JSON.stringify(["Started on the caption.", NOTICE]) }, chatDefault: "agy" });
  runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 1 });
  t.after(() => runner.cancel());
  sendMessage(film, { id: "m-quota-1", text: "Make it green.", pictures: [] }, runner);
  await runner.whenIdle();
  const message = viewChat(film, runner).messages[0];
  assert.equal(message.state, "failed");
  assert.match(message.error ?? "", /^Allowance empty, back at /);
});
