/**
 * File Description: Scores the supplemental, report-only retention check (criterion 17) from the reviewer's reply. The
 * reviewer watches the video blind and answers five yes/no points (open loop, build, payoff, worth it, closed), each
 * with its own timestamp. The tool, never the model, decides: a point holds only when the reviewer answered an explicit
 * yes AND cited a timestamp (a yes with no timestamp counts as false); the check passes when at least 4 of the 5 points
 * hold AND c_payoff holds AND d_worth_it holds. A reply without the check is "skipped", and a skipped check never counts
 * as a pass. The result lives beside criteria[] and is never read by the verdict policy, so the 12-criterion mean, the
 * 9.0 bar and the 6 hard gates do not move.
 * Inputs and outputs: the parsed "retentionCheck" value of a reviewer reply (any shape) -> a RetentionCheck record.
 * Used by: backend/geminiReview/geminiReview.ts (reviewVideo, formatReviewSummary), backend/geminiReview/index.ts.
 */

import { RETENTION_POINT_KEYS, containsTimestamp } from "./rubric";
import type { RetentionCheck, RetentionPointResult } from "./types";

/** How many of the five points must hold for the check to pass. */
export const RETENTION_MIN_POINTS = 4;
/** The two points that must hold whatever the count: the payoff, and that the payoff was worth the wait. */
export const RETENTION_REQUIRED_POINTS = ["c_payoff", "d_worth_it"] as const;

// A point that did not hold: no yes, or no timestamp.
function emptyPoint(): RetentionPointResult {
  return { answer: false, timestamp: null, holds: false };
}

// Reads a plain object, or null for anything else (an array, a string, null).
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

// Reads one point of the reply: only an explicit boolean true is a yes, and a yes holds only with a valid timestamp.
function readPoint(raw: unknown): RetentionPointResult {
  const record = asRecord(raw);
  if (!record) return emptyPoint();
  const answer = record.answer === true;
  const timestamp = typeof record.timestamp === "string" && containsTimestamp(record.timestamp) ? record.timestamp.trim() : null;
  return { answer, timestamp, holds: answer && timestamp !== null };
}

// The tool's pass rule over the five counted points: at least 4 hold AND c_payoff holds AND d_worth_it holds.
export function retentionPasses(points: RetentionCheck["points"]): boolean {
  const score = RETENTION_POINT_KEYS.filter((key) => points[key].holds).length;
  return score >= RETENTION_MIN_POINTS && RETENTION_REQUIRED_POINTS.every((key) => points[key].holds);
}

// Scores the reviewer's "retentionCheck" value. Anything that is not an object with at least one of the five points is skipped, never a pass.
export function scoreRetentionCheck(raw: unknown): RetentionCheck {
  const record = asRecord(raw);
  const emptyPoints = Object.fromEntries(RETENTION_POINT_KEYS.map((key) => [key, emptyPoint()])) as RetentionCheck["points"];
  if (!record || !RETENTION_POINT_KEYS.some((key) => key in record)) {
    return {
      status: "skipped",
      reportOnly: true,
      points: emptyPoints,
      score: 0,
      passed: false,
      note: "Skipped: the reviewer returned no retentionCheck. A skipped check never counts as a pass; it is report-only and changes no score or verdict.",
    };
  }
  const points = Object.fromEntries(RETENTION_POINT_KEYS.map((key) => [key, readPoint(record[key])])) as RetentionCheck["points"];
  const score = RETENTION_POINT_KEYS.filter((key) => points[key].holds).length;
  const passed = retentionPasses(points);
  const unproven = RETENTION_POINT_KEYS.filter((key) => points[key].answer && !points[key].holds);
  const failedKeys = RETENTION_POINT_KEYS.filter((key) => !points[key].holds);
  const note = [
    `${score} of ${RETENTION_POINT_KEYS.length} points hold (${RETENTION_MIN_POINTS} needed, and c_payoff and d_worth_it must both hold).`,
    passed ? "Passed." : `Not passed${failedKeys.length > 0 ? `: ${failedKeys.join(", ")} did not hold` : ""}.`,
    unproven.length > 0 ? `A yes with no timestamp counts as false: ${unproven.join(", ")}.` : "",
    "Report-only: this changes no score or verdict.",
  ].filter(Boolean).join(" ");
  return { status: "scored", reportOnly: true, points, score, passed, note };
}
