/**
 * File Description: The Check lens view of one film acceptance record. It turns an acceptance record and the hash of the film on screen into one short state (Draft, Fail, Pass, Old, OK), the measured safety gates with a result each, and an advisory judge status ("not-judged" when no independent judge has run). The module is pure (no filesystem, no clock) and free of Node imports, so the editor bundle and the dev server share it.
 * Inputs and outputs: an AcceptanceRecord (or null) and the current film hash -> a CheckView.
 * Used by: backend/filmAcceptance/store.ts, editor/src/screens/CheckStage.tsx.
 */

import { currentDraws, effectiveState, type AcceptanceRecord } from "./machine";

/** The one word that names where a film stands. It maps unreviewed and rendered to draft, measured-failed and revise to fail, measured-passed and judged to pass, stale to old, accepted to ok. */
export type CheckState = "draft" | "fail" | "pass" | "old" | "ok";

/** What one gate reads: none means no valid result for the film on screen. */
export type CheckResult = "pass" | "fail" | "none";

/** One measured safety gate and its result. */
export interface CheckGate {
  key: string;
  label: string;
  result: CheckResult;
}

/** Advisory judge status for the film on screen. A judge advises and never blocks. */
export interface CheckJudgeStatus {
  status: "not-judged" | "judged";
}

/** All the Check lens needs to draw the verdict. */
export interface CheckView {
  state: CheckState;
  gates: CheckGate[];
  judge: CheckJudgeStatus;
  /** Whether the voice was compared with the script; absent when the film has no voice. */
  voice?: { checked: boolean; detail: string; listenTo?: string };
}

/** The measured gates of `aideos review`, in the order the lens lists them. Keys are the criterion keys in acceptance.json. */
export const HARD_GATES: ReadonlyArray<{ key: string; label: string }> = [
  { key: "persistent-stage", label: "Stage" },
  { key: "camera", label: "Camera" },
  { key: "captions", label: "Captions" },
  { key: "readability", label: "Read" },
  { key: "overlap", label: "Overlap" },
  { key: "audio-sync", label: "Sync" },
];

// Gate rows with one result for every gate.
function gatesWith(result: (key: string) => CheckResult, extra: readonly string[] = []): CheckGate[] {
  const known = new Set(HARD_GATES.map((g) => g.key));
  return [
    ...HARD_GATES.map((g) => ({ key: g.key, label: g.label, result: result(g.key) })),
    // A failed gate this lens does not list (the reel length gate) still shows, by its key.
    ...extra.filter((key) => !known.has(key)).map((key) => ({ key, label: key, result: "fail" as const })),
  ];
}

// Builds the Check view of a record against the hash of the film on screen: a stale or missing record answers "Old" or "Draft" and shows no gate result, because an earlier verdict does not apply to another film.
export function checkView(record: AcceptanceRecord | null, currentFilmHash: string | null): CheckView {
  const unjudged: CheckJudgeStatus = { status: "not-judged" };
  if (!record) return { state: "draft", gates: gatesWith(() => "none"), judge: unjudged };
  const state = effectiveState(record, currentFilmHash);
  const judge: CheckJudgeStatus = currentDraws(record).length > 0 ? { status: "judged" } : unjudged;
  const failed = record.measured?.gateFailures ?? [];
  switch (state) {
    case "stale":
      return { state: "old", gates: gatesWith(() => "none"), judge: unjudged };
    case "unreviewed":
    case "rendered":
      return { state: "draft", gates: gatesWith(() => "none"), judge: unjudged };
    case "measured-failed":
      return { state: "fail", gates: gatesWith((key) => (failed.includes(key) ? "fail" : "pass"), failed), judge: unjudged };
    case "measured-passed":
      return { state: "pass", gates: gatesWith(() => "pass"), judge };
    case "revise":
      return { state: "fail", gates: gatesWith(() => "pass"), judge };
    case "judged":
      return { state: "pass", gates: gatesWith(() => "pass"), judge };
    case "accepted":
      return { state: "ok", gates: gatesWith(() => "pass"), judge };
  }
}
