/**
 * File Description: Hands a task of the Studio to the agent the Studio runs. The queue keeps the task either way; when the agent does not take it, the queue alone reaches nobody (see reachedAgent).
 * Inputs and outputs: a dispatch request -> the queued task and the channels it went to.
 * Used by: backend/agentBridge/index.ts, backend/designSpec/designer.ts, backend/designSpec/motionRequests.ts, backend/designSpec/shotTools.ts, backend/reelCut/writer.ts.
 */

import { buildDirectingPrompt, buildTaskContext } from "./contextBuilder";
import { taskQueue } from "./taskQueue";
import { agentRunner } from "../agentRun/runner";
import { assertAiAllowed } from "../noAiGuard";
import { runTaskPrompt } from "../agentRun/prompt";
import type { DispatchChannel, DispatchOptions, DispatchResult } from "./types";

/** True when a dispatch reached an agent that will act on it (the queue alone means nobody will). */
export function reachedAgent(channels: readonly string[]): boolean {
  return channels.includes("agent_run");
}

/** Queues a task and hands it to one agent, never to two. */
export async function dispatchTask(opts: DispatchOptions): Promise<DispatchResult> {
  assertAiAllowed(`dispatchTask(${opts.eventType})`);
  const context = buildTaskContext(opts);
  const prompt = buildDirectingPrompt(opts, context);
  const channels: DispatchChannel[] = ["mcp_queue"];
  const task = taskQueue.createTask({ eventType: opts.eventType, filmId: opts.filmId, filmTitle: context.filmTitle, prompt, context, dispatchedChannels: channels });

  let message = `Task ${task.id} waits: nobody took it`;
  if (agentRunner().enqueue({ id: task.id, eventType: opts.eventType, filmId: opts.filmId, prompt: runTaskPrompt(task.id, prompt) })) {
    channels.push("agent_run");
    message = `Sent task ${task.id} to ${agentRunner().status().agentLabel ?? "your agent"}`;
  }
  task.dispatchedChannels = [...channels];
  return { ok: true, taskId: task.id, task, channels, prompt, message };
}
