/**
 * File Description: Waking and stopping the local voice service: a sleeping one is started once and stopped after a quiet time or with the Studio, a running one is never stopped, and a missing or failing one says so. A stand-in script is used; the real one is never touched.
 * Inputs and outputs: stand-in probe, script and timer -> what the service answers and what it ran.
 * Used by: the backend unit suite.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { VcdServiceStatus } from "./vcdClient";
import { createVoiceService, NOT_SET_UP, QUIET_BEFORE_STOP_MS, runServiceAction, voiceServiceCommand, type ServiceAction } from "./vcdService";

const AWAKE: VcdServiceStatus = { available: true, url: "http://127.0.0.1:8740", voiceId: "voice_test", message: null, problem: null };
const ASLEEP: VcdServiceStatus = { ...AWAKE, available: false, voiceId: null, problem: "unreachable" };

// A voice service that is asleep until `start` works, with a clock the test moves by hand.
function standIn(options: { awake?: boolean; status?: number; startFails?: string; installed?: boolean } = {}) {
  let awake = options.awake ?? false;
  const ran: string[] = [];
  let timer: { then: () => void; ms: number } | null = null;
  const service = createVoiceService({
    probe: async () => (awake ? AWAKE : ASLEEP),
    command: () => (options.installed === false ? null : "stand-in"),
    run: async (_command, action: ServiceAction) => {
      ran.push(action);
      if (action === "status") return { code: options.status ?? 3, output: "" };
      if (action === "start" && options.startFails) return { code: 1, output: options.startFails };
      awake = action === "start";
      return { code: 0, output: "" };
    },
    stopOnExit: () => {
      ran.push("watch exit");
      return () => void ran.push("forget exit");
    },
    later: (then, ms) => {
      timer = { then, ms };
      return () => (timer = null);
    },
  });
  const quiet = () => timer;
  return { service, ran, quiet };
}

test("a sleeping service is started once, and stopped only after the quiet time", async () => {
  const { service, ran, quiet } = standIn();
  assert.deepEqual(await Promise.all([service.wake(), service.wake()]), [{ ok: true }, { ok: true }]);
  assert.deepEqual(ran, ["status", "start", "watch exit"]);
  assert.equal(quiet()?.ms, QUIET_BEFORE_STOP_MS);
  await service.speaking(async () => assert.equal(quiet(), null, "no stop is due while it speaks"));
  quiet()?.then();
  assert.deepEqual(ran.slice(3), ["forget exit", "stop"]);
  // Asleep again, the next click wakes it again.
  assert.deepEqual(await service.wake(), { ok: true });
});

test("a service the Studio did not start is never stopped", async () => {
  const running = standIn({ awake: true });
  assert.deepEqual(await running.service.wake(), { ok: true });
  assert.deepEqual(running.ran, []);
  assert.equal(running.quiet(), null);
  // The script says it runs although it does not answer yet: somebody else's.
  const theirs = standIn({ status: 0 });
  await theirs.service.wake();
  assert.deepEqual(theirs.ran, ["status", "start"]);
  assert.equal(theirs.quiet(), null);
});

test("a service that cannot start says why and is not left half loaded", async () => {
  const { service, ran } = standIn({ startFails: "starting\nvcd exited during start-up: not enough memory" });
  assert.deepEqual(await service.wake(), { ok: false, error: "Your voice could not wake up. vcd exited during start-up: not enough memory" });
  assert.deepEqual(ran, ["status", "start", "watch exit", "forget exit", "stop"]);
});

test("a computer without the script says no cloned voice is set up", async () => {
  const { service, ran } = standIn({ installed: false });
  assert.equal(await service.isSetUp(), false);
  assert.deepEqual(await service.wake(), { ok: false, error: NOT_SET_UP });
  assert.deepEqual(ran, []);
  assert.equal(await standIn().service.isSetUp(), true);
  assert.equal(await standIn({ installed: false, awake: true }).service.isSetUp(), true);
});

test("only the installed script can run the service, found under VOICE_CLONE_HOME or the default home", { skip: process.platform === "win32" }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-voice-clone-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const url = "http://127.0.0.1:8740";
  assert.equal(voiceServiceCommand(url, { HOME: home }), null);
  const installed = path.join(home, ".local", "share", "voice-clone", "bin", "voice-clone-service");
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  // It leaves a process holding its output, as a started service does.
  fs.writeFileSync(installed, '#!/bin/sh\nif [ "$1" = status ]; then echo stopped; exit 3; fi\nsleep 5 &\necho "voice service is up"\n', { mode: 0o755 });
  assert.equal(voiceServiceCommand(url, { HOME: home }), installed);
  assert.equal(voiceServiceCommand("http://127.0.0.1:9999", { HOME: home }), null);
  assert.equal(voiceServiceCommand(url, { VOICE_CLONE_HOME: path.join(home, "elsewhere"), HOME: home }), null);
  assert.deepEqual(await runServiceAction(installed, "status"), { code: 3, output: "stopped" });
  const began = Date.now();
  assert.deepEqual(await runServiceAction(installed, "start"), { code: 0, output: "voice service is up" });
  assert.ok(Date.now() - began < 4000, `waited ${Date.now() - began} ms`);
});
