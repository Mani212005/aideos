/**
 * File Description: Runs a Voice Booth program in its own process group without blocking the Studio server, with a time limit, a way to stop it, and (for background work) a guarantee that it ends when the server does.
 * Inputs and outputs: a program with its arguments and limits -> its stdout (or both streams), or a plain error saying why it failed.
 * Used by: backend/preview/voiceBoothRoutes.ts and backend/audio/voiceBooth/takeWords.ts.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { signalTree } from "../../agentRun/processGroup";
import { REPO_ROOT } from "../../paths";

/** A Booth child: by default one of the repo's own CLI commands under tsx. Tests inject another program to prove failures and timeouts are reported. */
export interface BoothChild {
  program: string;
  /** Arguments before the run's own arguments (for the default: backend/cli.ts and the command name). */
  prefixArgs: string[];
  timeoutMs: number;
}

/** The child `tsx backend/cli.ts <command> ...` from this checkout. */
export function cliChild(command: string, timeoutMs: number): BoothChild {
  return {
    program: path.join(REPO_ROOT, "node_modules", ".bin", "tsx"),
    prefixArgs: [path.join(REPO_ROOT, "backend", "cli.ts"), command],
    timeoutMs,
  };
}

// Reads a pipe only the server holds open. However the server ends, even by SIGKILL, the read returns and the whole group is stopped.
const END_WITH_SERVER = '(read -r x; rm -rf "$0"; kill -9 0) <&3 >/dev/null 2>&1 & exec "$@" 3<&-';

export interface RunLimits {
  timeoutMs: number;
  /** Hears each piece of stdout while the program still runs. */
  onOutput?: (text: string) => void;
  /** Stops the run and everything it started. */
  signal?: AbortSignal;
  /** Ends the run, and removes this folder, when the Studio server ends for any reason (not on Windows). */
  endWithServer?: string;
}

/** Runs a program without blocking the event loop and resolves with its stdout; rejects with its stderr on failure or with a plain timeout message. */
export async function runAsync(program: string, args: string[], limits: RunLimits, label: string): Promise<string> {
  return (await runAsyncOutput(program, args, limits, label)).stdout;
}

/** Like runAsync, but gives both streams of a run that succeeded: for a program such as ffmpeg that prints its result in its log. */
export function runAsyncOutput(program: string, args: string[], limits: RunLimits, label: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const guarded = limits.endWithServer !== undefined && process.platform !== "win32";
    const [file, argv] = guarded ? ["/bin/sh", ["-c", END_WITH_SERVER, limits.endWithServer ?? "", program, ...args]] : [program, args];
    // The launcher (tsx) starts the real worker as a grandchild, so the whole process group is stopped on a timeout.
    const child = spawn(file, argv, {
      cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe", guarded ? "pipe" : "ignore"], detached: process.platform !== "win32",
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      signalTree(child, "SIGKILL");
    }, limits.timeoutMs);
    const stop = (): void => signalTree(child, "SIGKILL");
    const settled = (): void => {
      clearTimeout(timer);
      limits.signal?.removeEventListener("abort", stop);
    };
    limits.signal?.addEventListener("abort", stop, { once: true });
    if (limits.signal?.aborted) stop();
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout.push(chunk);
      limits.onOutput?.(chunk.toString("utf8"));
    });
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("exit", () => child.stdio[3]?.destroy());
    child.on("error", (err) => {
      settled();
      reject(new Error(`${label} could not start: ${err.message}`));
    });
    child.on("close", (code, signal) => {
      settled();
      const errAll = Buffer.concat(stderr).toString("utf8");
      const errText = errAll.trim().slice(-1200);
      if (timedOut) reject(new Error(`${label} timed out after ${Math.round(limits.timeoutMs / 1000)} s and was stopped.`));
      else if (code !== 0) reject(new Error(`${label} failed (${signal ? `signal ${signal}` : `exit ${code}`})${errText ? `: ${errText}` : "."}`));
      else resolve({ stdout: Buffer.concat(stdout).toString("utf8"), stderr: errAll });
    });
  });
}

/** Probes audio duration in seconds with ffprobe, without blocking the event loop; 0 when it cannot be read. */
export async function probeAudioDurationSecAsync(wavPath: string): Promise<number> {
  try {
    const out = await runAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1", wavPath], { timeoutMs: 15_000 }, "ffprobe");
    const parsed = Number.parseFloat(out.trim());
    return Number.isFinite(parsed) && parsed >= 0 ? Number(parsed.toFixed(2)) : 0;
  } catch {
    return 0;
  }
}
