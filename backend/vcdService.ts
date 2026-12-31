/**
 * File Description: Wakes the local voice service (`vcd`) when the owner asks for their own voice and it is not running, and stops it again when the Studio closes, but only if the Studio started it.
 * The service needs much memory, so nothing here runs before that click. Starting goes through the service's own start command: the one AIDEOS_VCD_SERVICE names, or on a Mac the installed `voice-clone-service`, which only listens on the default loopback address.
 * Inputs and outputs: a probe of the service, the start command and the programs to run it -> awake, or a plain sentence that says why not.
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

/** The start command waits up to 180 s for the service to answer by itself. */
const START_TIMEOUT_MS = 200_000;
const STOP_TIMEOUT_MS = 40_000;

export type WakeResult = { ok: true } | { ok: false; error: string };

export interface VoiceServiceDeps {
  probe: () => Promise<VcdServiceStatus>;
  /** The program that takes `start` and `stop`, or null when the Studio knows none. */
  command: () => string | null;
  start: (command: string) => Promise<{ ok: boolean; output: string }>;
  /** Stops the service when the Studio closes. */
  stopOnExit: (command: string) => void;
}

/** The command that starts the service on this computer, or null. */
export function voiceServiceCommand(url: string, env: NodeJS.ProcessEnv = environment, platform: NodeJS.Platform = process.platform): string | null {
  const named = env.AIDEOS_VCD_SERVICE?.trim();
  if (named) return named;
  if (platform !== "darwin" || url !== DEFAULT_VCD_URL) return null;
  const home = env.VOICE_CLONE_HOME || path.join(env.HOME || os.homedir(), ".local", "share", "voice-clone");
  const installed = path.join(home, "bin", "voice-clone-service");
  return fs.existsSync(installed) ? installed : null;
}

// The last thing the start command said, which is where it says what went wrong.
const lastLine = (output: string) => output.trim().split("\n").pop()?.trim().slice(0, 300) ?? "";

/** Makes one waker: two clicks share one start, and a service is stopped at exit only when this waker started it. */
export function voiceServiceWaker(deps: VoiceServiceDeps): () => Promise<WakeResult> {
  let waking: Promise<WakeResult> | null = null;
  let stopping = false;
  const wake = async (): Promise<WakeResult> => {
    const before = await deps.probe();
    if (before.available) return { ok: true };
    // A service that answers but cannot speak is running: starting it again would not help.
    if (before.problem !== "unreachable" && before.problem !== "timeout") return { ok: false, error: voiceTrouble(before.problem) };
    const command = deps.command();
    if (!command) return { ok: false, error: "The program that speaks with your own voice is not running, and the Studio does not know how to start it on this computer. Start it yourself, then press Make the voice again." };
    const started = await deps.start(command);
    if (!started.ok) return { ok: false, error: `Your voice could not wake up. ${lastLine(started.output)}`.trim() };
    if (!stopping && !started.output.includes("already running")) {
      stopping = true;
      deps.stopOnExit(command);
    }
    const after = await deps.probe();
    return after.available ? { ok: true } : { ok: false, error: voiceTrouble(after.problem) };
  };
  return () => (waking ??= wake().finally(() => { waking = null; }));
}

/** Runs `start` and answers when the command itself ends: the service it leaves behind may keep its output open for as long as it runs. */
export function runServiceStart(command: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, ["start"], { stdio: ["ignore", "pipe", "pipe"], timeout: START_TIMEOUT_MS });
    let output = "";
    const hear = (chunk: Buffer) => {
      output = tail(output + chunk.toString("utf8"), 4000);
    };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    let done = false;
    const end = (ok: boolean) => {
      if (done) return;
      done = true;
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ ok, output: output.trim() });
    };
    child.on("error", (error) => {
      output = error.message;
      end(false);
    });
    // What the command said last may still be on its way when it has ended.
    child.on("exit", (code) => setTimeout(() => end(code === 0), 200));
  });
}

/** The Studio's own waker. */
export const wakeVoiceService = voiceServiceWaker({
  probe: () => {
    const { url, voiceId } = resolveVoiceCloneSettings();
    return probeVcdService({ url, voiceId });
  },
  command: () => voiceServiceCommand(resolveVoiceCloneSettings().url),
  start: runServiceStart,
  stopOnExit: (command) => {
    trackAgentStop(() => {
      try {
        execFileSyncBounded(command, ["stop"], { stdio: "ignore", timeout: STOP_TIMEOUT_MS });
      } catch (error) {
        console.warn("[TTS] could not stop the voice service:", error instanceof Error ? error.message : error);
      }
    });
  },
});
