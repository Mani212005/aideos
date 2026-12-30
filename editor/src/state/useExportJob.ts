/**
 * File Description: Client state for the studio export: whether Export is armed (the Export panel shows Start), the live job the dev
 * server reports, and the Start, Cancel, disarm and reset actions. Nothing starts until start() is called
 * from the Start button, and a finished job is never downloaded here: the Download button in the Export panel does that.
 * Inputs and outputs: the film and format to export -> job snapshot, armed flag and actions.
 * Used by: editor/src/App.tsx, editor/src/components/CheckExport.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Film } from "../../../src/dl/schema";
import type { ExportJobSnapshot } from "../../../backend/exportJobTypes";

/** True while a job still occupies the renderer. */
export function isExportActive(job: ExportJobSnapshot | null): boolean {
  return job !== null && ["preparing", "rendering", "finishing"].includes(job.status);
}

/** Shown when the dev server no longer knows the job, for example after it restarted. */
const LOST_JOB = "Lost track of the export: the studio server restarted, so the render stopped. Start it again.";

/** Polling cadence for a running export, in milliseconds. */
const POLL_MS = 700;

/** What the Check lens gets from the export hook. */
export type ExportJobApi = ReturnType<typeof useExportJob>;

/** Owns the armed flag and the export job for the open film (`filmId`). */
export function useExportJob(filmId: string | null, onFinished: (job: ExportJobSnapshot) => void) {
  const [armed, setArmed] = useState(false);
  const [job, setJob] = useState<ExportJobSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;
  const filmIdRef = useRef(filmId);
  filmIdRef.current = filmId;
  const reported = useRef<string | null>(null);

  const ownJob = job && filmId && job.filmId === filmId ? job : null;
  const active = isExportActive(ownJob);
  const jobId = ownJob?.id;

  /** Picks up an export already running for this film when the page loads or switches films. */
  useEffect(() => {
    setJob((prev) => (prev && filmId && prev.filmId === filmId ? prev : null));
    setError(null);
    setArmed(false);
    if (!filmId) return;
    let alive = true;
    fetch(`/api/export/current?filmId=${encodeURIComponent(filmId)}`)
      .then((r) => {
        if (!r.ok) throw new Error(`Export status check failed (${r.status})`);
        return r.json();
      })
      .then((data) => {
        const current = data?.job as ExportJobSnapshot | null | undefined;
        if (alive && current && current.filmId === filmId) setJob(current);
      })
      .catch((err) => {
        if (alive) console.warn("[Studio] Could not restore the current export", err);
      });
    return () => {
      alive = false;
    };
  }, [filmId]);

  /** Follows the running job with the renderer's own numbers until it settles. */
  useEffect(() => {
    if (!jobId || !active || !filmId) return;
    const id = jobId;
    const watchedFilm = filmId;
    let alive = true;
    const timer = setInterval(() => {
      fetch(`/api/export/${id}`)
        .then(async (r) => {
          if (!alive || filmIdRef.current !== watchedFilm) return;
          if (r.status === 404) {
            setJob(null);
            setError(LOST_JOB);
            return;
          }
          if (!r.ok) throw new Error(`Export status check failed (${r.status})`);
          const data = await r.json();
          const next = data?.job as ExportJobSnapshot | undefined;
          if (alive && next && next.filmId === watchedFilm) setJob(next);
        })
        .catch((err) => {
          if (alive && filmIdRef.current === watchedFilm) {
            setError(err instanceof Error ? err.message : String(err));
          }
        });
    }, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [jobId, active, filmId]);

  /** Tells the app once when this film's job reaches a final state, even while another lens is open. */
  useEffect(() => {
    if (ownJob && !active && reported.current !== ownJob.id) {
      reported.current = ownJob.id;
      finishedRef.current(ownJob);
    }
  }, [ownJob, active]);

  /** Arms Export: the Check lens shows Start. An export already running is shown again rather than a second one offered. */
  const arm = useCallback(() => setArmed(true), []);

  /** Starts the render. Called only by the Start button. */
  const start = useCallback(async (film: Film, format: "long" | "reel") => {
    setStarting(true);
    setError(null);
    try {
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ film, format }),
      });
      const data = await res.json();
      const returned = data?.job as ExportJobSnapshot | null | undefined;
      if (returned && returned.filmId === film.id && filmIdRef.current === film.id) {
        setJob(returned);
      }
      if (!res.ok && (!returned || returned.filmId !== film.id)) {
        throw new Error(data.error || "Export failed");
      }
    } catch (err) {
      if (filmIdRef.current === film.id) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setStarting(false);
    }
  }, []);

  /** Stops the render for good; the server deletes the partial video. */
  const cancel = useCallback(async () => {
    if (!ownJob) return;
    const targetFilm = ownJob.filmId;
    try {
      const res = await fetch(`/api/export/${ownJob.id}/cancel`, { method: "POST" });
      if (filmIdRef.current !== targetFilm) return;
      if (res.status === 404) {
        setJob(null);
        setError(LOST_JOB);
        return;
      }
      const data = await res.json();
      const next = data?.job as ExportJobSnapshot | undefined;
      if (next && next.filmId === targetFilm) setJob(next);
    } catch (err) {
      if (filmIdRef.current === targetFilm) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [ownJob]);

  /** Disarms Export: a render continues, a finished video stays for Download, and a failed or cancelled job is cleared. */
  const disarm = useCallback(() => {
    setArmed(false);
    setError(null);
    if (ownJob?.status === "failed" || ownJob?.status === "cancelled") setJob(null);
  }, [ownJob]);

  /** Back to the Export button after a finished, failed or cancelled export. */
  const reset = useCallback(() => {
    setJob(null);
    setError(null);
  }, []);

  return { armed, job: ownJob, error, starting, active, arm, start, cancel, disarm, reset };
}
