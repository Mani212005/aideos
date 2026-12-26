/**
 * File Description: The one-shot driver: runs one task as a single headless command (Claude, Codex and OpenCode today), waits
 * for the process group to exit and keeps the tail of its output. It is the temporary driver for the agents that have no
 * streaming driver yet; each agent leaves it when its own driver lands.
 * Inputs and outputs: a prompt, scratch folder, environment and abort signal -> one outcome (exit code and output tail).
 * Used by: backend/agentRun/runner.ts, backend/agentRun/claudeChatDriver.ts.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { agentCommand, agentEnvironment, type AgentCommand, type OneShotAgent } from "./agents";
import type { AgentDriver, DriverRunOptions, RunOutcome } from "./driver";
import { signalGroup, signalTree, tail, trackAgentStop } from "./processGroup";

const OUTPUT_KEEP = 4000;

/** Runs one agent process group to the end, keeping the tail of its output; `onStdout` also sees its standard output as it comes. */
export function execOnce(options: DriverRunOptions, command: AgentCommand, signal: AbortSignal, onStdout?: (chunk: Buffer) => void): Promise<{ code: number | null; output: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let output = "";
    let stderr = "";
    let child: ChildProcess;
    try {
      child = spawn(command.cmd, command.args, {
        cwd: options.scratch,
        detached: process.platform !== "win32",
        env: agentEnvironment(options.agent, { ...options.env, ...command.env }, { claudeAuthMode: options.claudeAuthMode }),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      const msg = `${command.cmd} could not start: ${err instanceof Error ? err.message : String(err)}`;
      resolve({ code: null, output: msg, stderr: msg, timedOut: false });
      return;
    }
    let escalation: ReturnType<typeof setTimeout> | undefined;
    let closed: { code: number | null } | undefined;
    let stopping = false;
    let forced = false;
    let timedOut = false;

    // Releases timers and the Studio shutdown hook before the next task starts.
    const finish = (code: number | null, summary = output, errText = stderr) => {
      clearTimeout(deadline);
      clearTimeout(escalation);
      signal.removeEventListener("abort", stop);
      untrack();
      resolve({ code: timedOut ? null : code, output: summary, stderr: errText, timedOut });
    };
    // Kills surviving descendants and releases their pipes so they cannot hold the Studio open.
    const forceStop = () => {
      if (forced) return;
      forced = true;
      clearTimeout(escalation);
      escalation = undefined;
      signalTree(child, "SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (closed) finish(closed.code);
    };
    // Gives descendants time to exit, even if the leader closes its pipes first.
    const stop = () => {
      if (stopping) return;
      stopping = true;
      clearTimeout(deadline);
      signalTree(child, "SIGTERM");
      escalation = setTimeout(forceStop, options.killGraceMs);
    };
    // The host may exit on the same signal, so the normal grace timer cannot run during shutdown.
    const untrack = trackAgentStop(() => {
      stop();
      forceStop();
    });

    // Retains a bounded tail across stdout and stderr (and keeps stderr separately for error classification).
    const keep = (chunk: Buffer) => {
      output = tail(output + chunk.toString("utf8"), OUTPUT_KEEP);
    };
    const keepStderr = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      output = tail(output + text, OUTPUT_KEEP);
      stderr = tail(stderr + text, OUTPUT_KEEP);
    };
    child.stdout?.on("data", keep);
    if (onStdout) child.stdout?.on("data", onStdout);
    child.stderr?.on("data", keepStderr);
    const deadline = setTimeout(() => {
      timedOut = true;
      output = tail(`${output}\nstopped after ${Math.round(options.timeoutMs / 60000)} min`, OUTPUT_KEEP);
      stop();
    }, options.timeoutMs);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    child.once("error", (err) => {
      if (!child.pid) finish(null, `${command.cmd} could not start: ${err.message}`);
    });
    child.once("exit", () => {
      if (!stopping && process.platform !== "win32") signalTree(child, "SIGKILL");
    });
    child.once("close", (code) => {
      if (!child.pid) return; // The spawn error was already reported.
      closed = { code };
      if (escalation && process.platform !== "win32" && signalGroup(child.pid, 0)) return;
      finish(code);
    });
  });
}

/** Runs the task as one headless command and reports its exit. */
export const oneShotDriver: AgentDriver = {
  // Runs the agent's command line for this task; the output tail is its only progress. In a conversation what it prints is its answer.
  async run(options, onEvent, signal): Promise<RunOutcome> {
    if (signal.aborted) return { ok: false, stop: "cancelled", exitCode: null, output: "" };
    const command = agentCommand(options.agent as OneShotAgent, options.prompt, { mcpUrl: options.mcpUrl, scratch: options.scratch, model: options.model, effort: options.effort });
    const ran = await execOnce(options, command, signal, options.conversation ? (chunk) => onEvent({ type: "text", text: chunk.toString("utf8") }) : undefined);
    const cancelled = signal.aborted;
    const ok = ran.code === 0 && !cancelled;
    return { ok, stop: cancelled ? "cancelled" : ran.timedOut ? "timeout" : ok ? "end_turn" : "error", exitCode: ran.code, output: ran.output, ...(!ok && !cancelled && ran.stderr ? { errorText: ran.stderr } : {}) };
  },
};
