/**
 * File Description: The studio-run agent. The owner picks one installed coding agent in the Agent sheet; every task the
 * studio sends then starts that agent at once, in an empty scratch folder, confined to the studio's aideos MCP tools, through
 * the driver that fits the agent (ACP for Antigravity, one headless command for the others). Tasks run one at a time in order.
 * Status is the run itself (idle or running a task), never a guess from check-in times, and the task's state in the task queue
 * follows the run: claimed when it starts, completed or failed when it ends. What the agent does while it runs (its messages,
 * tool calls and refused requests) goes to the trace bus and the activity the Agent sheet shows.
 * Inputs and outputs: the agent choice (kept in .aideos/agent.json) and tasks from the dispatcher -> agent runs, task queue
 * transitions (which the task queue reports on the trace bus), trace steps, and the status the Agent sheet shows.
 * Used by: backend/agentBridge/dispatcher.ts, backend/agentRun/mcpRoute.ts, backend/studioChat/chat.ts, editor/vite.config.ts,
 * backend/agentRun/agentRun.test.ts.
 */

import { environment } from "../env";

import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { taskQueue } from "../agentBridge/taskQueue";
import { traceBus, type TraceStatus } from "../agentBridge/traceBus";
import { acpDriver } from "./acpDriver";
import { claudeChatDriver } from "./claudeChatDriver";
import { codexChatDriver } from "./codexChatDriver";
import { connectionManager } from "./connections";
import type { AgentAlternative, AgentDecision, SeatedMaker } from "./connectionTypes";
import { removeStaleAgyServerOnce } from "./agyMigration";
import { installedAgents, isRunAgent, runFailureHint, RUN_AGENT_LABEL, type RunAgent } from "./agents";
import type { AgentDriver, RunEvent, RunStop } from "./driver";
import { acpLaunchFor } from "./launchTable";
import { oneShotDriver } from "./oneShotDriver";

const CHAT_DRIVERS: Partial<Record<RunAgent, AgentDriver>> = { claude: claudeChatDriver, codex: codexChatDriver };

/** Longest a single task may run before it is stopped. */
export const RUN_TIMEOUT_MS = 30 * 60 * 1000;
/** How long a cancelled ACP run has to end by itself before its process group is stopped. */
const CANCEL_WAIT_MS = 10 * 1000;
/** Longest an ACP agent may stay silent before it is treated as dead. */
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const KILL_GRACE_MS = 5000;
const ACTIVITY_KEEP = 60;
const CONFINED_EVENT_TYPES: ReadonlySet<string> = new Set(["design_film", "studio_chat", "reel_cut"]);
/** How many characters of the agent's own words one trace step keeps. */
const TRACE_TEXT_KEEP = 600;

/** A task handed to the agent. */
export interface RunTask {
  id: string;
  eventType: string;
  filmId: string;
  prompt: string;
  /** Set for a message of the film chat, which has a folder and a session of its own and wants to hear what the agent does. */
  conversation?: RunConversation;
  /** Pins a conversation to the maker it started with so it never switches mid-conversation. */
  pinnedAgent?: RunAgent;
}

/** One chat message as the runner carries it out. */
export interface RunConversation {
  /** Called when the agent takes the message: what to say to it, the folder the conversation lives in and the agent's session, when it has one. */
  begin(agent: RunAgent): { prompt: string; folder: string; session?: string };
  onEvent(event: RunEvent): void;
  /** Called once with how it ended, also when it never started; `answer` is everything the agent said last. */
  end(result: RunResult, answer: string): void;
}

/** How a run ended. */
export interface RunResult {
  taskId: string;
  ok: boolean;
  /** The process exit code; null when it never started or was stopped by a signal. */
  exitCode: number | null;
  /** The last lines the agent said or printed. */
  summary: string;
  /** Why the run ended, when the driver knows. */
  stop?: RunStop;
  /** What to do about a model or login failure, when the output shows one. */
  hint?: string;
  /** The saved conversation is gone. A fresh turn needs the previous messages. */
  sessionLost?: boolean;
  /** Ticked and connected makers that could take this task when the chosen/pinned one cannot. */
  alternatives?: AgentAlternative[];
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
  effort?: string;
  /** Who answers in the film chat; also set when nobody was chosen and the chat's default is installed. */
  chatAgent?: RunAgent;
  chatAgentLabel?: string;
  running?: { taskId: string; eventType: string; filmId: string; startedAt: string };
  queued: number;
  lastResult?: RunResult;
  activity: RunActivity[];
}

/** The persisted choice. */
interface Choice {
  agent: RunAgent;
  model?: string;
  effort?: string;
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
  /** How long a cancelled ACP agent has to end its prompt before its process group is stopped. */
  cancelWaitMs?: number;
  /** Longest an ACP agent may stay silent before the run is stopped. */
  idleTimeoutMs?: number;
  /** The agent that answers in the film chat when it is installed and the owner never chose or removed one. Nothing else starts it: other tasks wait for a choice. */
  chatDefault?: RunAgent;
  /** Who does the next task, by the same rule as `decide`, as far as is known now. */
  whoWorks?: (savedChoice: RunAgent | null, pinnedAgent?: RunAgent | null) => SeatedMaker | null;
  /** Async decision hook (waits for bounded cold-start probes, never silently switches a chosen/pinned maker). */
  decide?: (savedChoice: RunAgent | null, pinnedAgent?: RunAgent | null) => Promise<AgentDecision>;
}

// The host agents reach the studio on: loopback for a wildcard or loopback bind, the bound address itself for a specific interface.
function studioHost(address: string): string {
  const plain = address.replace(/^::ffff:/, "");
  if (plain === "0.0.0.0") return "127.0.0.1";
  if (plain === "::") return "[::1]";
  return plain.includes(":") ? `[${plain}]` : plain;
}

// The task being run, the signal that stops its agent and whether the owner cancelled it.
interface Running {
  task: RunTask;
  startedAt: string;
  abort: AbortController;
  cancelled: boolean;
  workDir?: string;
}

// Maps an agent tool status onto a trace step status.
function traceStatusOf(status: "pending" | "in_progress" | "completed" | "failed"): TraceStatus {
  return status === "completed" ? "done" : status === "failed" ? "failed" : "running";
}

/** The agent the studio runs for its tasks. */
export class AgentRunner {
  private choice: Choice | null;
  private studioUrl: string | null = null;
  private queue: RunTask[] = [];
  private current: Running | null = null;
  private decidingTask: { task: RunTask; cancelled: boolean } | null = null;
  private last: RunResult | undefined;
  private activities: RunActivity[] = [];
  private seq = 0;
  private idleWaiters: Array<() => void> = [];

  private readonly file: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly tmpDir: string;
  private readonly timeoutMs: number;
  private readonly killGraceMs: number;
  private readonly cancelWaitMs: number;
  private readonly idleTimeoutMs: number;
  private readonly chatDefault: RunAgent | undefined;
  private readonly whoWorks: RunnerDeps["whoWorks"];
  private readonly decide: ((savedChoice: RunAgent | null, pinnedAgent?: RunAgent | null) => Promise<AgentDecision>) | undefined;

  // Plain fields rather than parameter properties: the editor build allows only erasable syntax.
  constructor(file: string, deps: RunnerDeps = {}) {
    this.file = file;
    this.env = deps.env ?? { ...environment };
    this.tmpDir = deps.tmpDir ?? os.tmpdir();
    this.timeoutMs = deps.timeoutMs ?? RUN_TIMEOUT_MS;
    this.killGraceMs = deps.killGraceMs ?? KILL_GRACE_MS;
    this.cancelWaitMs = deps.cancelWaitMs ?? CANCEL_WAIT_MS;
    this.idleTimeoutMs = deps.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
    this.choice = this.load();
    this.chatDefault = deps.chatDefault;
    this.whoWorks = deps.whoWorks;
    this.decide = deps.decide;
  }

  // Reads the saved choice; a missing or unreadable file means no agent is chosen.
  private load(): Choice | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!isRunAgent(raw?.agent)) return null;
      return {
        agent: raw.agent,
        ...(typeof raw.model === "string" && raw.model.trim() ? { model: raw.model.trim() } : {}),
        ...(typeof raw.effort === "string" && raw.effort.trim() ? { effort: raw.effort.trim() } : {}),
      };
    } catch {
      return null;
    }
  }

  // Writes the choice; a removed agent is written down too, so the default does not come back by itself.
  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.choice ?? { agent: null }, null, 2) + "\n", { mode: 0o600 });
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

  /** Who takes the next message of a conversation, and whether that maker can work now. */
  seated(pinnedAgent?: RunAgent | null): SeatedMaker | null {
    if (this.whoWorks) return this.whoWorks(this.choice?.agent ?? null, pinnedAgent);
    if (this.choice) return { id: this.choice.agent, state: "connected" };
    if (fs.existsSync(this.file) || !this.chatDefault || !this.installed().includes(this.chatDefault)) return null;
    return { id: this.chatDefault, state: "connected" };
  }

  // A maker with the model and the thinking level the owner chose for it.
  private seatOf(agent: RunAgent): Choice {
    return this.choice?.agent === agent ? this.choice : { agent };
  }

  /** The agent that takes the next message of a conversation. */
  chatAgent(pinnedAgent?: RunAgent | null): Choice | null {
    const seated = this.seated(pinnedAgent);
    return seated && this.seatOf(seated.id);
  }

  // The agent a task goes to. Without the makers' states only the chat has a default; other tasks wait for a choice.
  private agentFor(task: RunTask): Choice | null {
    return task.conversation || this.whoWorks ? this.chatAgent(task.pinnedAgent) : this.choice;
  }

  /** True when cold-start/explicit-choice checks run asynchronously inside pump(). */
  hasAsyncDecide(): boolean {
    return this.decide !== undefined;
  }

  /** Chooses the agent (plus optional model and thinking level) that runs the studio's tasks. Refuses an agent that is not installed. */
  choose(agent: unknown, model?: unknown, effort?: unknown): Choice {
    if (!isRunAgent(agent)) throw new Error(`agent must be one of ${Object.keys(RUN_AGENT_LABEL).join(", ")}`);
    if (!this.installed().includes(agent)) throw new Error(`${RUN_AGENT_LABEL[agent]} is not installed on this machine (no \`${agent}\` on PATH)`);
    const trimmed = typeof model === "string" ? model.trim().slice(0, 120) : "";
    const trimmedEffort = typeof effort === "string" ? effort.trim().slice(0, 40) : "";
    this.choice = { agent, ...(trimmed ? { model: trimmed } : {}), ...(trimmedEffort ? { effort: trimmedEffort } : {}) };
    this.save();
    return this.choice;
  }

  /** Stops using an agent: the running task is cancelled and queued tasks fail. */
  clear(): void {
    this.choice = null;
    this.save();
    for (const task of this.queue.splice(0)) this.drop(task, "the agent was removed in the studio before this task started");
    this.cancel();
  }

  /** What the Agent sheet shows. */
  status(): RunnerStatus {
    const c = this.choice;
    const chat = this.chatAgent();
    return {
      installed: this.installed(),
      ...(c ? { agent: c.agent, agentLabel: RUN_AGENT_LABEL[c.agent], ...(c.model ? { model: c.model } : {}), ...(c.effort ? { effort: c.effort } : {}) } : {}),
      ...(chat ? { chatAgent: chat.agent, chatAgentLabel: RUN_AGENT_LABEL[chat.agent] } : {}),
      ...(this.current
        ? { running: { taskId: this.current.task.id, eventType: this.current.task.eventType, filmId: this.current.task.filmId, startedAt: this.current.startedAt } }
        : {}),
      // A task still waits while it is decided who takes it.
      queued: this.queue.length + (this.decidingTask ? 1 : 0),
      ...(this.last ? { lastResult: this.last } : {}),
      activity: this.activities.slice(-12),
    };
  }

  /** Queues a task for the chosen agent and starts it when the agent is free. False when no agent is chosen or the confined toolset cannot finish the task's event type. */
  enqueue(task: RunTask): boolean {
    if (!CONFINED_EVENT_TYPES.has(task.eventType)) return false;
    if (!this.mcpUrl()) return false;
    if (!this.decide && !this.agentFor(task)) return false;
    this.queue.push(task);
    void this.pump();
    return true;
  }

  /** Stops the running task, a task awaiting decide(), or with an id that task even when it still waits. False when there is nothing to stop. */
  cancel(taskId?: string): boolean {
    const waiting = taskId === undefined ? -1 : this.queue.findIndex((task) => task.id === taskId);
    if (waiting >= 0) {
      this.drop(this.queue.splice(waiting, 1)[0], "cancelled in the studio", true);
      return true;
    }
    if (this.decidingTask && (taskId === undefined || this.decidingTask.task.id === taskId)) {
      this.decidingTask.cancelled = true;
      return true;
    }
    if (!this.current || (taskId !== undefined && this.current.task.id !== taskId)) return false;
    this.current.cancelled = true;
    this.current.abort.abort();
    return true;
  }

  /** The run's real working/asset folder (for Gemini, its --gemini-dir), used to confine Studio picture hand-overs. */
  handoverDir(): string | null {
    return this.current?.workDir ?? null;
  }

  /** Records a tool call the agent made through the studio's MCP endpoint, when a task is running. */
  recordToolCall(text: string): void {
    if (this.current) this.record(text);
  }

  /** Resolves once nothing runs and nothing is queued. */
  whenIdle(): Promise<void> {
    if (!this.current && !this.decidingTask && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  // Appends an activity line.
  private record(text: string): void {
    this.activities.push({ seq: ++this.seq, at: new Date().toISOString(), text: text.slice(0, 300) });
    if (this.activities.length > ACTIVITY_KEEP) this.activities = this.activities.slice(-ACTIVITY_KEEP);
  }

  // Ends a task that never started.
  private drop(task: RunTask, summary: string, cancelled = false, alternatives?: AgentAlternative[]): void {
    this.settle(task, false, summary);
    const result: RunResult = {
      taskId: task.id,
      ok: false,
      exitCode: null,
      summary,
      ...(alternatives ? { alternatives } : {}),
      ...(cancelled ? { cancelled } : {}),
      endedAt: new Date().toISOString(),
    };
    this.last = result;
    task.conversation?.end(result, "");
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
    if (this.current || this.decidingTask) return;
    const task = this.queue.shift();
    if (!task) {
      for (const resolve of this.idleWaiters.splice(0)) resolve();
      return;
    }
    let choice = this.agentFor(task);
    if (this.decide) {
      const pending = { task, cancelled: false };
      this.decidingTask = pending;
      let decision: AgentDecision;
      try {
        decision = await this.decide(this.choice?.agent ?? null, task.pinnedAgent ?? null);
      } catch (err) {
        this.decidingTask = null;
        this.drop(task, pending.cancelled ? "cancelled in the studio" : err instanceof Error ? err.message : String(err), pending.cancelled);
        return this.pump();
      }
      this.decidingTask = null;
      if (pending.cancelled) {
        this.drop(task, "cancelled in the studio", true);
        return this.pump();
      }
      if (decision.blocked) {
        this.drop(task, decision.blocked.message, false, decision.blocked.alternatives);
        return this.pump();
      }
      choice = decision.agent ? this.seatOf(decision.agent) : null;
    }
    if (!choice) {
      this.drop(task, this.decide ? "No agent is ticked and connected." : "no agent is chosen any more");
      return this.pump();
    }
    const startedAt = new Date().toISOString();
    const current: Running = { task, startedAt, abort: new AbortController(), cancelled: false };
    this.current = current;
    const chat = task.conversation;
    const driver: AgentDriver = acpLaunchFor(choice.agent) ? acpDriver : (chat && CHAT_DRIVERS[choice.agent]) || oneShotDriver;
    const trace = this.traceFor(task);
    let scratch: string | undefined;
    let result: RunResult;
    let answer = "";
    try {
      const queued = taskQueue.getTask(task.id);
      if (queued?.status === "pending") taskQueue.claimTask(task.id, `studio:${choice.agent}`);
      this.record(`started ${task.eventType} for ${task.filmId}`);
      const begun = chat?.begin(choice.agent);
      if (!begun) scratch = fs.mkdtempSync(path.join(this.tmpDir, "aideos-task-"));
      current.workDir = begun?.folder ?? scratch;
      // A chat may touch only the film it is about; the endpoint holds the agent to it.
      const mcpUrl = begun ? `${this.mcpUrl()!}?film=${encodeURIComponent(task.filmId)}` : this.mcpUrl()!;
      if (choice.agent === "agy") {
        const note = await removeStaleAgyServerOnce(this.env, path.join(path.dirname(this.file), "agy-global-mcp-cleaned"));
        if (note) this.record(note);
      }
      const claudeAuthMode = choice.agent === "claude" ? connectionManager().claudeAuthMode() : undefined;
      const ran = current.cancelled
        ? { ok: false, stop: "cancelled" as const, exitCode: null, output: "", hint: undefined }
        : await driver.run(
            { agent: choice.agent, prompt: begun?.prompt ?? task.prompt, mcpUrl, scratch: begun?.folder ?? scratch!, onWorkDir: (dir) => { if (this.current === current) current.workDir = dir; }, model: choice.model, effort: choice.effort, ...(claudeAuthMode ? { claudeAuthMode } : {}), ...(begun ? { conversation: { session: begun.session } } : {}), env: this.env, timeoutMs: this.timeoutMs, killGraceMs: this.killGraceMs, cancelWaitMs: this.cancelWaitMs, idleTimeoutMs: this.idleTimeoutMs },
            chat
              ? (event) => {
                  trace.onEvent(event);
                  chat.onEvent(event);
                }
              : trace.onEvent,
            current.abort.signal,
          );
      trace.finish(ran.stop);
      const cancelled = current.cancelled;
      const ok = ran.ok && !cancelled;
      if (!cancelled) {
        if (ok) connectionManager().recordRunSuccess(choice.agent);
        else connectionManager().recordRunFailure(choice.agent, ran.stop, ran.errorText ?? "");
      }
      const blocked = ok || cancelled ? undefined : connectionManager().blockedNow(choice.agent);
      const hint = ok || cancelled ? null : (ran.hint ?? (blocked?.state === "allowance_empty" ? blocked.message : runFailureHint(choice.agent, ran.output, choice.model)));
      answer = ran.output.trim();
      const lines = ran.output.trim().split("\n").slice(-8).join("\n");
      result = {
        taskId: task.id,
        ok,
        exitCode: ran.exitCode,
        ...(ran.sessionLost ? { sessionLost: true } : {}),
        stop: cancelled ? "cancelled" : ran.stop,
        summary: cancelled ? "cancelled in the studio" : lines || (ok ? "done" : ran.exitCode === null ? `stopped (${ran.stop})` : `exited with code ${ran.exitCode}`),
        ...(hint ? { hint } : {}),
        ...(cancelled ? { cancelled: true } : {}),
        ...(blocked ? { alternatives: blocked.alternatives } : {}),
        endedAt: new Date().toISOString(),
      };
    } catch (err) {
      trace.finish("error");
      result = { taskId: task.id, ok: false, exitCode: null, stop: "error", summary: err instanceof Error ? err.message : String(err), endedAt: new Date().toISOString() };
    } finally {
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    }

    try {
      this.last = result;
      this.settle(task, result.ok, result.hint ? `${result.summary}\n${result.hint}` : result.summary);
      this.record(result.ok ? "task finished" : result.cancelled ? "task cancelled" : "task failed");
      chat?.end(result, answer);
    } finally {
      this.current = null;
      void this.pump();
    }
  }

  // Sends what a driver reports to the trace bus and the activity the Agent sheet shows; finish() closes the run's last open message.
  private traceFor(task: RunTask): { onEvent: (event: RunEvent) => void; finish: (stop: RunStop) => void } {
    const base = { phase: "authoring", source: "agent", filmId: task.filmId } as const;
    let said = "";
    let sayCount = 0;
    // Records the agent's words since the last tool call as one trace step.
    const flush = (): void => {
      const text = said.trim();
      said = "";
      if (!text) return;
      traceBus.recordStep({ ...base, id: `agent-${task.id}-say-${++sayCount}`, title: "Agent message", description: text.slice(0, TRACE_TEXT_KEEP), status: "done", metadata: { taskId: task.id } });
    };
    return {
      onEvent: (event) => {
        if (event.type === "text") {
          said += event.text;
        } else if (event.type === "tool") {
          flush();
          traceBus.recordStep({ ...base, id: `agent-${task.id}-tool-${event.id}`, title: event.title.slice(0, 160), status: traceStatusOf(event.status), metadata: { taskId: task.id, toolCallId: event.id } });
        } else if (event.type === "blocked") {
          flush();
          const title = event.title.slice(0, 160);
          this.record(`refused: ${title}`);
          traceBus.recordStep({ ...base, id: `agent-${task.id}-refused-${++sayCount}`, title: `Refused: ${title}`, description: "The studio lets this agent use only its own aideos tools.", status: "failed", metadata: { taskId: task.id, refused: true } });
        } else if (event.type === "note") {
          this.record(event.text);
        }
      },
      finish: flush,
    };
  }
}

let shared: AgentRunner | null = null;

/** The studio server's agent runner; its choice is kept in .aideos/agent.json at the repo root. A saved choice or pinned conversation never silently switches; cold starts wait for bounded probes. */
export function agentRunner(): AgentRunner {
  if (!shared) {
    connectionManager().setDefaultTickHint(() => shared?.chosen()?.agent ?? null);
    shared = new AgentRunner(path.resolve(__dirname, "../../.aideos/agent.json"), {
      whoWorks: (saved, pinned) => connectionManager().whoWorks(saved, pinned),
      decide: (saved, pinned) => connectionManager().decideAgent(saved, pinned),
    });
  }
  return shared;
}
