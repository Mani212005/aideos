/**
 * File Description: The one-time clean-up of Antigravity's global MCP config. Before the ACP driver, every Antigravity run
 * wrote an "aideos" server (the studio's loopback address and the port of that day) into the owner's own Antigravity MCP
 * config with `agy mcp add`, and left it there. The studio now hands its endpoint over in the session itself, so that old entry
 * is only stale and can point at a port some other program owns later. This removes it once, only when it still looks like the
 * studio's own loopback entry, says so in the activity line, and records a marker so it never runs again. It never runs
 * silently on every task and never touches any other server the owner configured.
 * Inputs and outputs: the agent environment and the marker file path -> an optional note for the activity line.
 * Used by: backend/agentRun/runner.ts.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { agentEnvironment } from "./agents";

const STEP_TIMEOUT_MS = 20 * 1000;
/** The address the old entries pointed at: the studio's own loopback MCP endpoint. */
const STALE_URL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/api\/mcp$/;

// Runs one agy command and returns its output, or null when it failed or timed out.
function agy(args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("agy", args, { env: agentEnvironment("agy", env), timeout: STEP_TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      resolve(error ? null : `${stdout}${stderr}`);
    });
  });
}

/** True when `agy mcp list` shows an "aideos" server at the studio's loopback MCP address. */
export function listsStaleAideosServer(listing: string): boolean {
  return listing.split("\n").some((line) => {
    const [name, , , target] = line.trim().split(/\s+/);
    return name === "aideos" && STALE_URL.test(target ?? "");
  });
}

/** Removes the old global "aideos" Antigravity MCP entry once; returns a note when it removed it, null when there was nothing to do or the check could not run. */
export async function removeStaleAgyServerOnce(env: NodeJS.ProcessEnv, markerFile: string): Promise<string | null> {
  if (fs.existsSync(markerFile)) return null;
  const listing = await agy(["mcp", "list"], env);
  if (listing === null) return null; // Not checked: try again on the next task rather than record a clean-up that did not happen.
  let note: string | null = null;
  if (listsStaleAideosServer(listing)) {
    const removed = await agy(["mcp", "remove", "aideos"], env);
    if (removed === null) return null;
    note = "removed the old aideos server from Antigravity's global MCP config (one time; the studio now hands its endpoint over per run)";
  }
  try {
    fs.mkdirSync(path.dirname(markerFile), { recursive: true });
    fs.writeFileSync(markerFile, `${new Date().toISOString()}\n${note ?? "no old aideos server found"}\n`, { mode: 0o600 });
  } catch {
    // A marker that cannot be written only means the next task checks again; the listing makes that a no-op.
  }
  return note;
}
