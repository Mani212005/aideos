/**
 * File Description: Wakes the local voice service (`vcd`) when the owner asks for their own voice and it is not running, and stops it again after a quiet time or when the Studio closes, but only if the Studio started it.
 * The service needs much memory, so nothing here runs before that click. The only program run is the installed `$VOICE_CLONE_HOME/bin/voice-clone-service` with `status`, `start` or `stop`; it is never asked to install, build or download.
 * Inputs and outputs: a probe of the service, that script and a timer -> awake, or a plain sentence that says why not.
 * Used by: backend/server/routes/voiceover.ts.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tail, trackAgentStop } from "./agentRun/processGroup";
import { resolveVoiceCloneSettings } from "./aideosConfig";
import { environment } from "./env";
import { execFileSyncBounded } from "./proc";
import { DEFAULT_VCD_URL, probeVcdService, type VcdServiceStatus } from "./vcdClient";
import { voiceTrouble } from "./voiceTrouble";

/** How long a service the Studio started stays up after it last spoke: long enough to listen, fix a line or do the Short without waiting for it to load again, short enough to give the memory back the same session. */
export const QUIET_BEFORE_STOP_MS = 10 * 60_000;

export const NOT_SET_UP = "No cloned voice is set up on this computer.";

/** The script's own answer to `status` when the service is not running. */
const STOPPED = 3;
/** `start` waits up to 180 s for the service to answer by itself. */
const ACTION_TIMEOUT_MS = { status: 20_000, start: 200_000, stop: 40_000 } as const;

export type ServiceAction = keyof typeof ACTION_TIMEOUT_MS;
export type ActionResult = { code: number | null; output: string };
export type WakeResult = { ok: true } | { ok: false; error: string };

export interface VoiceServiceDeps {
  probe: () => Promise<VcdServiceStatus>;
  /** The installed script, or null when this computer has none. */
  command: () => string | null;
  run: (command: string, action: ServiceAction) => Promise<ActionResult>;
  /** Stops the service if the Studio closes first; returns how to forget that. */
  stopOnExit: (command: string) => () => void;
  /** Runs `then` after `ms`; returns how to call it off. */
  later: (then: () => void, ms: number) => () => void;
}

/** The installed script that runs the service, or null. It serves the default address, unless VOICE_CLONE_HOME names an install of the owner's own. */
export function voiceServiceCommand(url: string, env: NodeJS.ProcessEnv = environment): string | null {
  const named = env.VOICE_CLONE_HOME?.trim();
  if (!named && url !== DEFAULT_VCD_URL) return null;
  const installed = path.join(named || path.join(env.HOME || os.homedir(), ".local", "share", "voice-clone"), "bin", "voice-clone-service");
  return fs.existsSync(installed) ? installed : null;
}

// The last thing the script said, which is where it says what went wrong.
const lastLine = (output: string) => output.trim().split("\n").pop()?.trim().slice(0, 300) ?? "";

const running = (status: VcdServiceStatus) => status.available || (status.problem !== "unreachable" && status.problem !== "timeout");

/** One owner of the service: it remembers whether the Studio started it, and stops only then. */
export function createVoiceService(deps: VoiceServiceDeps) {
  /** Set while a service the Studio started is up. */
  let ours: { command: string; forgetExit: () => void } | null = null;
  let waking: Promise<WakeResult> | null = null;
  let stopping: Promise<unknown> = Promise.resolve();
  let callOff: (() => void) | null = null;
  let busy = 0;

  const stopOurs = () => {
    if (!ours) return;
    const { command, forgetExit } = ours;
    ours = null;
    forgetExit();
    stopping = deps.run(command, "stop").then((done) => {
      if (done.code !== 0) console.warn("[TTS] could not stop the voice service:", lastLine(done.output));
    });
  };

  /** Keeps the service up while `work` runs, and starts the quiet time when the last work ends. */
  const speaking = async <T>(work: () => Promise<T>): Promise<T> => {
    busy += 1;
    callOff?.();
    callOff = null;
    try {
      return await work();
    } finally {
      busy -= 1;
      if (busy === 0 && ours) callOff = deps.later(stopOurs, QUIET_BEFORE_STOP_MS);
    }
  };

  const start = async (): Promise<WakeResult> => {
    await stopping;
    const before = await deps.probe();
    if (before.available) return { ok: true };
    // A service that answers but cannot speak is running: starting it again would not help.
    if (running(before)) return { ok: false, error: voiceTrouble(before.problem) };
    const command = deps.command();
    if (!command) return { ok: false, error: NOT_SET_UP };
    // Only a service that was stopped before this click is the Studio's to stop.
    const wasStopped = (await deps.run(command, "status")).code === STOPPED;
    const started = await deps.run(command, "start");
    if (wasStopped && !ours) ours = { command, forgetExit: deps.stopOnExit(command) };
    if (started.code !== 0) {
      // A start that gave up may leave a half-loaded service holding its memory.
      stopOurs();
      return { ok: false, error: `Your voice could not wake up. ${lastLine(started.output)}`.trim() };
    }
    const after = await deps.probe();
    return after.available ? { ok: true } : { ok: false, error: voiceTrouble(after.problem) };
  };

  return {
    /** Two clicks share one start. */
    wake: (): Promise<WakeResult> => (waking ??= speaking(start).finally(() => { waking = null; })),
    speaking,
    /** Whether there is a cloned voice here at all: one that answers, or one that can be started. Starts nothing. */
    isSetUp: async (): Promise<boolean> => deps.command() !== null || running(await deps.probe()),
  };
}

/** Runs one action of the script and answers when the script itself ends: the service it leaves behind may keep its output open for as long as it runs. */
export function runServiceAction(command: string, action: ServiceAction): Promise<ActionResult> {
  return new Promise((resolve) => {
    const child = spawn(command, [action], { stdio: ["ignore", "pipe", "pipe"], timeout: ACTION_TIMEOUT_MS[action] });
    let output = "";
    const hear = (chunk: Buffer) => {
      output = tail(output + chunk.toString("utf8"), 4000);
    };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    let done = false;
    const end = (code: number | null) => {
      if (done) return;
      done = true;
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, output: output.trim() });
    };
    child.on("error", (error) => {
      output = error.message;
      end(null);
    });
    // What the script said last may still be on its way when it has ended.
    child.on("exit", (code) => setTimeout(() => end(code), 200));
  });
}

/** The Studio's own voice service. */
export const voiceService = createVoiceService({
  probe: () => {
    const { url, voiceId } = resolveVoiceCloneSettings();
    return probeVcdService({ url, voiceId });
  },
  command: () => voiceServiceCommand(resolveVoiceCloneSettings().url),
  run: runServiceAction,
  stopOnExit: (command) =>
    trackAgentStop(() => {
      try {
        execFileSyncBounded(command, ["stop"], { stdio: "ignore", timeout: ACTION_TIMEOUT_MS.stop });
      } catch (error) {
        console.warn("[TTS] could not stop the voice service:", error instanceof Error ? error.message : error);
      }
    }),
  later: (then, ms) => {
    const timer = setTimeout(then, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
});
