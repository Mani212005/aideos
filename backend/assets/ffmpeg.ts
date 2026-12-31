/**
 * File Description: The one place intake runs ffmpeg: a bounded, non-blocking call (the studio server keeps answering while a master encodes) that turns a failure into a refusal with ffmpeg's own last lines, a cached check for the filters a conversion needs (zscale for HDR), and the frame-sync flag that keeps every frame's own time on every ffmpeg version.
 * Inputs and outputs: ffmpeg arguments -> nothing on success, an AssetRefusal naming ffmpeg's reason on failure; filter and flag lookups -> booleans and argument lists.
 * Used by: backend/assets/master.ts, backend/assets/previews.ts, backend/assets/sound.ts.
 */

import { spawn } from "node:child_process";
import { spawnSyncBounded } from "../proc";
import { AssetRefusal, type AssetRefusalCode } from "./limits";

/** The longest one ffmpeg call of intake may run (ms): an hour, far past a 10 minute 1080p master. */
const FFMPEG_TIMEOUT_MS = 60 * 60_000;

/** The last lines of ffmpeg's stderr, which carry the reason it stopped. */
function lastLines(stderr: string, count = 4): string {
  return stderr.trim().split("\n").slice(-count).join(" | ").slice(0, 600);
}

/** What a finished ffmpeg process left: its exit code (null when killed or not started), its stderr text and the start error. */
interface FfmpegOutcome {
  status: number | null;
  stderr: string;
  error?: Error;
}

// Runs ffmpeg without blocking the event loop, keeping the tail of its stderr, and kills it (SIGKILL) when the time limit passes.
function execFfmpeg(args: string[], signal?: AbortSignal): Promise<FfmpegOutcome> {
  return new Promise((resolve) => {
    let stderr = "";
    let settled = false;
    const done = (outcome: FfmpegOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const child = spawn("ffmpeg", args, { signal, stdio: ["ignore", "ignore", "pipe"] });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done({ status: null, stderr, error: new Error(`ffmpeg ran longer than ${Math.round(FFMPEG_TIMEOUT_MS / 60_000)} minutes and was stopped`) });
    }, FFMPEG_TIMEOUT_MS);
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-64 * 1024);
    });
    child.on("error", (error) => done({ status: null, stderr, error }));
    child.on("close", (status) => done({ status, stderr }));
  });
}

/** Runs ffmpeg with the given arguments; rejects with an AssetRefusal of `code` and ffmpeg's last lines when it fails to start, fails or is killed. */
export async function runFfmpeg(args: string[], code: AssetRefusalCode, what: string, signal?: AbortSignal): Promise<void> {
  const result = await execFfmpeg(["-v", "error", "-nostdin", "-y", ...args], signal);
  signal?.throwIfAborted();
  if (result.error) throw new AssetRefusal(code, `${what}: could not run ffmpeg (${result.error.message}). Install ffmpeg to add assets.`);
  if (result.status !== 0) throw new AssetRefusal(code, `${what}: ${lastLines(result.stderr) || `ffmpeg exited with code ${result.status}`}`);
}

/** Runs ffmpeg and returns its stderr text (the info log of a measuring filter such as ebur128); rejects like runFfmpeg. */
export async function ffmpegLog(args: string[], code: AssetRefusalCode, what: string): Promise<string> {
  const result = await execFfmpeg(["-hide_banner", "-nostdin", "-nostats", ...args]);
  if (result.error) throw new AssetRefusal(code, `${what}: could not run ffmpeg (${result.error.message}).`);
  if (result.status !== 0) throw new AssetRefusal(code, `${what}: ${lastLines(result.stderr)}`);
  return result.stderr;
}

let filterNames: Set<string> | null = null;

/** True when the host's ffmpeg has the named filter (the list is read once). Its flags column is three wide in older ffmpeg and two wide in ffmpeg 9. */
export function ffmpegHasFilter(name: string): boolean {
  if (!filterNames) {
    const result = spawnSyncBounded("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
    filterNames = new Set(
      String(result.stdout ?? "")
        .split("\n")
        .map((line) => /^\s*[A-Z.]{2,3}\s+(\S+)\s/.exec(line)?.[1])
        .filter((value): value is string => Boolean(value)),
    );
  }
  return filterNames.has(name);
}

let frameSyncArgs: string[] | null = null;

/** The ffmpeg arguments that keep every frame at its own time (no duplicated or dropped frame): `-fps_mode passthrough` where the host knows it (ffmpeg 9 lists it as `-fps_mode[:<stream_spec>]`), else `-vsync passthrough`. */
export function passthroughFrames(): string[] {
  if (!frameSyncArgs) {
    const result = spawnSyncBounded("ffmpeg", ["-hide_banner", "-h", "full"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    frameSyncArgs = /(^|\n)-fps_mode[\s[]/.test(String(result.stdout ?? "")) ? ["-fps_mode", "passthrough"] : ["-vsync", "passthrough"];
  }
  return frameSyncArgs;
}
