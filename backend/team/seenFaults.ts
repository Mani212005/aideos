/**
 * File Description: The faults somebody saw with their eyes in the film of one wish. Whoever checks the film later answers for each of them, so none is lost because nobody looked at that place again. A fault goes only when it is seen to be gone in a film that has changed since, or when the owner leaves it with an answer to a question that names it.
 * Inputs and outputs: the faults of a wish and what a check says about them -> the same list brought up to date, and the lines that say what is open.
 * Used by: backend/team/teamRunner.ts, backend/team/jobTools.ts.
 */

import type { FilmCheck } from "./types";

/** One fault that was seen. */
export interface SeenFault {
  id: number;
  format: FilmCheck["format"];
  atSec: number;
  what: string;
  /** The mark of the film it was last seen in. */
  mark: string;
  /** The check it was first seen in, by its time, and the last one that saw it; a fault from the cheap look has none. */
  first?: string;
  last?: string;
  state: "open" | "gone" | "left";
}

/** What somebody who looked says: what they see for the first time, and how the earlier faults are now. */
export interface Seen {
  faults: Array<{ atSec: number; what: string }>;
  earlier: Array<{ fault: number; now: "gone" | "still there" }>;
}

/** The button with those words. */
export const LEAVE_THEM = "Leave them";
const LEAVE = /^leave (it|them|these)( as (it is|they are))?[.!]?$/i;

/** Names one fault the way everybody reads it. */
export function faultLine({ id, atSec, what }: SeenFault): string {
  return `Second ${atSec}: ${what} (fault ${id})`;
}

/** The faults of one format that a check has to answer for. */
export function earlierFaults(all: SeenFault[], { format, at }: Pick<FilmCheck, "format" | "at">): SeenFault[] {
  return all.filter((fault) => fault.state === "open" && fault.format === format && fault.first !== at);
}

/** Notes what was seen in a film. `at` is the check it was seen in, if there was one. Returns the numbers that cannot be gone, because the film is the same as when they were seen. */
export function noteSeen(all: SeenFault[], seen: Seen, { format, mark, at }: { format: FilmCheck["format"]; mark: string; at?: string }): number[] {
  const same: number[] = [];
  for (const { fault: id, now } of seen.earlier) {
    const fault = all.find((one) => one.id === id && one.state === "open" && one.format === format);
    if (!fault) continue;
    if (now === "still there") Object.assign(fault, { mark, last: at });
    else if (fault.mark === mark) same.push(id);
    else fault.state = "gone";
  }
  for (const { atSec, what } of seen.faults) {
    if (all.some((one) => one.state === "open" && one.format === format && one.atSec === atSec && one.what === what)) continue;
    all.push({ id: all.length + 1, format, atSec, what, mark, state: "open", ...(at ? { first: at, last: at } : {}) });
  }
  return same;
}

/** What is open in a check by eye: what it saw itself, and each earlier fault it did not see to be gone. */
export function openLines(all: SeenFault[], { format, at }: Pick<FilmCheck, "format" | "at">): string[] {
  return all.filter((fault) => fault.state === "open" && fault.format === format).map((fault) => {
    const now = fault.last !== at ? ", seen earlier and nobody has said whether it is gone" : fault.first === at ? "" : ", still there";
    return `${faultLine(fault)}${now}`;
  });
}

/** What the owner reads below a question about faults that may stay. */
export function leaveQuestion(question: string, faults: SeenFault[]): string {
  return `${question}\n\nAnswer "leave them" and these stay as they are, and the film can pass with them:\n${faults.map((fault) => `- ${faultLine(fault)}`).join("\n")}\nWith any other answer they stay open.`;
}

/** Reads the owner's answer to such a question, and says what came of it. Only the plain words leave a fault: a general answer is none. */
export function ownerLeaves(faults: SeenFault[], answer: string): string {
  const left = LEAVE.test(answer.trim());
  if (left) for (const fault of faults) fault.state = "left";
  return `${left ? "The owner leaves these as they are; nobody names or repairs them again" : "The owner did not leave these; they are still open and to be repaired"}:\n${faults.map((fault) => `- ${faultLine(fault)}`).join("\n")}`;
}
