/**
 * File Description: Studio client hook for Test Swim: loads current snapshot (surviving page reloads), streams live SSE progress and sanitized agent notes, starts and stops runs, clears stale state immediately on film/format switch while ignoring out-of-order responses, and refreshes stale state whenever the film saves.
 * Inputs and outputs: filmId, format, readOnly and a change stamp (saves, drawing changes, finished team work) -> snapshot, open/minimized state, and start/stop actions.
 * Used by: editor/src/App.tsx, editor/src/components/testSwim/TestSwimOverlay.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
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
  changeStamp: string | number | null,
): TestSwimApi {
  const [snapshot, setSnapshot] = useState<TestSwimSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [busyError, setBusyError] = useState<string | null>(null);

  const targetRef = useRef({ filmId, format });
  const prevFilmRef = useRef(filmId);
  const prevFormatRef = useRef(format);
  const seqRef = useRef(0);

  const matchesCurrent = useCallback((data: TestSwimSnapshot | undefined, expectedFilm: string, expectedFormat: TestSwimFormat): data is TestSwimSnapshot => {
    if (!data) return false;
    return (
      targetRef.current.filmId === expectedFilm &&
      targetRef.current.format === expectedFormat &&
      data.filmId === expectedFilm &&
      data.format === expectedFormat
    );
  }, []);

  // Immediately clear snapshot (and close overlay on film switch) whenever film or format changes.
  useEffect(() => {
    const filmChanged = prevFilmRef.current !== filmId;
    const formatChanged = prevFormatRef.current !== format;
    targetRef.current = { filmId, format };
    prevFilmRef.current = filmId;
    prevFormatRef.current = format;
    if (filmChanged || formatChanged) {
      seqRef.current += 1;
      setSnapshot(null);
      setBusyError(null);
      if (filmChanged) {
        setOpen(false);
        setMinimized(false);
      }
    }
  }, [filmId, format]);

  const refresh = useCallback(async () => {
    if (!filmId) return;
    const reqFilm = filmId;
    const reqFormat = format;
    const reqSeq = ++seqRef.current;
    try {
      const res = await fetch(`/api/test-swim/${encodeURIComponent(reqFilm)}?format=${reqFormat}`);
      if (!res.ok) return;
      const data = (await res.json()) as TestSwimSnapshot;
      if (reqSeq !== seqRef.current || !matchesCurrent(data, reqFilm, reqFormat)) return;
      setSnapshot(data);
    } catch {
      // Transient reload or offline state: keep last known snapshot.
    }
  }, [filmId, format, matchesCurrent]);

  // Load current state on film/format switch, save, drawing change, or finished team work.
  useEffect(() => {
    void refresh();
  }, [refresh, changeStamp]);

  // Stream live updates over SSE whenever the overlay is open or a run is active.
  const active = isTestSwimActive(snapshot?.phase);
  useEffect(() => {
    if (!filmId || (!open && !active)) return;
    const subFilm = filmId;
    const subFormat = format;
    const url = `/api/test-swim/${encodeURIComponent(subFilm)}/stream?format=${subFormat}`;
    const source = new EventSource(url);
    const onSnapshot = (event: MessageEvent<string>) => {
      try {
        const data = JSON.parse(event.data) as TestSwimSnapshot;
        if (matchesCurrent(data, subFilm, subFormat)) setSnapshot(data);
      } catch {
        // Ignore malformed frame.
      }
    };
    source.addEventListener("snapshot", onSnapshot as EventListener);
    return () => {
      source.removeEventListener("snapshot", onSnapshot as EventListener);
      source.close();
    };
  }, [filmId, format, open, active, matchesCurrent]);

  const start = useCallback(async () => {
    if (readOnly || !filmId) return;
    const reqFilm = filmId;
    const reqFormat = format;
    const reqSeq = ++seqRef.current;
    setBusyError(null);
    setMinimized(false);
    setOpen(true);
    try {
      const res = await fetch(`/api/test-swim/${encodeURIComponent(reqFilm)}`, jsonInit("POST", { format: reqFormat }));
      const data = (await res.json()) as { snapshot?: TestSwimSnapshot; error?: string };
      if (reqSeq !== seqRef.current || targetRef.current.filmId !== reqFilm || targetRef.current.format !== reqFormat) return;
      if (matchesCurrent(data.snapshot, reqFilm, reqFormat)) setSnapshot(data.snapshot);
      if (!res.ok) setBusyError(data.error ?? "Could not start test swim.");
    } catch (err) {
      if (reqSeq !== seqRef.current) return;
      setBusyError(err instanceof Error ? err.message : "Could not start test swim.");
    }
  }, [filmId, format, readOnly, matchesCurrent]);

  const stop = useCallback(async () => {
    if (readOnly || !filmId) return;
    const reqFilm = filmId;
    const reqFormat = format;
    const reqSeq = ++seqRef.current;
    setBusyError(null);
    try {
      const res = await fetch(`/api/test-swim/${encodeURIComponent(reqFilm)}/stop`, jsonInit("POST", { format: reqFormat }));
      const data = (await res.json()) as { snapshot?: TestSwimSnapshot };
      if (reqSeq !== seqRef.current || !matchesCurrent(data.snapshot, reqFilm, reqFormat)) return;
      setSnapshot(data.snapshot);
    } catch {
      // Ignore network hiccup on cancel; SSE/refresh will reconcile.
    }
  }, [filmId, format, readOnly, matchesCurrent]);

  return { snapshot, open, setOpen, minimized, setMinimized, busyError, active, start, stop, refresh };
}
