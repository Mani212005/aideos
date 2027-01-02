/**
 * File Description: In-memory live activity store for the Studio's visible work view. Captures streamed thinking blocks, tool commands, real inputs/answers (redacted and bounded), durations, and last sign-of-life timestamps per film for both team runs and solo film chat, and broadcasts snapshots to local SSE listeners.
 * Inputs and outputs: run lifecycle calls (startRun, recordEvent, endRun) -> per-film FilmLiveActivity snapshots and live subscriber updates.
 * Used by: backend/team/studioTeam.ts, backend/studioChat/chat.ts, backend/team/routes.ts, backend/server/routes/liveEvents.ts, backend/agentBridge/liveActivity.test.ts.
 */

import type { AgentId, Job } from "../agentRun/connectionTypes";
import type { RunEvent } from "../agentRun/driver";
import { isToolResultError } from "../agentRun/toolResultError";
import {
  describeLiveCommand,
  MAKER_THINKING_SUPPORT,
  type FilmLiveActivity,
  type LiveCommandStep,
  type LiveFeedEntry,
  type LiveRunMeta,
  type LiveThoughtBlock,
} from "./liveActivityTypes";

const MAX_ENTRIES_PER_FILM = 80;
const MAX_RUNS_PER_FILM = 12;
const MAX_THOUGHT_CHARS = 4000;
const MAX_DETAIL_CHARS = 2000;
const THOUGHT_BROADCAST_THROTTLE_MS = 120;

const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|password|authorization|cookie|credential)/i;
const SECRET_VALUE_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g;
const DATA_URL_RE = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{64,}/gi;

// Redacts secret-like tokens and long base64 data URLs before text enters the live view.
function sanitizeText(raw: string, maxChars = MAX_DETAIL_CHARS): string {
  const cleaned = raw
    .replace(DATA_URL_RE, "[image data omitted]")
    .replace(SECRET_VALUE_RE, "[redacted]");
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 3)}...`;
}

// Formats tool input safely with secret keys and huge inline blobs (such as raw SVG/base64) shortened.
function formatArgs(input: Record<string, unknown> | undefined): string | undefined {
  if (!input || Object.keys(input).length === 0) return undefined;
  const scrubbed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (SECRET_KEY_RE.test(key)) {
      scrubbed[key] = "[redacted]";
    } else if (typeof value === "string" && value.length > 600) {
      scrubbed[key] = `${sanitizeText(value, 500)} (${value.length} chars)`;
    } else {
      scrubbed[key] = value;
    }
  }
  try {
    return sanitizeText(JSON.stringify(scrubbed, null, 2), MAX_DETAIL_CHARS);
  } catch {
    return undefined;
  }
}

export interface StartLiveRunInput {
  filmId: string;
  runId: string;
  wishId: string;
  agent: AgentId;
  model?: string;
  effort?: string;
  job?: Job;
  now?: string;
}

interface FilmBucket {
  runs: LiveRunMeta[];
  entries: LiveFeedEntry[];
  lastActivityAt: string | null;
  /** Latest open thought entry per runId so streamed chunks coalesce into one calm block. */
  openThoughtId: Map<string, string>;
  /** Pending throttled broadcast timer for rapid thought chunk streams. */
  throttleTimer?: ReturnType<typeof setTimeout>;
}

export type LiveActivityListener = (activity: FilmLiveActivity) => void;

/** Stores live thinking and command activity per film and broadcasts snapshots to subscribers. */
export class LiveActivityStore {
  private readonly films = new Map<string, FilmBucket>();
  private readonly listeners = new Set<LiveActivityListener>();
  private seq = 0;

  private bucket(filmId: string): FilmBucket {
    let entry = this.films.get(filmId);
    if (!entry) {
      entry = { runs: [], entries: [], lastActivityAt: null, openThoughtId: new Map() };
      this.films.set(filmId, entry);
    }
    return entry;
  }

  /** Subscribes to live activity snapshots for every film. */
  subscribeAll(listener: LiveActivityListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Returns the current live activity snapshot for a film. */
  snapshot(filmId: string): FilmLiveActivity {
    const entry = this.films.get(filmId);
    if (!entry) return { filmId, runs: [], entries: [], lastActivityAt: null };
    return {
      filmId,
      runs: entry.runs.map((run) => ({ ...run })),
      entries: entry.entries.map((item) =>
        item.entryKind === "thought"
          ? { entryKind: "thought", thought: { ...item.thought } }
          : { entryKind: "command", step: { ...item.step } },
      ),
      lastActivityAt: entry.lastActivityAt,
    };
  }

  /** Registers the start of a model run (team job or solo chat message). */
  startRun(input: StartLiveRunInput): void {
    const now = input.now ?? new Date().toISOString();
    const bucket = this.bucket(input.filmId);
    bucket.openThoughtId.delete(input.runId);
    const meta: LiveRunMeta = {
      runId: input.runId,
      wishId: input.wishId,
      filmId: input.filmId,
      agent: input.agent,
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.job ? { job: input.job } : {}),
      thinkingAvailability: MAKER_THINKING_SUPPORT[input.agent],
      startedAt: now,
      lastActivityAt: now,
      active: true,
    };
    const existingIdx = bucket.runs.findIndex((r) => r.runId === input.runId);
    if (existingIdx >= 0) bucket.runs[existingIdx] = meta;
    else {
      bucket.runs.push(meta);
      if (bucket.runs.length > MAX_RUNS_PER_FILM) bucket.runs.splice(0, bucket.runs.length - MAX_RUNS_PER_FILM);
    }
    bucket.lastActivityAt = now;
    this.emitNow(input.filmId);
  }

  /** Records one streamed RunEvent from a driver into the film's live activity feed. */
  recordEvent(filmId: string, runId: string, event: RunEvent, now = new Date().toISOString()): void {
    const bucket = this.films.get(filmId);
    const run = bucket?.runs.find((r) => r.runId === runId);
    if (!bucket || !run) return;

    run.lastActivityAt = now;
    bucket.lastActivityAt = now;

    if (event.type === "thought") {
      if (!event.text) return;
      const openId = bucket.openThoughtId.get(runId);
      const existing = openId
        ? bucket.entries.find((e): e is { entryKind: "thought"; thought: LiveThoughtBlock } => e.entryKind === "thought" && e.thought.id === openId)
        : undefined;
      if (existing) {
        const nextText = existing.thought.text + event.text;
        existing.thought.text =
          nextText.length > MAX_THOUGHT_CHARS ? `...${nextText.slice(-(MAX_THOUGHT_CHARS - 3))}` : nextText;
        existing.thought.updatedAt = now;
        this.emitThrottled(filmId);
        return;
      }
      const id = `th-${++this.seq}`;
      const block: LiveThoughtBlock = {
        id,
        runId,
        wishId: run.wishId,
        ...(run.job ? { job: run.job } : {}),
        kind: event.kind ?? (run.thinkingAvailability === "summary" ? "summary" : "full"),
        text: sanitizeText(event.text, MAX_THOUGHT_CHARS),
        startedAt: now,
        updatedAt: now,
      };
      bucket.openThoughtId.set(runId, id);
      this.pushEntry(bucket, { entryKind: "thought", thought: block });
      this.emitThrottled(filmId);
      return;
    }

    if (event.type === "text") {
      // Text output marks a boundary after a thinking block so later thoughts start cleanly.
      if (event.text.trim()) bucket.openThoughtId.delete(runId);
      this.emitThrottled(filmId);
      return;
    }

    if (event.type === "tool") {
      bucket.openThoughtId.delete(runId);
      const stepId = `${runId}:${event.id}`;
      const existing = bucket.entries.find(
        (e): e is { entryKind: "command"; step: LiveCommandStep } => e.entryKind === "command" && e.step.id === stepId,
      );
      const described = describeLiveCommand(event.title, event.input);
      const args = formatArgs(event.input);
      const answer = event.output ? sanitizeText(event.output, MAX_DETAIL_CHARS) : undefined;
      const mappedStatus: LiveCommandStep["status"] =
        event.status === "failed" || (event.status === "completed" && isToolResultError(event.output))
          ? "failed"
          : event.status === "completed"
            ? "done"
            : "running";

      if (existing) {
        const step = existing.step;
        step.command = event.title || step.command;
        // Keep a richer label from the initial input if a completion update arrives without input.
        if (event.input || !step.label) {
          step.label = described.label;
          step.plainNote = described.plainNote;
        }
        if (args) step.args = args;
        if (answer) step.answer = answer;
        step.status = mappedStatus;
        if (mappedStatus === "done" || mappedStatus === "failed") {
          step.endedAt = now;
          step.durationMs = Math.max(0, Date.parse(now) - Date.parse(step.startedAt));
        }
      } else {
        const step: LiveCommandStep = {
          id: stepId,
          runId,
          wishId: run.wishId,
          ...(run.job ? { job: run.job } : {}),
          command: event.title,
          label: described.label,
          ...(described.plainNote ? { plainNote: described.plainNote } : {}),
          status: mappedStatus,
          startedAt: now,
          ...(mappedStatus === "done" || mappedStatus === "failed" ? { endedAt: now, durationMs: 0 } : {}),
          ...(args ? { args } : {}),
          ...(answer ? { answer } : {}),
        };
        this.pushEntry(bucket, { entryKind: "command", step });
      }
      this.emitNow(filmId);
      return;
    }

    if (event.type === "blocked") {
      bucket.openThoughtId.delete(runId);
      const step: LiveCommandStep = {
        id: `${runId}:blocked:${++this.seq}`,
        runId,
        wishId: run.wishId,
        ...(run.job ? { job: run.job } : {}),
        command: event.title,
        label: `Blocked: ${event.title}`,
        plainNote: "Stopped a command outside this film's allowed tools.",
        status: "blocked",
        startedAt: now,
        endedAt: now,
        durationMs: 0,
      };
      this.pushEntry(bucket, { entryKind: "command", step });
      this.emitNow(filmId);
      return;
    }

    // "note" or "session" still refreshes lastActivityAt as a sign of life.
    this.emitThrottled(filmId);
  }

  /** Marks a run finished and closes any command left running if the run aborted. */
  endRun(filmId: string, runId: string, ok = true, now = new Date().toISOString()): void {
    const bucket = this.films.get(filmId);
    if (!bucket) return;
    const run = bucket.runs.find((r) => r.runId === runId);
    if (run) {
      run.active = false;
      run.lastActivityAt = now;
    }
    bucket.openThoughtId.delete(runId);
    for (const item of bucket.entries) {
      if (item.entryKind === "command" && item.step.runId === runId && item.step.status === "running") {
        item.step.status = ok ? "done" : "failed";
        item.step.endedAt = now;
        item.step.durationMs = Math.max(0, Date.parse(now) - Date.parse(item.step.startedAt));
      }
    }
    bucket.lastActivityAt = now;
    this.emitNow(filmId);
  }

  /** Clears recorded live activity for one film (used on chat clear or in tests). */
  clear(filmId: string): void {
    const bucket = this.films.get(filmId);
    if (bucket?.throttleTimer) clearTimeout(bucket.throttleTimer);
    this.films.delete(filmId);
    this.emitNow(filmId);
  }

  private pushEntry(bucket: FilmBucket, entry: LiveFeedEntry): void {
    bucket.entries.push(entry);
    if (bucket.entries.length > MAX_ENTRIES_PER_FILM) {
      bucket.entries.splice(0, bucket.entries.length - MAX_ENTRIES_PER_FILM);
    }
  }

  private emitThrottled(filmId: string): void {
    const bucket = this.films.get(filmId);
    if (!bucket || bucket.throttleTimer) return;
    bucket.throttleTimer = setTimeout(() => {
      bucket.throttleTimer = undefined;
      this.emitNow(filmId);
    }, THOUGHT_BROADCAST_THROTTLE_MS);
    bucket.throttleTimer.unref?.();
  }

  private emitNow(filmId: string): void {
    const bucket = this.films.get(filmId);
    if (bucket?.throttleTimer) {
      clearTimeout(bucket.throttleTimer);
      bucket.throttleTimer = undefined;
    }
    if (this.listeners.size === 0) return;
    const snap = this.snapshot(filmId);
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch (error) {
        console.error("[LiveActivity] listener failed:", error);
      }
    }
  }
}

/** Shared singleton live activity store for the local Studio server. */
export const liveActivity = new LiveActivityStore();
