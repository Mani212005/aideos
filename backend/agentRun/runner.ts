/**
 * File Description: The studio-run agent. The owner picks one installed coding agent in the Agent sheet; every task the
 * studio sends then starts that agent at once in its headless mode, in an empty scratch folder, confined to the studio's
 * aideos MCP tools. Tasks run one at a time in order. Status is the process itself (idle or running a task), never a guess
 * from check-in times, and the task's state in the task queue follows the process: claimed when it starts, completed or
 * failed when it exits.
 * Inputs and outputs: the agent choice (kept in .aideos/agent.json) and tasks from the dispatcher -> agent processes, task
 * queue transitions (which the task queue reports on the trace bus), and the status the Agent sheet shows.
 * Used by: backend/agentBridge/dispatcher.ts, backend/agentRun/mcpRoute.ts, editor/vite.config.ts,
 * backend/agentRun/agentRun.test.ts.
 */

import { environment } from "../env";

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { taskQueue } from "../agentBridge/taskQueue";
import { execFileSyncBounded } from "../proc";
import { agentCommand, agentEnvironment, agyServerCommand, installedAgents, isRunAgent, runFailureHint, RUN_AGENT_LABEL, type AgentCommand, type RunAgent } from "./agents";

/** Longest a single task may run before it is stopped. */
export const RUN_TIMEOUT_MS = 30 * 60 * 1000;
/** Longest the Antigravity server registration may take. */
const REGISTER_TIMEOUT_MS = 60 * 1000;
const KILL_GRACE_MS = 5000;
const ACTIVITY_KEEP = 60;
const CONFINED_EVENT_TYPES: ReadonlySet<string> = new Set(["design_film"]);
const OUTPUT_KEEP = 4000;

/** A task handed to the agent. */
export interface RunTask {
  id: string;
  eventType: string;
  filmId: string;
  prompt: string;
}

/** How a run ended. */
export interface RunResult {
  taskId: string;
  ok: boolean;
  /** The process exit code; null when it never started or was stopped by a signal. */
  exitCode: number | null;
  /** The last lines the agent printed. */
  summary: string;
  /** What to do about a model or login failure, when the output shows one. */
  hint?: string;
  cancelled?: boolean;
  endedAt: string;
}

/** One line of what the agent did, from its real tool calls and its start and end. */
export interface RunActivity {
  seq: number;
  at: string;
  text: string;
}

/** What the Agent sheet shows. */
export interface RunnerStatus {
  installed: RunAgent[];
  agent?: RunAgent;
  agentLabel?: string;
  model?: string;
  running?: { taskId: string; eventType: string; filmId: string; startedAt: string };
  queued: number;
  lastResult?: RunResult;
  activity: RunActivity[];
}

/** The persisted choice. */
interface Choice {
  agent: RunAgent;
  model?: string;
}

/** Effects the runner needs; tests pass a PATH holding stand-in agents. */
export interface RunnerDeps {
  /** Environment the agents start with (PATH decides which program runs). Defaults to the process environment. */
  env?: NodeJS.ProcessEnv;
  /** Folder that scratch folders are made in. */
  tmpDir?: string;
  timeoutMs?: number;
  /** How long a stopped agent has to exit after SIGTERM before it is killed. */
  killGraceMs?: number;
}

// The host agents reach the studio on: loopback for a wildcard or loopback bind, the bound address itself for a specific interface.
function studioHost(address: string): string {
  const plain = address.replace(/^::ffff:/, "");
  if (plain === "0.0.0.0") return "127.0.0.1";
  if (plain === "::") return "[::1]";
  return plain.includes(":") ? `[${plain}]` : plain;
}

// Keeps the last `max` characters of a growing text.
function tail(text: string, max: number): string {
  return text.length > max ? text.slice(-max) : text;
}

// Signals a private POSIX process group, or checks for surviving members with signal 0.
function signalGroup(pid: number | undefined, signal: "SIGTERM" | "SIGKILL" | 0): boolean {
  if (!pid) return false;
  try {
    return process.kill(-pid, signal);
  } catch (error) {
    return signal === 0 && (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Stops the whole agent tree. Windows uses taskkill because negative PIDs are a POSIX feature.
function signalTree(child: ChildProcess, signal: "SIGTERM" | "SIGKILL"): void {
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
function trackAgentStop(stop: () => void): () => void {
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

// The task being run, how to stop its current process and whether the owner cancelled it.
interface Running {
  task: RunTask;
  startedAt: string;
  stop?: () => void;
  cancelled: boolean;
}

/** The agent the studio runs for its tasks. */
export class AgentRunner {
  private choice: Choice | null;
  private studioUrl: string | null = null;
  private queue: RunTask[] = [];
  private current: Running | null = null;
  private last: RunResult | undefined;
  private activities: RunActivity[] = [];
  private seq = 0;
  private idleWaiters: Array<() => void> = [];

  private readonly file: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly tmpDir: string;
  private readonly timeoutMs: number;
  private readonly killGraceMs: number;

  // Plain fields rather than parameter properties: the editor build allows only erasable syntax.
  constructor(file: string, deps: RunnerDeps = {}) {
    this.file = file;
    this.env = deps.env ?? { ...environment };
    this.tmpDir = deps.tmpDir ?? os.tmpdir();
    this.timeoutMs = deps.timeoutMs ?? RUN_TIMEOUT_MS;
    this.killGraceMs = deps.killGraceMs ?? KILL_GRACE_MS;
    this.choice = this.load();
  }

  // Reads the saved choice; a missing or unreadable file means no agent is chosen.
  private load(): Choice | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!isRunAgent(raw?.agent)) return null;
      return { agent: raw.agent, ...(typeof raw.model === "string" && raw.model.trim() ? { model: raw.model.trim() } : {}) };
    } catch {
      return null;
    }
  }

  // Writes the choice (or removes it).
  private save(): void {
    if (!this.choice) {
      fs.rmSync(this.file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.choice, null, 2) + "\n", { mode: 0o600 });
  }

  /** Remembers where this studio listens, from the address its HTTP server is bound to; the first call with a TCP address wins. */
  noteStudioAddress(bound: AddressInfo | string | null | undefined): void {
    if (this.studioUrl || !bound || typeof bound === "string") return;
    this.studioUrl = `http://${studioHost(bound.address)}:${bound.port}`;
  }

  /** The MCP endpoint the agents use, once the studio address is known. */
  mcpUrl(): string | null {
    return this.studioUrl ? `${this.studioUrl}/api/mcp` : null;
  }

  /** The agents installed on this machine. */
  installed(): RunAgent[] {
    return installedAgents(this.env.PATH);
  }

  /** The chosen agent, if any. */
  chosen(): Choice | null {
    return this.choice;
  }

  /** Chooses the agent that runs the studio's tasks. Refuses an agent that is not installed. */
  choose(agent: unknown, model?: unknown): Choice {
    if (!isRunAgent(agent)) throw new Error(`agent must be one of ${Object.keys(RUN_AGENT_LABEL).join(", ")}`);
    if (!this.installed().includes(agent)) throw new Error(`${RUN_AGENT_LABEL[agent]} is not installed on this machine (no \`${agent}\` on PATH)`);
    const trimmed = typeof model === "string" ? model.trim().slice(0, 120) : "";
    this.choice = { agent, ...(trimmed ? { model: trimmed } : {}) };
    this.save();
    return this.choice;
  }

  /** Stops using an agent: the running task is cancelled and queued tasks fail. */
  clear(): void {
    this.choice = null;
    this.save();
    for (const task of this.queue.splice(0)) this.settle(task, false, "the agent was removed in the studio before this task started");
    this.cancel();
  }

  /** What the Agent sheet shows. */
  status(): RunnerStatus {
    const c = this.choice;
    return {
      installed: this.installed(),
      ...(c ? { agent: c.agent, agentLabel: RUN_AGENT_LABEL[c.agent], ...(c.model ? { model: c.model } : {}) } : {}),
      ...(this.current
        ? { running: { taskId: this.current.task.id, eventType: this.current.task.eventType, filmId: this.current.task.filmId, startedAt: this.current.startedAt } }
        : {}),
      queued: this.queue.length,
      ...(this.last ? { lastResult: this.last } : {}),
      activity: this.activities.slice(-12),
    };
  }

  /** Queues a task for the chosen agent and starts it when the agent is free. False when no agent is chosen or the confined toolset cannot finish the task's event type. */
  enqueue(task: RunTask): boolean {
    if (!CONFINED_EVENT_TYPES.has(task.eventType)) return false;
    if (!this.choice || !this.mcpUrl()) return false;
    this.queue.push(task);
    void this.pump();
    return true;
  }

  /** Stops the running task. False when nothing runs. */
  cancel(): boolean {
    if (!this.current) return false;
    this.current.cancelled = true;
    this.current.stop?.();
    return true;
  }

  /** Records a tool call the agent made through the studio's MCP endpoint, when a task is running. */
  recordToolCall(text: string): void {
    if (this.current) this.record(text);
  }

  /** Resolves once nothing runs and nothing is queued. */
  whenIdle(): Promise<void> {
    if (!this.current && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  // Appends an activity line.
  private record(text: string): void {
    this.activities.push({ seq: ++this.seq, at: new Date().toISOString(), text: text.slice(0, 300) });
    if (this.activities.length > ACTIVITY_KEEP) this.activities = this.activities.slice(-ACTIVITY_KEEP);
  }

  // Moves a task in the queue to its final state; a task the agent already finished itself is left as it is.
  private settle(task: RunTask, ok: boolean, summary: string): void {
    const queued = taskQueue.getTask(task.id);
    if (!queued || queued.status === "completed" || queued.status === "failed") return;
    if (ok) taskQueue.completeTask(task.id, { summary });
    else taskQueue.failTask(task.id, summary);
  }

  // Starts the next queued task when the agent is free.
  private async pump(): Promise<void> {
    if (this.current) return;
    const task = this.queue.shift();
    if (!task) {
      for (const resolve of this.idleWaiters.splice(0)) resolve();
      return;
    }
    const choice = this.choice!;
    const startedAt = new Date().toISOString();
    const current: Running = { task, startedAt, cancelled: false };
    this.current = current;
    let scratch: string | undefined;
    let result: RunResult;
    try {
      const queued = taskQueue.getTask(task.id);
      if (queued?.status === "pending") taskQueue.claimTask(task.id, `studio:${choice.agent}`);
      this.record(`started ${task.eventType} for ${task.filmId}`);
      scratch = fs.mkdtempSync(path.join(this.tmpDir, "aideos-task-"));
      const mcpUrl = this.mcpUrl()!;
      if (choice.agent === "agy") {
        const registered = await this.exec(choice.agent, agyServerCommand(mcpUrl), scratch, REGISTER_TIMEOUT_MS);
        if (registered.code !== 0 && !current.cancelled) throw new Error(`could not register the studio with Antigravity: ${registered.output.trim().split("\n").slice(-3).join(" ")}`);
      }
      const ran = current.cancelled ? { code: null, output: "" } : await this.exec(choice.agent, agentCommand(choice.agent, task.prompt, { mcpUrl, scratch, model: choice.model }), scratch, this.timeoutMs);
      const cancelled = current.cancelled;
      const ok = ran.code === 0 && !cancelled;
      const hint = ok || cancelled ? null : runFailureHint(choice.agent, ran.output, choice.model);
      const lines = ran.output.trim().split("\n").slice(-8).join("\n");
      result = {
        taskId: task.id,
        ok,
        exitCode: ran.code,
        summary: cancelled ? "cancelled in the studio" : lines || (ok ? "done" : `exited with code ${ran.code}`),
        ...(hint ? { hint } : {}),
        ...(cancelled ? { cancelled: true } : {}),
        endedAt: new Date().toISOString(),
      };
    } catch (err) {
      result = { taskId: task.id, ok: false, exitCode: null, summary: err instanceof Error ? err.message : String(err), endedAt: new Date().toISOString() };
    } finally {
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    }

    try {
      this.last = result;
      this.settle(task, result.ok, result.hint ? `${result.summary}\n${result.hint}` : result.summary);
      this.record(result.ok ? "task finished" : result.cancelled ? "task cancelled" : "task failed");
    } finally {
      this.current = null;
      void this.pump();
    }
  }

  // Runs one agent process group to the end, keeping the tail of its output.
  private exec(agent: RunAgent, command: AgentCommand, cwd: string, timeoutMs: number): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve) => {
      let output = "";
      let child: ChildProcess;
      try {
        child = spawn(command.cmd, command.args, {
          cwd,
          detached: process.platform !== "win32",
          env: agentEnvironment(agent, { ...this.env, ...command.env }),
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        resolve({ code: null, output: `${command.cmd} could not start: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
      let escalation: ReturnType<typeof setTimeout> | undefined;
      let closed: { code: number | null } | undefined;
      let stopping = false;
      let forced = false;
      let timedOut = false;

      // Releases timers and the Studio shutdown hook before the next task starts.
      const finish = (code: number | null, summary = output) => {
        clearTimeout(deadline);
        clearTimeout(escalation);
        untrack();
        if (this.current?.stop === stop) this.current.stop = undefined;
        resolve({ code: timedOut ? null : code, output: summary });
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
        escalation = setTimeout(forceStop, this.killGraceMs);
      };
      if (this.current) this.current.stop = stop;
      // The host may exit on the same signal, so the normal grace timer cannot run during shutdown.
      const untrack = trackAgentStop(() => {
        stop();
        forceStop();
      });

      // Retains a bounded tail across stdout and stderr.
      const keep = (chunk: Buffer) => {
        output = tail(output + chunk.toString("utf8"), OUTPUT_KEEP);
      };
      child.stdout?.on("data", keep);
      child.stderr?.on("data", keep);
      const deadline = setTimeout(() => {
        timedOut = true;
        output = tail(`${output}\nstopped after ${Math.round(timeoutMs / 60000)} min`, OUTPUT_KEEP);
        stop();
      }, timeoutMs);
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
}

let shared: AgentRunner | null = null;

/** The studio server's agent runner; its choice is kept in .aideos/agent.json at the repo root. */
export function agentRunner(): AgentRunner {
  if (!shared) shared = new AgentRunner(path.resolve(__dirname, "../../.aideos/agent.json"));
  return shared;
}
