/**
 * File Description: Multi-channel outbound dispatcher and hybrid fallback manager for the Aideos Agent Bridge.
 * Supports idempotent Auto-Prompt dispatch where an existing task counts as open only while younger than
 * OPEN_AFTER_TIMEOUT_MS (10 minutes, measured from when the task was created or last sent) regardless of whether
 * it is pending, claimed, or timed out with a sent pane; completed or failed tasks, or those whose pane delivery
 * failed, are not open. After the window a click creates a new task. Non-idempotent dispatches are never merged.
 * Inputs and outputs: agent task events and dispatch requests -> dispatched tasks and logged events.
 * Used by: backend/agentBridge/index.ts, backend/designSpec/designer.ts.
 */

import { environment } from "../env";

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "../pipeline/filmStore";
import { buildDirectingPrompt, buildTaskContext } from "./contextBuilder";
import { taskQueue } from "./taskQueue";
import { agentRunner } from "../agentRun/runner";
import { OPEN_AFTER_TIMEOUT_MS, paneDelivery, type PaneDelivery, type PaneDeliveryDeps } from "./paneDelivery";
import { runTaskPrompt } from "../agentRun/prompt";
import { errorMessage } from "../fsErrors";
import type { AgentSessionInfo, AgentTask, DispatchChannel, DispatchOptions, DispatchResult } from "./types";

/** Injectable tmux command effect; omitted under Node tests unless explicitly supplied. */
export type DispatchTmuxRun = (args: string[]) => { status: number | null; stdout?: string };

export interface DispatchDeps {
  tmux?: DispatchTmuxRun;
  /** Pane delivery clock and timing, so tests run on virtual time. */
  sleep?: PaneDeliveryDeps["sleep"];
  now?: PaneDeliveryDeps["now"];
  timing?: PaneDeliveryDeps["timing"];
}

/** Runs a tmux command for production dispatches. */
function runTmux(args: string[]): { status: number | null; stdout?: string } {
  return spawnSync("tmux", args, { encoding: "utf8" });
}

/** Default timeout in milliseconds before falling back to in-process server-side execution. */
export const DEFAULT_AGENT_TIMEOUT_MS = 15000;

const SESSION_FILE = path.join(ROOT, ".aideos_session.json");
const EVENTS_LOG = path.join(ROOT, "state", "agent_events.jsonl");

/** The equivalence key and dispatch time of each task created by an idempotent dispatch; weak, so it ends with the task. */
const idempotencyKeys = new WeakMap<AgentTask, { key: string; atMs: number }>();

/** Map storing active fallback timers by task identifier. */
const activeFallbackTimers = new Map<string, NodeJS.Timeout>();

// Automatically defuse fallback timers when a task is claimed or completed, and let a settled task's prompt be sent again
taskQueue.addListener((event, task) => {
  if (event === "claimed" || event === "completed" || event === "failed") {
    cancelFallbackTimer(task.id);
  }
  if (event === "completed" || event === "failed") paneDelivery.release(task.id);
});

/** Reads the active agent session that bin/aideos recorded in .aideos_session.json, or the default tmux session when none is recorded. */
export function getAgentSession(): AgentSessionInfo {
  if (fs.existsSync(SESSION_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
      return {
        agent: data.agent || "claude",
        sessionType: data.sessionType || "tmux",
        tmuxSession: data.tmuxSession || "aideos",
        tmuxPane: data.tmuxPane,
        pid: data.pid,
        updatedAt: data.updatedAt || new Date().toISOString(),
      };
    } catch (err) {
      console.warn(`[AgentBridge] Ignoring unreadable ${path.basename(SESSION_FILE)}, using the default tmux session: ${errorMessage(err)}`);
    }
  }

  return {
    agent: "claude",
    sessionType: "tmux",
    tmuxSession: "aideos",
    updatedAt: new Date().toISOString(),
  };
}

/** Cancels any active fallback timer registered for a specific task. */
export function cancelFallbackTimer(taskId: string): boolean {
  const timer = activeFallbackTimers.get(taskId);
  if (timer) {
    clearTimeout(timer);
    activeFallbackTimers.delete(taskId);
    return true;
  }
  return false;
}

/** Clears all active fallback timers (used for clean resets in test environments). */
export function clearAllFallbackTimers(): void {
  for (const timer of activeFallbackTimers.values()) {
    clearTimeout(timer);
  }
  activeFallbackTimers.clear();
}

/** Writes a durable sequential steering message file for Firstmate crewmate agents. */
export function writeFirstmateInboxMessage(
  task: AgentTask,
  targetInboxDir?: string,
): { written: boolean; filePath?: string; error?: string } {
  const inboxDir = targetInboxDir || environment.FIRSTMATE_STEERING_INBOX || environment.AIDEOS_AGENT_INBOX;
  if (!inboxDir || typeof inboxDir !== "string" || !inboxDir.trim()) {
    return { written: false };
  }

  try {
    if (!fs.existsSync(inboxDir)) {
      fs.mkdirSync(inboxDir, { recursive: true });
    }

    // Find highest existing numeric sequence in inbox directory
    const files = fs.readdirSync(inboxDir);
    let maxSeq = 0;
    for (const file of files) {
      const match = file.match(/^(\d+)\.msg$/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }

    const nextSeq = maxSeq + 1;
    const msgFileName = `${String(nextSeq).padStart(3, "0")}.msg`;
    const fullPath = path.join(inboxDir, msgFileName);

    const messageContent = `# Aideos Studio Task Directive: ${task.eventType}
**Task ID:** ${task.id}
**Film:** ${task.filmTitle} (${task.filmId})
**Created:** ${task.createdAt}

## Directing Prompt
${task.prompt}

## Working Context
- Screenplay: ${task.context.scriptPath || `videos/${task.filmId}/script.md`}
- Film Spec: ${task.context.filmPath || `videos/${task.filmId}/film.json`}
- Voiceover Audio: ${task.context.voiceoverPath || "Not synthesized"}
- Word Timings: ${task.context.voiceoverWordsPath || "None"}
- Duration: ${task.context.durationSec !== undefined ? `${task.context.durationSec}s` : "Unknown"}
- Shots: ${task.context.shotCount !== undefined ? task.context.shotCount : "Unknown"}

## Actions
Claim this task via MCP tool \`aideos_claim_task({ taskId: "${task.id}" })\` or complete work and report back via \`aideos_complete_task({ taskId: "${task.id}" })\`.
`;

    fs.writeFileSync(fullPath, messageContent, "utf8");
    return { written: true, filePath: fullPath };
  } catch (err: any) {
    console.warn("[AgentBridge] Failed to write Firstmate inbox message:", err);
    return { written: false, error: String(err) };
  }
}

/**
 * Writes the local task file (.aideos_task.md) and hands the prompt to the agent's tmux pane. The pane
 * queue sends it when the agent is idle at an empty prompt; `pane` says whether it is sending or queued.
 */
export function dispatchLocalAndTmux(
  prompt: string,
  opts?: { sessionName?: string; pane?: string; taskId?: string; idempotent?: boolean },
  deps: DispatchDeps = {},
): { fileWritten: boolean; pane?: PaneDelivery } {
  let fileWritten = false;

  try {
    fs.writeFileSync(path.join(ROOT, ".aideos_task.md"), prompt, "utf8");
    fileWritten = true;

    const stateDir = path.join(ROOT, "state");
    if (!fs.existsSync(stateDir)) fs.mkdirSync(stateDir, { recursive: true });
    const logEntry = JSON.stringify({
      timestamp: new Date().toISOString(),
      session: opts?.sessionName || "default",
      promptSnippet: prompt.slice(0, 100),
    });
    fs.appendFileSync(EVENTS_LOG, `${logEntry}\n`, "utf8");
  } catch (err) {
    // Name the step that failed: the task file is the hand-off, the event log is only a record.
    console.warn(`[AgentBridge] ${fileWritten ? "Could not append to the agent event log" : "Could not write the local task file"}: ${errorMessage(err)}`);
  }

  const sessionInfo = getAgentSession();
  const targetSession = opts?.sessionName || sessionInfo.tmuxSession || "aideos";
  const targetPane = opts?.pane || sessionInfo.tmuxPane;
  const tmux = deps.tmux ?? (environment.NODE_TEST_CONTEXT || environment.NODE_ENV === "test" ? undefined : runTmux);
  // Only stable pane IDs are safe: tmux also accepts session names as pane targets.
  if (!targetPane || !/^%\d+$/.test(targetPane) || !tmux) return { fileWritten };

  try {
    if (tmux(["has-session", "-t", targetSession]).status !== 0) return { fileWritten };
    const pane = paneDelivery.enqueue(
      { pane: targetPane, agent: sessionInfo.agent, prompt, taskId: opts?.taskId, idempotent: opts?.idempotent },
      { tmux, sleep: deps.sleep, now: deps.now, timing: deps.timing },
    );
    return { fileWritten, pane };
  } catch (err) {
    console.warn(`[AgentBridge] Could not hand the prompt to the tmux pane ${targetPane}: ${errorMessage(err)}`);
    return { fileWritten };
  }
}

/** True when a dispatch reached an agent that will act on it (the queue and the task file alone mean nobody will). */
export function reachedAgent(channels: readonly string[]): boolean {
  return channels.some((c) => c === "agent_run" || c === "tmux" || c === "firstmate_inbox");
}

/** The key under which two dispatches count as the same request: project, event and prompt text. */
function idempotencyKey(opts: DispatchOptions, prompt: string): string {
  return JSON.stringify([opts.filmId, opts.eventType, prompt]);
}

/**
 * The still-open task with this key and where its prompt stands in the agent's terminal, if there is one. An idempotent
 * task counts as open only while younger than OPEN_AFTER_TIMEOUT_MS (10 minutes, measured from when the task was created
 * or last sent) regardless of whether it is pending, claimed, or timed out with a sent pane; completed or failed tasks,
 * or those whose pane delivery failed, are not open.
 */
function findOpenTask(key: string, nowMs: number): { task: AgentTask; pane?: PaneDelivery } | undefined {
  const panes = paneDelivery.list();
  for (const task of taskQueue.listAllTasks()) {
    const record = idempotencyKeys.get(task);
    if (record?.key !== key) continue;
    if (task.status === "completed" || task.status === "failed") continue;
    const pane = panes.find((p) => p.taskId === task.id);
    if (pane?.state === "failed") continue;
    if (task.status === "timed_out" && !pane && !task.inboxMessagePath) continue;
    const age = nowMs - (pane?.sentAtMs ?? record.atMs);
    const waiting = pane?.state === "queued" || pane?.state === "sending";
    if (waiting || age <= OPEN_AFTER_TIMEOUT_MS) return { task, pane };
  }
  return undefined;
}

/** What an idempotent dispatch returns when it reuses the open task: nothing new is created or sent. */
function reusedDispatch(task: AgentTask, pane: PaneDelivery | undefined): DispatchResult {
  const standing = task.status === "claimed" ? "running" : pane?.state === "sent" ? "sent to your agent" : "queued";
  return {
    ok: true,
    duplicate: true,
    taskId: task.id,
    task,
    channels: [...task.dispatchedChannels],
    inboxMessagePath: task.inboxMessagePath,
    prompt: task.prompt,
    fallbackScheduled: false,
    fallbackTimeoutMs: task.timeoutMs,
    pane: pane && { ...pane, duplicate: true },
    message: `Task ${task.id} is already ${standing}, so it was not queued twice`,
  };
}

/** Dispatches a rich task across all active channels with automatic hybrid fallback. */
export async function dispatchTask(opts: DispatchOptions, deps: DispatchDeps = {}): Promise<DispatchResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;
  const context = buildTaskContext(opts);
  const prompt = buildDirectingPrompt(opts, context);

  const channels: DispatchChannel[] = ["mcp_queue", "file_inbox"];

  // 0. Idempotent callers reuse an equivalent open task. The lookup and the create below run with no await
  // between them, so concurrent requests (a double click, a client retry) are serialized and one task results.
  const nowMs = (deps.now ?? Date.now)();
  const key = opts.idempotent ? idempotencyKey(opts, prompt) : undefined;
  const open = key ? findOpenTask(key, nowMs) : undefined;
  if (open) return reusedDispatch(open.task, open.pane);

  // 1. Channel B: Enqueue task in TaskQueue
  const task = taskQueue.createTask({
    eventType: opts.eventType,
    filmId: opts.filmId,
    filmTitle: context.filmTitle,
    prompt,
    context,
    dispatchedChannels: channels,
    timeoutMs,
  });
  if (key) idempotencyKeys.set(task, { key, atMs: nowMs });

  // 1b. The agent the studio runs (chosen in the Agent sheet). When it takes the task, the local channels
  // are skipped so a machine with both a chosen agent and a tmux session never runs a task twice.
  const ran = agentRunner().enqueue({ id: task.id, eventType: opts.eventType, filmId: opts.filmId, prompt: runTaskPrompt(task.id, prompt) });
  if (ran) {
    channels.splice(channels.indexOf("file_inbox"), 1);
    channels.push("agent_run");
    task.dispatchedChannels = [...channels];
    return {
      ok: true,
      taskId: task.id,
      task,
      channels,
      prompt,
      fallbackScheduled: false,
      fallbackTimeoutMs: timeoutMs,
      message: `Sent task ${task.id} to ${agentRunner().status().agentLabel ?? "your agent"}`,
    };
  }

  // 2. Channel A: Firstmate Steering Inbox
  const inboxResult = writeFirstmateInboxMessage(task, opts.inboxDir);
  if (inboxResult.written) {
    channels.push("firstmate_inbox");
    task.dispatchedChannels = [...channels];
    task.inboxMessagePath = inboxResult.filePath;
  }

  // 3. Channel C: Local file & tmux
  const localResult = dispatchLocalAndTmux(prompt, {
    sessionName: opts.sessionName,
    pane: opts.pane,
    taskId: task.id,
    idempotent: opts.idempotent,
  }, deps);
  const pane = localResult.pane;
  if (pane && pane.state !== "failed") {
    channels.push("tmux");
    task.dispatchedChannels = [...channels];
  }

  // 4. Hybrid Fallback (Approved Decision 1)
  const enableFallback = opts.enableFallback !== false;
  let fallbackScheduled = false;

  if (enableFallback) {
    fallbackScheduled = true;
    const timer = setTimeout(async () => {
      activeFallbackTimers.delete(task.id);
      const current = taskQueue.getTask(task.id);
      if (current && current.status === "pending") {
        taskQueue.timeoutTask(task.id);
        if (opts.fallbackHandler) {
          try {
            await opts.fallbackHandler(current);
          } catch (err) {
            console.error(`[AgentBridge] Fallback execution failed for task ${task.id}:`, err);
            taskQueue.failTask(task.id, String(err));
          }
        }
      }
    }, timeoutMs);

    // Unref timer so it does not keep node processes or tests artificially alive
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    activeFallbackTimers.set(task.id, timer);
  }

  return {
    ok: true,
    taskId: task.id,
    task,
    channels,
    inboxMessagePath: inboxResult.filePath,
    prompt,
    fallbackScheduled,
    fallbackTimeoutMs: timeoutMs,
    pane,
    message: paneMessage(task.id, channels, pane),
  };
}

/** The one-line status the studio shows for a dispatch, saying when the prompt is queued behind a busy agent. */
function paneMessage(taskId: string, channels: DispatchChannel[], pane?: PaneDelivery): string {
  if (pane?.duplicate) return `Task ${taskId}: the same prompt is already waiting for your ${pane.agent} agent, so it was not queued twice`;
  if (pane?.state === "queued") return `Task ${taskId} queued: your ${pane.agent} agent is busy, the prompt is sent when it is idle`;
  return `Dispatched task ${taskId} across channels: ${channels.join(", ")}`;
}
