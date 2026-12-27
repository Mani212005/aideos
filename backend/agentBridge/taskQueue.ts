/**
 * File Description: Pending task queue and lifecycle manager for the Aideos Agent Bridge.
 * Inputs and outputs: task requests -> queued, prioritized agent tasks.
 * Used by: backend/agentBridge/dispatcher.ts, backend/agentBridge/index.ts.
 */

import type { AgentEventType, AgentTask, AgentTaskContext, DispatchChannel } from "./types";
import { traceBus } from "./traceBus";

/** Generates a unique, sortable task identifier. */
function generateTaskId(): string {
  return `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export type TaskLifecycleEvent = "created" | "claimed" | "completed" | "failed";
export type TaskLifecycleListener = (event: TaskLifecycleEvent, task: AgentTask) => void;

export interface CreateTaskParams {
  id?: string;
  eventType: AgentEventType;
  filmId: string;
  filmTitle: string;
  prompt: string;
  context: AgentTaskContext;
  dispatchedChannels: DispatchChannel[];
}

/** In-memory task queue managing life cycles of agent tasks across all dispatch channels. */
export class TaskQueue {
  private tasks = new Map<string, AgentTask>();
  private listeners: TaskLifecycleListener[] = [];

  addListener(listener: TaskLifecycleListener): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private emit(event: TaskLifecycleEvent, task: AgentTask): void {
    for (const listener of this.listeners) {
      try {
        listener(event, task);
      } catch (err) {
        console.error("[TaskQueue] Error in lifecycle listener:", err);
      }
    }
  }

  /** Creates and registers a new pending agent task in the queue. */
  createTask(params: CreateTaskParams): AgentTask {
    const id = params.id || generateTaskId();
    const now = new Date().toISOString();
    const task: AgentTask = {
      id,
      eventType: params.eventType,
      filmId: params.filmId,
      filmTitle: params.filmTitle,
      prompt: params.prompt,
      context: params.context,
      createdAt: now,
      updatedAt: now,
      status: "pending",
      dispatchedChannels: params.dispatchedChannels,
    };
    this.tasks.set(id, task);
    this.emit("created", task);
    return task;
  }

  getTask(id: string): AgentTask | undefined {
    return this.tasks.get(id);
  }

  // The task with this id, or a thrown "not found" error.
  private requireTask(id: string): AgentTask {
    const task = this.tasks.get(id);
    if (!task) {
      throw new Error(`Task with id "${id}" was not found.`);
    }
    return task;
  }

  /** Returns all pending tasks awaiting claim, optionally filtered by film slug. */
  listPendingTasks(filmId?: string): AgentTask[] {
    const pending: AgentTask[] = [];
    for (const task of this.tasks.values()) {
      if (task.status === "pending") {
        if (!filmId || task.filmId === filmId) {
          pending.push(task);
        }
      }
    }
    return pending.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Lists all registered tasks in reverse chronological order. */
  listAllTasks(): AgentTask[] {
    return Array.from(this.tasks.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Transitions a pending task to claimed status for a specific agent. */
  claimTask(id: string, agentId = "agent"): AgentTask {
    const task = this.requireTask(id);
    if (task.status !== "pending") {
      throw new Error(`Task "${id}" cannot be claimed because its status is "${task.status}".`);
    }
    const now = new Date().toISOString();
    task.status = "claimed";
    task.claimedBy = agentId;
    task.claimedAt = now;
    task.updatedAt = now;
    this.emit("claimed", task);
    return task;
  }

  /** Transitions a task to completed status with optional execution results. */
  completeTask(id: string, result?: any): AgentTask {
    const task = this.requireTask(id);
    const now = new Date().toISOString();
    task.status = "completed";
    task.completedAt = now;
    task.result = result;
    task.updatedAt = now;
    this.emit("completed", task);
    return task;
  }

  /** Transitions a task to failed status with the associated error explanation. */
  failTask(id: string, error: string): AgentTask {
    const task = this.requireTask(id);
    const now = new Date().toISOString();
    task.status = "failed";
    task.error = error;
    task.updatedAt = now;
    this.emit("failed", task);
    return task;
  }

  /** Clears all tasks from the queue (used for resets and isolated testing). */
  clear(): void {
    this.tasks.clear();
  }
}

/** Global singleton task queue instance shared across the Aideos backend process. */
export const taskQueue = new TaskQueue();

// Reports each task on the unified trace bus as one step that moves through its lifecycle (dispatched, claimed, then
// completed or failed), so the studio shows its current state rather than a stale row per transition.
taskQueue.addListener((event, task) => {
  if (event === "created") {
    traceBus.recordStep({
      id: `task-${task.id}`,
      phase: "dispatch",
      source: "bridge",
      filmId: task.filmId,
      title: `Task Dispatched: ${task.eventType}`,
      description: `Dispatched task [${task.id}] for film "${task.filmTitle}" across channels: ${task.dispatchedChannels.join(", ")}`,
      status: "pending",
    });
  } else if (event === "claimed") {
    traceBus.recordStep({
      id: `task-${task.id}`,
      phase: "dispatch",
      source: "agent",
      filmId: task.filmId,
      title: `Task Claimed by ${task.claimedBy || "Agent"}`,
      description: `Active coding agent claimed task [${task.id}]`,
      status: "running",
    });
  } else if (event === "completed") {
    traceBus.recordStep({
      id: `task-${task.id}`,
      phase: "complete",
      source: "agent",
      filmId: task.filmId,
      title: `Task Completed: ${task.eventType}`,
      description: `Task [${task.id}] completed successfully by coding agent`,
      status: "done",
      details: task.result ? [`Result: ${typeof task.result === "object" ? JSON.stringify(task.result).slice(0, 120) : String(task.result)}`] : [],
    });
  } else if (event === "failed") {
    traceBus.recordStep({
      id: `task-${task.id}`,
      phase: "dispatch",
      source: "bridge",
      filmId: task.filmId,
      title: `Task Failed: ${task.eventType}`,
      description: `Task [${task.id}] failed: ${task.error || "Unknown error"}`,
      status: "failed",
      error: task.error,
    });
  }
});
