/**
 * File Description: Studio client hook for Test Swim: loads current snapshot (surviving page reloads), streams live SSE progress and sanitized agent notes, starts and stops runs, and refreshes stale state whenever the film saves.
 * Inputs and outputs: filmId, format, readOnly and lastSavedAt -> snapshot, open/minimized state, and start/stop actions.
 * Used by: editor/src/App.tsx, editor/src/components/testSwim/TestSwimOverlay.tsx.
 */

import { useCallback, useEffect, useState } from "react";
import type { TestSwimFormat, TestSwimSnapshot } from "../../../backend/filmCheck/testSwimTypes";
import { jsonInit } from "./ask";

export interface TestSwimApi {
  snapshot: TestSwimSnapshot | null;
  open: boolean;
  setOpen: (next: boolean) => void;
  minimized: boolean;
  setMinimized: (next: boolean) => void;
  busyError: string | null;
  active: boolean;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  refresh: () => Promise<void>;
}

/** True while a Test Swim is running, waiting for export, or waiting on the stills agent. */
function isTestSwimActive(phase: TestSwimSnapshot["phase"] | undefined): boolean {
  return phase === "running" || phase === "waiting" || phase === "agent";
}

/** Connects Studio to /api/test-swim/:id with live SSE streaming and reload recovery. */
export function useTestSwim(
  filmId: string,
  format: TestSwimFormat,
  readOnly: boolean,
  lastSavedAt: number | null,
): TestSwimApi {
  const [snapshot, setSnapshot] = useState<TestSwimSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [busyError, setBusyError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!filmId) return;
    try {
      const res = await fetch(`/api/test-swim/${encodeURIComponent(filmId)}?format=${format}`);
      if (!res.ok) return;
      const data = (await res.json()) as TestSwimSnapshot;
      setSnapshot(data);
    } catch {
      // Transient reload or offline state: keep last known snapshot.
    }
  }, [filmId, format]);

  // Load current state on film/format switch or save (catches reload mid-run and stale edits).
  useEffect(() => {
    setBusyError(null);
    void refresh();
  }, [refresh, lastSavedAt]);

  // Stream live updates over SSE whenever the overlay is open or a run is active.
  const active = isTestSwimActive(snapshot?.phase);
  useEffect(() => {
    if (!filmId || (!open && !active)) return;
    const url = `/api/test-swim/${encodeURIComponent(filmId)}/stream?format=${format}`;
    const source = new EventSource(url);
    const onSnapshot = (event: MessageEvent<string>) => {
      try {
        setSnapshot(JSON.parse(event.data) as TestSwimSnapshot);
      } catch {
        // Ignore malformed frame.
      }
    };
    source.addEventListener("snapshot", onSnapshot as EventListener);
    return () => {
      source.removeEventListener("snapshot", onSnapshot as EventListener);
      source.close();
    };
  }, [filmId, format, open, active]);

  const start = useCallback(async () => {
    if (readOnly || !filmId) return;
    setBusyError(null);
    setMinimized(false);
    setOpen(true);
    try {
      const res = await fetch(`/api/test-swim/${encodeURIComponent(filmId)}`, jsonInit("POST", { format }));
      const data = (await res.json()) as { snapshot?: TestSwimSnapshot; error?: string };
      if (data.snapshot) setSnapshot(data.snapshot);
      if (!res.ok) setBusyError(data.error ?? "Could not start test swim.");
    } catch (err) {
      setBusyError(err instanceof Error ? err.message : "Could not start test swim.");
    }
  }, [filmId, format, readOnly]);

  const stop = useCallback(async () => {
    if (readOnly || !filmId) return;
    setBusyError(null);
    try {
      const res = await fetch(`/api/test-swim/${encodeURIComponent(filmId)}/stop`, jsonInit("POST", { format }));
      const data = (await res.json()) as { snapshot?: TestSwimSnapshot };
      if (data.snapshot) setSnapshot(data.snapshot);
    } catch {
      // Ignore network hiccup on cancel; SSE/refresh will reconcile.
    }
  }, [filmId, format, readOnly]);

  return { snapshot, open, setOpen, minimized, setMinimized, busyError, active, start, stop, refresh };
}
