/**
 * File Description: The shape of a studio export job as the dev server reports it and the editor shows it.
 * Kept free of Node imports so the browser bundle can share it with backend/exportJobs.ts.
 * Inputs and outputs: none (types only) -> ExportStatus and ExportJobSnapshot.
 * Used by: backend/exportJobs.ts, editor/src/state/useExportJob.ts, editor/src/components/CheckExport.tsx.
 */

import type { DeliveryReceipt } from "./pipeline/types";

/** Where a job is in its life. Only `done` exposes the completed video for download. */
export type ExportStatus = "preparing" | "rendering" | "finishing" | "done" | "failed" | "cancelled";

/** What the dialog and the header chip show for a job. */
export interface ExportJobSnapshot {
  id: string;
  filmId: string;
  format: "long" | "reel";
  /** The exported film's own facts, fixed when the job started. */
  filmTitle: string;
  fps: number;
  /** Delivered length of the exported format, end card included. */
  durationInFrames: number;
  status: ExportStatus;
  /** Whole-job progress from 0 to 1, from drawn frame counts. */
  progress: number;
  renderedFrames: number;
  /** Frames the renderer reported, or 0 until its first progress line. */
  totalFrames: number;
  filename: string;
  /** Present only once the job is done. */
  downloadUrl?: string;
  delivery?: DeliveryReceipt;
  error?: string;
  /** What to ask the agent for when the export was refused for something it can mend. */
  ask?: string;
  notice?: string;
  startedAt: number;
  finishedAt?: number;
}
