/**
 * File Description: Live real-time Trace Event Bus for the Aideos Agent Bridge.
 * Aggregates live execution telemetry from external coding agents, the multi-channel dispatcher,
 * and in-process pipeline stages into a single unified timeline streamed to subscribers.
 * Inputs and outputs: trace events and subscriber callbacks -> broadcasted event stream.
 * Used by: backend/agentBridge/index.ts, backend/editPlanner/interpreter.ts, backend/pipeline/filmStore.ts.
 */

import type { Film } from "../../src/dl/schema";
import type { VersionsChangeEvent } from "../filmVersions/types";
import { revisionOfFilm } from "../filmRevision";

export type TraceStatus = "pending" | "running" | "done" | "corrected" | "failed";

export interface TraceStep {
  id: string;
  phase: string;
  title: string;
  description: string;
  timestamp: string;
  status: TraceStatus;
  details?: string[];
  source?: string;
  filmId?: string;
  durationMs?: number;
  createdAt: string;
  error?: string;
}

export type RecordStepInput = Partial<TraceStep> & Pick<TraceStep, "title">;

export interface GetStepsFilter {
  filmId?: string;
}

export type TraceStepListener = (step: TraceStep) => void;

export interface FilmUpdateEvent {
  filmId: string;
  film: Film;
  /** Revision of the film.json this event describes, so a studio can tell its own echo from another writer. */
  rev: string;
  order: number;
  timestamp: string;
}

export type FilmUpdateListener = (event: FilmUpdateEvent) => void;

export interface FilmListChangeEvent {
  action: "created" | "deleted" | "restored" | "deletion_requested" | "deletion_dismissed";
  filmId: string;
  filmIds: string[];
  timestamp: string;
}

export type FilmListChangeListener = (event: FilmListChangeEvent) => void;

export type VersionsChangeListener = (event: VersionsChangeEvent) => void;

interface StoryboardChangeEvent {
  filmId: string;
  format: "long" | "reel";
  timestamp: string;
}

export type StoryboardChangeListener = (event: StoryboardChangeEvent) => void;

/** Formats a Date object into a readable time string (e.g. 10:48:02 AM). */
export function formatStepTimestamp(date: Date = new Date()): string {
  return date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

/** Generates a unique, sortable trace step identifier. */
export function generateStepId(): string {
  return `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * In-process real-time event bus capturing and broadcasting unified execution telemetry.
 */
export class TraceBus {
  private steps: TraceStep[] = [];
  private maxSteps: number;
  private listeners: Set<TraceStepListener> = new Set();
  private filmListeners: Set<FilmUpdateListener> = new Set();
  private filmListListeners: Set<FilmListChangeListener> = new Set();
  private versionsListeners: Set<VersionsChangeListener> = new Set();
  private storyboardListeners: Set<StoryboardChangeListener> = new Set();
  private filmOrders = new Map<string, number>();

  /** Initializes the trace bus with an optional max history buffer size. */
  constructor(maxSteps: number = 200) {
    this.maxSteps = maxSteps;
  }

  /** Subscribes a listener to receive new or updated trace steps in real time. */
  subscribe(listener: TraceStepListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Broadcasts a trace step to all registered active subscribers. */
  private broadcast(step: TraceStep): void {
    for (const listener of this.listeners) {
      try {
        listener(step);
      } catch (err) {
        console.error("[TraceBus] Error notifying subscriber listener:", err);
      }
    }
  }

  /** Records and broadcasts a new trace step or updates an existing one by ID. */
  recordStep(input: RecordStepInput): TraceStep {
    const now = new Date();
    const id = input.id || generateStepId();
    const step: TraceStep = {
      id,
      phase: input.phase || "authoring",
      title: input.title,
      description: input.description || "",
      timestamp: input.timestamp || formatStepTimestamp(now),
      status: input.status || "done",
      details: Array.isArray(input.details) ? [...input.details] : [],
      source: input.source || "pipeline",
      filmId: input.filmId,
      durationMs: input.durationMs,
      createdAt: input.createdAt || now.toISOString(),
      error: input.error,
    };

    const existingIndex = this.steps.findIndex((s) => s.id === id);
    if (existingIndex >= 0) {
      this.steps[existingIndex] = step;
    } else {
      this.steps.push(step);
      if (this.steps.length > this.maxSteps) {
        this.steps = this.steps.slice(-this.maxSteps);
      }
    }

    this.broadcast(step);
    return step;
  }

  /** Returns the recorded trace steps, oldest first; with a film id, only that film's steps and those of no film. */
  getRecentSteps(filter?: GetStepsFilter): TraceStep[] {
    let filtered = [...this.steps];

    if (filter?.filmId) {
      filtered = filtered.filter((s) => !s.filmId || s.filmId === filter.filmId);
    }

    return filtered;
  }

  /** Subscribes a listener to receive film modification events in real time. */
  onFilmUpdate(listener: FilmUpdateListener): () => void {
    this.filmListeners.add(listener);
    return () => {
      this.filmListeners.delete(listener);
    };
  }

  /** Notifies all registered subscribers of a film change and records an authoring trace step. */
  notifyFilmUpdated(filmId: string, film: Film, rev: string = revisionOfFilm(film)): number {
    const timestamp = new Date().toISOString();
    const order = (this.filmOrders.get(filmId) ?? 0) + 1;
    this.filmOrders.set(filmId, order);
    const event: FilmUpdateEvent = { filmId, film, rev, order, timestamp };
    for (const listener of this.filmListeners) {
      try {
        listener(event);
      } catch (err) {
        console.error("[TraceBus] Error notifying film update listener:", err);
      }
    }

    this.recordStep({
      phase: "authoring",
      source: "agent",
      filmId,
      title: "Studio Film Updated",
      description: `Live update for "${film.title || filmId}" (${film.shots?.length || 0} shots, ${film.canvas?.nodes?.length || 0} nodes)`,
      status: "done",
    });
    return order;
  }

  /** Subscribes a listener to receive film list changes (delete, restore, deletion request) in real time. */
  onFilmListChange(listener: FilmListChangeListener): () => void {
    this.filmListListeners.add(listener);
    return () => {
      this.filmListListeners.delete(listener);
    };
  }

  /** Broadcasts that the available film list or pending deletion requests changed. */
  notifyFilmListChanged(action: FilmListChangeEvent["action"], filmId: string, filmIds: string[]): void {
    const event: FilmListChangeEvent = {
      action,
      filmId,
      filmIds: [...filmIds],
      timestamp: new Date().toISOString(),
    };
    for (const listener of this.filmListListeners) {
      try {
        listener(event);
      } catch (err) {
        console.error("[TraceBus] Error notifying film list listener:", err);
      }
    }
  }

  /** Subscribes a listener to receive saved-versions changes for a film in real time. */
  onVersionsChange(listener: VersionsChangeListener): () => void {
    this.versionsListeners.add(listener);
    return () => {
      this.versionsListeners.delete(listener);
    };
  }

  /** Broadcasts that a film's saved versions list changed (saved, restored, renamed, deleted, recovered). */
  notifyVersionsChanged(filmId: string, action: VersionsChangeEvent["action"], versionId?: string): void {
    const event: VersionsChangeEvent = {
      filmId,
      action,
      ...(versionId ? { versionId } : {}),
      timestamp: new Date().toISOString(),
    };
    for (const listener of this.versionsListeners) {
      try {
        listener(event);
      } catch (err) {
        console.error("[TraceBus] Error notifying versions listener:", err);
      }
    }
  }

  /** Subscribes a listener to receive storyboard changes for a film in real time. */
  onStoryboardChange(listener: StoryboardChangeListener): () => void {
    this.storyboardListeners.add(listener);
    return () => {
      this.storyboardListeners.delete(listener);
    };
  }

  /** Broadcasts that a film's storyboard changed (frame drawn, finished, commented, approved, failed, skipped). */
  notifyStoryboardChanged(filmId: string, format: "long" | "reel"): void {
    const event: StoryboardChangeEvent = {
      filmId,
      format,
      timestamp: new Date().toISOString(),
    };
    for (const listener of this.storyboardListeners) {
      try {
        listener(event);
      } catch (err) {
        console.error("[TraceBus] Error notifying storyboard listener:", err);
      }
    }
  }

  /** Returns the latest order assigned to an update for a film. */
  getFilmUpdateOrder(filmId: string): number {
    return this.filmOrders.get(filmId) ?? 0;
  }

  /** Clears all recorded trace steps and resets the event bus history. */
  clear(): void {
    this.steps = [];
  }
}

/** Global singleton trace bus instance shared across the Aideos backend process. */
export const traceBus = new TraceBus();
