/**
 * File Description: Plain-English labels for a maker's state and thinking levels, shared across the Fish Tank and chat state.
 * Inputs and outputs: a connection or thinking level -> a short plain string.
 * Used by: editor/src/components/team/{FishTank,FishEditor,MakersGrid,TeamButton}.tsx, editor/src/state/useMakerAndWish.ts.
 */

import type { SeatedMaker } from "../../../../backend/agentRun/connectionTypes";
import type { Seat } from "../../../../backend/team/types";

// Says when an allowance is back: the time, and the day when it is not today.
function backAt(iso: string | undefined): string {
  if (!iso) return "later";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "later";
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === new Date().toDateString() ? `at ${time}` : `on ${at.toLocaleDateString("en-GB", { weekday: "long" })} at ${time}`;
}

/** Why a maker cannot work now, or null when it can. */
export function whyNot(connection: SeatedMaker): string | null {
  if (connection.checking) return "Looking...";
  if (connection.state === "connected") return null;
  if (connection.state === "allowance_empty") return `Back ${backAt(connection.refillsAt)}`;
  return connection.state === "problem" ? "Has a problem" : connection.state === "not_installed" ? "Not on this Mac" : "Sign in needed";
}

/** The words as they stand after a comma. */
export function inSentence(words: string): string {
  return words.charAt(0).toLowerCase() + words.slice(1);
}

/** A thinking level as a word. */
export function effortWord(effort: string): string {
  return effort === "none" ? "Off" : effort === "xhigh" ? "Extra high" : effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** The seat with another thinking level. */
export function withEffort({ agent, model }: Seat, effort?: string): Seat {
  return { agent, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}
