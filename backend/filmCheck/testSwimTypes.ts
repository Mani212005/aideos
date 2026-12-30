/**
 * File Description: Shared browser-safe data types for Studio Test Swim: phases, live check progress, honest measured readouts, plain-English problems, sanitized agent notes, and snapshots streamed over SSE.
 * Inputs and outputs: none -> TypeScript interfaces shared by backend/filmCheck/ and editor/src/.
 * Used by: backend/filmCheck/{lines,studioCheck,testSwimSanitize,testSwimRunner}.ts, backend/server/routes/testSwim.ts, editor/src/state/useTestSwim.ts.
 */

import type { Job } from "../agentRun/connectionTypes";

/** The two formats Test Swim can check. */
export type TestSwimFormat = "long" | "reel";

/** One step of a Test Swim run, in the order it executes. */
export type CheckStepKey =
  | "render"
  | "layout"
  | "captions"
  | "overlaps"
  | "camera"
  | "voice"
  | "gate"
  | "stills"
  | "agent";

/** What the Studio UI draws for the active Test Swim. */
export type TestSwimPhase =
  | "idle"
  | "waiting"
  | "running"
  | "agent"
  | "passed"
  | "problems"
  | "stopped"
  | "slept"
  | "failed"
  | "stale";

/** One live progress milestone reported from the worker process. */
export interface WorkerProgress {
  percent: number;
  step: Exclude<CheckStepKey, "agent">;
  /** Real timestamp in seconds currently being inspected, or null when the step has no single moment. */
  momentSec: number | null;
  /** Real completed count (frames drawn or OCR samples read), when known. */
  done?: number;
  /** Real total count, when known. */
  total?: number;
  /** Short factual readout from the worker, never invented. */
  detail?: string;
}

/** One entry in the compact progress rail of "See the checks". */
export interface TestSwimStepItem {
  key: CheckStepKey;
  label: string;
  state: "done" | "active" | "pending" | "failed" | "skipped";
  /** Real measured summary once done (for example "38 captions, all readable"), or live count while active. */
  detail?: string;
}

/** One plain-English problem shown one at a time with its real moment and picture. */
export interface TestSwimProblem {
  id: string;
  criterion: string;
  /** True when this stops export or fails a hard gate; false for advisory notes. */
  blocks: boolean;
  /** Real timestamp in seconds in the film, or null if it applies to the whole film. */
  momentSec: number | null;
  title: string;
  detail: string;
  /** Which team role should fix it when the user clicks "Let ... fix it". */
  fixJob: Job;
  fixLabel: string;
  /** Served URL under /api/test-swim/:id/still when a real evidence still was extracted. */
  stillUrl?: string;
}

/** One sanitized plain-text note from the reviewing agent looking at the 24 stills. */
export interface TestSwimAgentNote {
  id: string;
  momentSec: number | null;
  text: string;
  kind: "flag" | "ok" | "note";
}

/** Honest estimate of remaining time for the current run or before starting. */
export interface TestSwimEstimate {
  /** Estimated seconds remaining (or total seconds before start), or null if unknown. */
  seconds: number | null;
  /** True when derived from baseline before a calibrated run on this Mac. */
  approximate: boolean;
}

/** Full state of Test Swim for one film and format; returned by GET and streamed on every SSE update. */
export interface TestSwimSnapshot {
  filmId: string;
  format: TestSwimFormat;
  phase: TestSwimPhase;
  /** Combined mark of film.json plus drawings (filmMark) that this snapshot belongs to, when checked. */
  filmMark: string | null;
  /** Real film duration in seconds. */
  durationSec: number;
  /** Overall 0-100 progress from real worker milestones. */
  percent: number;
  /** Currently running step key, or null when not active. */
  activeStep: CheckStepKey | null;
  /** Real timestamp in seconds being inspected right now, or null if the step has no single moment. */
  momentSec: number | null;
  /** Live factual readout of the active step (for example "18 of 38 captions read"). */
  activeDetail: string | null;
  /** Plain explanation when waiting behind an export or another film's swim. */
  waitReason: string | null;
  /** Plain explanation when phase is "failed" (for example low disk space with exact GB needed). */
  error: string | null;
  estimate: TestSwimEstimate;
  steps: TestSwimStepItem[];
  problems: TestSwimProblem[];
  /** Served URL of the 24-tile stills contact sheet once generated. */
  stillsSheetUrl: string | null;
  /** Real agent info when a signed-in agent inspects the stills, or null when none is signed in. */
  agent: {
    status: "pending" | "running" | "done" | "no-agent" | "failed";
    name: string | null;
    model: string | null;
    note: string | null;
    messages: TestSwimAgentNote[];
  };
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}
