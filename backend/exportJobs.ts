/**
 * File Description: Studio export registry mapping the shared RenderJob lifecycle to the existing UI snapshots. The native renderer draws every export; a film it cannot draw fails the export with the reason.
 * Inputs and outputs: film snapshots and cancel calls -> export progress (from the native renderer's frame counts), notices and download locations.
 * Used by: backend/server/routes/export.ts, backend/filmCheck/ and backend/exportJobs.test.ts.
 */

import { DeliveryRefusedError, studioRefusal } from "./deliveryGate";
import path from "node:path";
import type { Film } from "../src/dl/schema";
import type { ExportJobSnapshot } from "./exportJobTypes";
import {
  createRenderJob,
  type Renderer,
  type RenderServices,
} from "./renderJob";
import { createNativeRenderer } from "./nativeRenderer";
import type { RenderProcessDeps } from "./renderProcess";
import type { MasterResult } from "./masterAudio";

export interface ExportJobInput {
  film: Film;
  filmId: string;
  format: "long" | "reel";
  filmTitle: string;
  fps: number;
  durationInFrames: number;
  filename: string;
  outPath: string;
  downloadUrl?: string;
  deliver?: boolean;
  prepare?: (film: Film) => Promise<Film>;
  onMaster?: (master: MasterResult, film: Film) => string | void;
  /** Runs ONLY after the export job finishes cleanly (never on failure or cancellation). */
  onDone?: () => void;
  cleanup?: () => void;
}

export interface ExportJobDeps extends RenderProcessDeps {
  renderer?: () => Renderer;
  services?: Partial<RenderServices>;
}

interface Job {
  snapshot: ExportJobSnapshot;
  machine: ReturnType<typeof createRenderJob>;
  settled: Promise<void>;
}

/** Pulls the latest "frames a/b" count out of the native renderer's output; a frame is reported once it is drawn and encoded. */
export function parseRenderProgress(text: string): {
  rendered?: number;
  total?: number;
} {
  const out: { rendered?: number; total?: number } = {};
  for (const m of text.matchAll(/^frames\s+(\d+)\/(\d+)$/gm)) {
    out.rendered = Number(m[1]);
    out.total = Number(m[2]);
  }
  return out;
}

/** Whole-job progress: the share of frames drawn and encoded, and it reaches 1 only when the job is done. */
export function progressFraction(rendered: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(0.99, Math.min(rendered, total) / total);
}

/** The exports that run now, and who has to make room when one starts. */
const exporting = new Set<string>();
const makeRoom = new Set<() => void>();
/** Who waits until no export runs any more. */
const waiting = new Set<() => void>();

/** Whether the owner is exporting a video now. */
export function exportRuns(): boolean {
  return exporting.size > 0;
}

/** Resolves once no export runs. */
export function whenExportsAreOver(): Promise<void> {
  return exporting.size === 0 ? Promise.resolve() : new Promise((resolve) => void waiting.add(resolve));
}

/** Calls `stop` when an export starts, until the returned function is called: the owner's export goes before everything else that draws. */
export function whenExportStarts(stop: () => void): () => void {
  makeRoom.add(stop);
  return () => void makeRoom.delete(stop);
}

/** Creates the studio registry; all preparation, cancellation and terminal-state ownership live in RenderJob. */
export function createExportJobs(deps: ExportJobDeps = {}) {
  const jobs = new Map<string, Job>();
  let counter = 0;

  /** Finds the export still in flight for the studio's existing busy response. */
  const active = (): Job | undefined =>
    [...jobs.values()].find(
      (job) => !["done", "failed", "cancelled"].includes(job.snapshot.status),
    );

  return {
    /** Starts a shared render job and immediately returns its UI snapshot. */
    start(input: ExportJobInput): { job: ExportJobSnapshot; busy: boolean } {
      const running = active();
      if (running) return { job: { ...running.snapshot }, busy: true };
      const snapshot: ExportJobSnapshot = {
        id: `exp-${Date.now().toString(36)}-${(counter++).toString(36)}`,
        filmId: input.filmId,
        format: input.format,
        filmTitle: input.filmTitle,
        fps: input.fps,
        durationInFrames: input.durationInFrames,
        status: "preparing",
        progress: 0,
        renderedFrames: 0,
        totalFrames: 0,
        filename: input.filename,
        startedAt: Date.now(),
      };
      let pending = "";
      /** Updates progress only from complete renderer output lines. */
      const read = (text: string): void => {
        const seen = parseRenderProgress(text);
        if (seen.total) snapshot.totalFrames = seen.total;
        if (seen.rendered !== undefined)
          snapshot.renderedFrames = Math.max(
            snapshot.renderedFrames,
            seen.rendered,
          );
        snapshot.progress = Math.max(
          snapshot.progress,
          progressFraction(snapshot.renderedFrames, snapshot.totalFrames),
        );
      };
      const machine = createRenderJob(
        {
          film: input.film,
          format: input.format,
          outPath: input.outPath,
          profile: "final",
          ...(input.deliver ? { delivery: { title: input.filmTitle } } : {}),
        },
        deps.renderer?.() ?? createNativeRenderer({}, deps),
        {
          prepareFilm: input.prepare,
          services: deps.services,
          onOutput: (text) => {
            pending += text;
            const lines = pending.split(/\r|\n/);
            pending = lines.pop() ?? "";
            read(lines.join("\n"));
          },
          onMaster: (master, film) => {
            const notice = input.onMaster?.(master, film);
            if (notice) snapshot.notice = notice;
          },
          onState: (state) => {
            if (state === "done") {
              read(pending);
              try {
                input.onDone?.();
              } catch {
                /* Post-export cleanup must never spoil a finished export. */
              }
              snapshot.progress = 1;
              snapshot.downloadUrl = input.downloadUrl;
            }
            snapshot.status =
              state === "queued"
                ? "preparing"
                : state === "mastering" || state === "probed"
                  ? "finishing"
                  : state;
            if (["done", "failed", "cancelled"].includes(state))
              snapshot.finishedAt = Date.now();
          },
        },
      );
      exporting.add(snapshot.id);
      for (const stop of [...makeRoom]) stop();
      const job: Job = { snapshot, machine, settled: Promise.resolve() };
      jobs.set(snapshot.id, job);
      job.settled = machine
        .run()
        .then(
          ({ output }) => {
            if (output.delivery) {
              snapshot.delivery = output.delivery;
              snapshot.filename = path.basename(output.path);
              snapshot.downloadUrl = `/api/export/${snapshot.id}/download`;
            }
          },
          (error) => {
            if (machine.state !== "failed") return;
            if (error instanceof DeliveryRefusedError) {
              const { message, ask } = studioRefusal(error.gaps);
              Object.assign(snapshot, { error: message, ...(ask ? { ask } : {}) });
            } else snapshot.error = error instanceof Error ? error.message : String(error);
          },
        )
        .finally(() => {
          exporting.delete(snapshot.id);
          if (exporting.size === 0) {
            for (const go of waiting) go();
            waiting.clear();
          }
          try {
            input.cleanup?.();
          } catch {
            /* Preserve the completed job outcome when registry cleanup fails. */
          }
        });
      return { job: { ...snapshot }, busy: false };
    },

    /** Returns the existing UI snapshot for an export. */
    get(id: string): ExportJobSnapshot | undefined {
      const job = jobs.get(id);
      return job ? { ...job.snapshot } : undefined;
    },

    /** Finds the in-flight export after a page reload. */
    current(): ExportJobSnapshot | undefined {
      const job = active();
      return job ? { ...job.snapshot } : undefined;
    },

    /** Cancels through the shared machine and waits for teardown. */
    async cancel(id: string): Promise<ExportJobSnapshot | undefined> {
      const job = jobs.get(id);
      if (!job) return undefined;
      await job.machine.cancel();
      await job.settled;
      return { ...job.snapshot };
    },

    /** Requests cancellation of every in-flight export during server shutdown. */
    killAll(): void {
      for (const job of jobs.values()) job.machine.forceCancel();
    },
  };
}
