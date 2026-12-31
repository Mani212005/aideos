/**
 * File Description: The Export control inside Test Swim. Export arms the export, Start renders (nothing renders before the user presses Start), the real frame counts from the renderer show while it runs, Cancel stops it and deletes the partial video at any time, and Download appears when the file is done. Nothing downloads by itself. A blocked export shows its reason next to a disabled Export button.
 * Inputs and outputs: the export job hook, the film on screen, the format, the delivered frames and the reason Export is blocked (or null) -> the Export controls and progress.
 * Used by: editor/src/components/testSwim/TestSwimOverlay.tsx.
 */

import { DEFAULT_FPS } from "../../../src/dl/defaults";

import { Ban, Check, Download, Play } from "lucide-react";
import type { Film } from "../../../src/dl/schema";
import type { ExportJobSnapshot } from "../../../backend/exportJobTypes";
import type { ExportJobApi } from "../state/useExportJob";
import { Button, Note, ProgressBar, cn } from "./ui";
import { formatTimecode } from "../utils/time";

export interface CheckExportProps {
  exportJob: ExportJobApi;
  film: Film;
  format: "long" | "reel";
  durationInFrames: number;
  /** Why Export is refused, or null when it may run. */
  blockedReason: string | null;
  /** Sends a message to the chat, for a refusal the agent can mend. */
  onAsk?: (text: string) => void;
}

/** The steps of a render, each lit from what the renderer has really reported. */
const STEPS = ["Prepare", "Render", "Encode", "Finish"] as const;

/** Which step is running and which are done, from the job's status and real frame counts. */
export function stepStates(job: ExportJobSnapshot): Array<"done" | "active" | "waiting"> {
  const current =
    job.status === "preparing"
      ? 0
      : job.status === "finishing" || job.status === "done"
        ? 3
        : job.totalFrames > 0 && job.renderedFrames >= job.totalFrames
          ? 2
          : 1;
  return STEPS.map((_, i) => (job.status === "done" || i < current ? "done" : i === current ? "active" : "waiting"));
}

/** Hands the finished file to the browser. Called only from the click of the Download button. */
function downloadFile(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** An error in one short line. A long message (for example a render log) keeps its full text under a Log fold, so the lens says what happened first. */
function ErrorNote({ message, summary }: { message: string; summary: string }) {
  const long = message.length > 160 || message.includes("\n");
  return (
    <Note tone="danger">
      {long ? (
        <details>
          <summary className="cursor-pointer font-semibold">{summary}</summary>
          <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs">{message}</pre>
        </details>
      ) : (
        message
      )}
    </Note>
  );
}

/** The Export controls inside Test Swim: lone centred Export pill when idle, or a full-row card for Start, progress, Download, and failures. */
export function CheckExport({ exportJob, film, format, durationInFrames, blockedReason, onAsk }: CheckExportProps) {
  const { job, armed, error, starting } = exportJob;
  const fps = job?.fps ?? (film.fps || DEFAULT_FPS);
  const frames = job?.durationInFrames ?? durationInFrames;
  const facts = `${format === "long" ? "1920 x 1080" : "1080 x 1920"} | ${fps} fps | ${frames.toLocaleString()} frames | ${formatTimecode(Math.round(frames / fps))}`;

  // The problem found while starting or following the export, when it is not a render failure.
  const problem = error ? <ErrorNote message={error} summary="Export did not start." /> : null;
  const cardClass = "mt-2 flex w-full max-w-md flex-col gap-3 rounded-xl border border-line bg-paper-2 p-4 text-left";

  if (job && exportJob.active) {
    const states = stepStates(job);
    const stepName = STEPS[states.indexOf("active")] ?? "Render";
    return (
      <div className={cardClass} data-testid="check-export">
        {problem}
        <ProgressBar value={job.status === "preparing" ? undefined : Math.round(job.progress * 100)} label={stepName} />
        <ol className="flex flex-wrap justify-between gap-x-3 gap-y-1 font-mono text-xs text-ink-soft">
          {STEPS.map((name, i) => (
            <li key={name} className={cn(states[i] === "active" && "font-semibold text-ink", states[i] === "done" && "text-success")}>
              {i + 1} {name}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <p className="font-mono text-xs tabular-nums text-ink-soft">
            {job.renderedFrames.toLocaleString()} / {job.totalFrames.toLocaleString()} frames
            {" | "}
            {formatTimecode(Math.max(0, Math.round((Date.now() - job.startedAt) / 1000)))}
          </p>
          <Button tone="danger" size="sm" onClick={() => void exportJob.cancel()}>
            <Ban className="h-4 w-4" aria-hidden />
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  if (job?.status === "done" && job.downloadUrl) {
    const { downloadUrl, filename, delivery } = job;
    return (
      <div className={cardClass} data-testid="check-export">
        {problem}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex min-w-0 items-center gap-1.5 break-all font-mono text-xs font-medium text-ink">
            <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden />
            <span>{filename}</span>
          </p>
          {delivery ? (
            <span className="shrink-0 font-mono text-xs tabular-nums text-ink-soft">
              {formatTimecode(Math.round(delivery.durationSec))}
            </span>
          ) : null}
        </div>
        {job.notice ? <Note tone="warn">{job.notice}</Note> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button tone="primary" size="md" className="flex-1 justify-center" onClick={() => downloadFile(downloadUrl, filename)}>
            <Download className="h-4 w-4" aria-hidden />
            Download
          </Button>
          <Button size="md" className="flex-1 justify-center" onClick={exportJob.reset}>Export again</Button>
        </div>
        {delivery ? (
          <details className="min-w-0 border-t border-line pt-2.5 break-words text-xs text-ink-soft">
            <summary className="cursor-pointer font-semibold text-ink">Delivery receipt</summary>
            <dl className="mt-2 grid gap-1">
              <dt>Title</dt><dd>{delivery.title}</dd>
              <dt>Saved to</dt><dd className="break-all font-mono">{delivery.path}</dd>
              <dt>Runtime</dt><dd>{delivery.durationSec.toFixed(3)} s</dd>
              <dt>SHA-256</dt><dd className="break-all font-mono">{delivery.sha256}</dd>
              <dt>Evidence</dt><dd className="break-all font-mono">{delivery.evidencePath}</dd>
            </dl>
          </details>
        ) : null}
      </div>
    );
  }

  if (job?.status === "failed" || job?.status === "cancelled") {
    return (
      <div className={cardClass} data-testid="check-export">
        {problem}
        {job.status === "failed" && job.ask !== undefined ? (
          <>
            <Note tone="danger" role="alert">{job.error}</Note>
            {onAsk ? <Button size="md" tone="primary" className="w-full justify-center" onClick={() => onAsk(job.ask!)}>Ask in the chat</Button> : null}
          </>
        ) : job.status === "failed" ? (
          <ErrorNote message={job.error ?? "Export failed."} summary="Export failed. Open the log." />
        ) : (
          <Note tone="warn">Export stopped. The partial file is deleted.</Note>
        )}
        <Button size="md" className="w-full justify-center" onClick={exportJob.reset}>Export again</Button>
      </div>
    );
  }

  if (armed && !blockedReason) {
    return (
      <div className={cardClass} data-testid="check-export">
        {problem}
        <p className="text-center font-mono text-xs text-ink-soft">{facts}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button tone="primary" size="md" className="flex-1 justify-center" onClick={() => void exportJob.start(film, format)} disabled={starting}>
            <Play className="h-4 w-4" aria-hidden />
            {starting ? "Starting" : "Start"}
          </Button>
          <Button size="md" className="flex-1 justify-center" onClick={exportJob.disarm}>Close</Button>
        </div>
      </div>
    );
  }

  // With only one action (no error and not blocked), show the centred primary pill directly with no empty box around it.
  if (!problem && !blockedReason) {
    return (
      <div className="mt-2 flex justify-center" data-testid="check-export">
        <Button tone="primary" size="md" className="rounded-full px-6" onClick={exportJob.arm}>
          <Download className="h-4 w-4" aria-hidden />
          Export
        </Button>
      </div>
    );
  }

  return (
    <div className={cardClass} data-testid="check-export">
      {problem}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {blockedReason ? <span className="font-sans text-xs font-semibold text-danger">{blockedReason}</span> : null}
        <Button tone="primary" size="md" onClick={exportJob.arm} disabled={blockedReason !== null}>
          <Download className="h-4 w-4" aria-hidden />
          Export
        </Button>
      </div>
    </div>
  );
}
