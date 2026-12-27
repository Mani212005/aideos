/**
 * File Description: Hands a task of the Studio to an agent: to the one the Studio runs, or, when that one does not take it, to a
 * Firstmate inbox if one is set. The queue keeps the task either way; alone it reaches nobody (see reachedAgent).
 * Inputs and outputs: a dispatch request -> the queued task and the channels it went to.
 * Used by: backend/agentBridge/index.ts, backend/designSpec/designer.ts, backend/designSpec/motionRequests.ts, backend/designSpec/shotTools.ts, backend/reelCut/writer.ts.
 */

import { environment } from "../env";

import fs from "node:fs";
import path from "node:path";
import { buildDirectingPrompt, buildTaskContext } from "./contextBuilder";
import { taskQueue } from "./taskQueue";
import { agentRunner } from "../agentRun/runner";
import { runTaskPrompt } from "../agentRun/prompt";
import type { AgentTask, DispatchChannel, DispatchOptions, DispatchResult } from "./types";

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
    fs.mkdirSync(inboxDir, { recursive: true });

    // Find highest existing numeric sequence in inbox directory
    const maxSeq = Math.max(
      0,
      ...fs.readdirSync(inboxDir).map((file) => Number(file.match(/^(\d+)\.msg$/)?.[1] ?? 0)),
    );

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

/** True when a dispatch reached an agent that will act on it (the queue alone means nobody will). */
export function reachedAgent(channels: readonly string[]): boolean {
  return channels.some((c) => c === "agent_run" || c === "firstmate_inbox");
}

/** Queues a task and hands it to one agent, never to two. */
export async function dispatchTask(opts: DispatchOptions): Promise<DispatchResult> {
  const context = buildTaskContext(opts);
  const prompt = buildDirectingPrompt(opts, context);
  const channels: DispatchChannel[] = ["mcp_queue"];
  const task = taskQueue.createTask({ eventType: opts.eventType, filmId: opts.filmId, filmTitle: context.filmTitle, prompt, context, dispatchedChannels: channels });

  let message = `Task ${task.id} waits: nobody took it`;
  if (agentRunner().enqueue({ id: task.id, eventType: opts.eventType, filmId: opts.filmId, prompt: runTaskPrompt(task.id, prompt) })) {
    channels.push("agent_run");
    message = `Sent task ${task.id} to ${agentRunner().status().agentLabel ?? "your agent"}`;
  } else {
    const inbox = writeFirstmateInboxMessage(task, opts.inboxDir);
    if (inbox.written) {
      channels.push("firstmate_inbox");
      task.inboxMessagePath = inbox.filePath;
      message = `Wrote task ${task.id} to the Firstmate inbox`;
    }
  }
  task.dispatchedChannels = [...channels];
  return { ok: true, taskId: task.id, task, channels, inboxMessagePath: task.inboxMessagePath, prompt, message };
}
