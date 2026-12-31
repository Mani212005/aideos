/**
 * File Description: Waking the local voice service: a sleeping one is started once and stopped with the Studio, a running one is left alone, and a failed start says why. No real service and no real start command is touched.
 * Inputs and outputs: stand-in probe and start command -> what the waker answers and what it ran.
 * Used by: the backend unit suite.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { VcdServiceStatus } from "./vcdClient";
import { runServiceStart, voiceServiceCommand, voiceServiceWaker } from "./vcdService";

const AWAKE: VcdServiceStatus = { available: true, url: "http://127.0.0.1:8740", voiceId: "voice_test", message: null, problem: null };
const ASLEEP: VcdServiceStatus = { ...AWAKE, available: false, voiceId: null, problem: "unreachable" };

// A waker over a service that is asleep until the start command works.
function standIn(options: { awake?: boolean; start?: { ok: boolean; output: string }; command?: string | null } = {}) {
  let awake = options.awake ?? false;
  const ran: string[] = [];
  const wake = voiceServiceWaker({
    probe: async () => (awake ? AWAKE : ASLEEP),
    command: () => (options.command === undefined ? "stand-in-service" : options.command),
    start: async () => {
      ran.push("start");
      const result = options.start ?? { ok: true, output: "voice service is up (pid 1)" };
      awake = result.ok;
      return result;
    },
    stopOnExit: () => void ran.push("stop on exit"),
  });
  return { wake, ran };
}

test("a sleeping service is started once, however often the owner clicks, and stopped with the Studio", async () => {
  const { wake, ran } = standIn();
  assert.deepEqual(await Promise.all([wake(), wake()]), [{ ok: true }, { ok: true }]);
  assert.deepEqual(await wake(), { ok: true });
  assert.deepEqual(ran, ["start", "stop on exit"]);
});

test("a service that runs already is neither started nor stopped", async () => {
  const running = standIn({ awake: true });
  assert.deepEqual(await running.wake(), { ok: true });
  assert.deepEqual(running.ran, []);
  // It came up between the probe and the start: somebody else's, so it stays.
  const theirs = standIn({ start: { ok: true, output: "already running (pid 7) at http://127.0.0.1:8740" } });
  await theirs.wake();
  assert.deepEqual(theirs.ran, ["start"]);
});

test("a service that cannot start says why, and one the Studio cannot start says so", async () => {
  const failing = standIn({ start: { ok: false, output: "starting\nvcd exited during start-up: not enough memory" } });
  assert.deepEqual(await failing.wake(), { ok: false, error: "Your voice could not wake up. vcd exited during start-up: not enough memory" });
  assert.deepEqual(failing.ran, ["start"]);
  const unknown = await standIn({ command: null }).wake();
  assert.equal(unknown.ok, false);
  assert.match(unknown.ok ? "" : unknown.error, /does not know how to start it/);
});

test("only a named command or the Mac's installed one can start the service, and only on the default address", () => {
  const url = "http://127.0.0.1:8740";
  assert.equal(voiceServiceCommand(url, { AIDEOS_VCD_SERVICE: "/x/start" }, "linux"), "/x/start");
  assert.equal(voiceServiceCommand(url, { HOME: "/nobody" }, "darwin"), null);
  assert.equal(voiceServiceCommand("http://127.0.0.1:9999", { HOME: "/nobody" }, "darwin"), null);
});

test("a start command that leaves a process holding its output does not keep the owner waiting", { skip: process.platform === "win32" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-voice-service-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const command = path.join(dir, "service");
  fs.writeFileSync(command, "#!/bin/sh\nsleep 5 &\necho voice service is up\n", { mode: 0o755 });
  const began = Date.now();
  assert.deepEqual(await runServiceStart(command), { ok: true, output: "voice service is up" });
  assert.ok(Date.now() - began < 4000, `waited ${Date.now() - began} ms`);
});
