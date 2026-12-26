/**
 * File Description: Process-group helpers shared by every agent driver: stop a whole agent tree (the program and anything it
 * started), keep a bounded tail of text, and stop every active agent when the studio itself shuts down.
 * Inputs and outputs: a child process, a signal or a stop callback -> a signalled process group, a text tail or a hook release.
 * Used by: backend/agentRun/oneShotDriver.ts, backend/agentRun/acpDriver.ts, backend/agentRun/connectionProbes.ts, backend/agentRun/connections.ts.
 */

import type { ChildProcess } from "node:child_process";
import { execFileSyncBounded } from "../proc";

// Keeps the last `max` characters of a growing text.
export function tail(text: string, max: number): string {
  return text.length > max ? text.slice(-max) : text;
}

// Signals a private POSIX process group, or checks for surviving members with signal 0.
export function signalGroup(pid: number | undefined, signal: "SIGTERM" | "SIGKILL" | 0): boolean {
  if (!pid) return false;
  try {
    return process.kill(-pid, signal);
  } catch (error) {
    return signal === 0 && (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Stops the whole agent tree. Windows uses taskkill because negative PIDs are a POSIX feature.
export function signalTree(child: ChildProcess, signal: "SIGTERM" | "SIGKILL"): void {
  if (process.platform !== "win32") {
    signalGroup(child.pid, signal);
    return;
  }
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    execFileSyncBounded("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 1000 });
  } catch {
    child.kill(signal);
  }
}

const activeAgentStops = new Set<() => void>();
// The signals Studio re-sends after its own cleanup; the default action ends node without an "exit" event.
const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

// Stops every active agent before the host exits or re-sends its shutdown signal.
function stopAgentsOnShutdown(signal: NodeJS.Signals | number): void {
  for (const stop of activeAgentStops) stop();
  if (typeof signal === "string" && process.listenerCount(signal) === 0) {
    // Outside Studio there may be no host handler to re-send the signal after this once-listener.
    setImmediate(() => process.kill(process.pid, signal));
  }
}

// Shares one set of shutdown hooks across the agent groups, only while a group is active.
export function trackAgentStop(stop: () => void): () => void {
  if (activeAgentStops.size === 0) {
    // Studio's handler re-sends the signal immediately, so this once-listener must run first.
    for (const signal of SHUTDOWN_SIGNALS) process.prependOnceListener(signal, stopAgentsOnShutdown);
    process.once("exit", stopAgentsOnShutdown);
  }
  activeAgentStops.add(stop);
  // Removes the shutdown hooks when the last agent finishes.
  return () => {
    activeAgentStops.delete(stop);
    if (activeAgentStops.size > 0) return;
    for (const signal of SHUTDOWN_SIGNALS) process.removeListener(signal, stopAgentsOnShutdown);
    process.removeListener("exit", stopAgentsOnShutdown);
  };
}
