/**
 * File Description: The load balancer screenplay that the studio journeys and the studio smoke run produce a film from: two beats, and a third that one journey adds.
 * Inputs and outputs: nothing -> the screenplay text (two beats, or three) as a Claude-style tagged script.
 * Used by: backend/journeys/j3_studio_edit.journey.ts, backend/journeys/j9_template.journey.ts, scripts/smoke_studio.ts.
 */

const IDEA = [
  "## 0:00 - Idea",
  "[NARRATION] A load balancer shares incoming requests across several servers so that no single machine is overwhelmed by traffic.",
  "[VISUAL] A row of servers",
];
const CHECK = [
  "## 0:10 - Check",
  "[NARRATION] Every few seconds it asks each server whether it is healthy, and it stops sending work to any server that stays silent.",
  "[VISUAL] A heartbeat line",
];
const RECOVER = [
  "## 0:20 - Recover",
  "[NARRATION] When the silent server answers again, the balancer adds it back and traffic spreads out evenly once more across the pool.",
  "[VISUAL] The pool recovering",
];

/** The two-beat screenplay (idea, check). */
export const LOAD_BALANCER_SCREENPLAY = [...IDEA, ...CHECK].join("\n");

/** The same screenplay with a third beat (recover). */
export const LOAD_BALANCER_SCREENPLAY_THREE_BEATS = [...IDEA, ...CHECK, ...RECOVER].join("\n");
