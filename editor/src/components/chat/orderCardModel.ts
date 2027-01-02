/**
 * File Description: Pure browser-safe formatting and folding rules for the opening order card in the film chat: extracts the exact submitted script, resolves the model label from the chosen seat or team, folds long scripts cleanly, and builds the verbatim copy text.
 * Inputs and outputs: FilmOrder, optional opening wish/seat/team and connections -> ordered labelled lines, folded script preview, and plain copy text.
 * Used by: editor/src/components/chat/OrderCard.tsx, editor/src/components/chat/FilmChat.tsx, backend/studioChat/order.test.ts.
 */

import type { Connection } from "../../../../backend/agentRun/connectionTypes";
import type { FilmOrder, FilmOrderLine, FilmOrderPicture } from "../../../../backend/studioChat/types";
import { JOB_LABEL, JOBS, type Seat, type Team, type Work } from "../../../../backend/team/types";
import { displaySeat } from "../team/teamModels";
import { effortWord } from "../team/teamWords";

/** Exact prefix App.tsx prepends when starting a film from the first page. */
export const START_WISH_PREFIX = "Make a film from this:\n\n";

const FOLD_MAX_LINES = 4;
const FOLD_MAX_CHARS = 240;

/** True when a Lead wish came directly from sending the first page. */
export function isStartOrderWish(what: string): boolean {
  return what.startsWith(START_WISH_PREFIX);
}

/** Extracts the verbatim script/story text given to the model: the opening wish body when present, else the saved script. */
export function extractOrderScript(wishWhat: string | undefined, fallbackScript: string): string {
  if (wishWhat && isStartOrderWish(wishWhat)) {
    return wishWhat.slice(START_WISH_PREFIX.length).trim();
  }
  return fallbackScript.trim();
}

// Formats a single seat the same way the Fish Tank and TeamButton show it: maker, model, and thinking level.
function formatSeat(seat: Seat, connections: readonly Connection[]): string {
  const { makerName, fullModel, shortModel, effort, free } = displaySeat(seat, connections);
  const model = fullModel || shortModel;
  const freeTag = free && model && !/\bfree\b/i.test(model) ? "Free" : "";
  return [makerName, model, freeTag, effort ? effortWord(effort) : ""].filter(Boolean).join(" \u00b7 ");
}

// Stable identity key for comparing two seats.
const seatKey = (seat: Seat): string => `${seat.agent}|${seat.model ?? ""}|${seat.effort ?? ""}`;

/**
 * Formats the Model line from what actually ran (or will run).
 * When one model handles every job, returns one concise line; when a multi-model team was chosen, names each role's seat.
 */
export function formatOrderModel(
  seat: Seat | null,
  team: Team | null,
  connections: readonly Connection[],
  jobs: readonly Work[] = [],
): string | null {
  // If a team exists and its Lead matches the active seat (or no seat override), check whether roles differ.
  if (team && (!seat || seatKey(team.orchestrator) === seatKey(seat))) {
    const distinct = new Set(JOBS.map((job) => seatKey(team[job])));
    if (distinct.size === 1) return formatSeat(team.orchestrator, connections);
    return JOBS.map((job) => `${JOB_LABEL[job]}: ${formatSeat(team[job], connections)}`).join("; ");
  }
  // If jobs ran with different seats from the Lead (after global default changed later), show the seats that ran.
  if (seat && jobs.length > 0) {
    const byJob = new Map<string, Seat>([["orchestrator", seat]]);
    for (const work of jobs) byJob.set(work.job, work.seat);
    const distinct = new Set([...byJob.values()].map(seatKey));
    if (distinct.size > 1) {
      return JOBS.filter((job) => byJob.has(job))
        .map((job) => `${JOB_LABEL[job]}: ${formatSeat(byJob.get(job)!, connections)}`)
        .join("; ");
    }
  }
  return seat ? formatSeat(seat, connections) : null;
}

/** Inserts the Model line right after Look so the choices appear in fixed order: Format, Voice, Cuts, Channel, Look, Model, then any extra demands. */
export function orderLinesWithModel(order: FilmOrder, modelLine: string | null): FilmOrderLine[] {
  if (!modelLine) return order.lines;
  const lookIndex = order.lines.findIndex((line) => line.label === "Look");
  const at = lookIndex >= 0 ? lookIndex + 1 : order.lines.length;
  return [...order.lines.slice(0, at), { label: "Model", value: modelLine }, ...order.lines.slice(at)];
}

export interface FoldedScript {
  folded: boolean;
  preview: string;
  lineCount: number;
  wordCount: number;
}

/** Folds long scripts after 4 lines or 240 characters on a clean word boundary while keeping short scripts open. */
export function foldScript(script: string): FoldedScript {
  const trimmed = script.trim();
  if (!trimmed) return { folded: false, preview: "", lineCount: 0, wordCount: 0 };
  const lines = trimmed.split(/\r?\n/);
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (lines.length <= FOLD_MAX_LINES && trimmed.length <= FOLD_MAX_CHARS) {
    return { folded: false, preview: trimmed, lineCount: lines.length, wordCount };
  }
  let preview = lines.slice(0, FOLD_MAX_LINES).join("\n");
  if (preview.length > FOLD_MAX_CHARS) {
    const cut = preview.slice(0, FOLD_MAX_CHARS);
    const lastSpace = cut.search(/\s+\S*$/);
    preview = (lastSpace > FOLD_MAX_CHARS * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd();
  }
  return { folded: true, preview: `${preview.trimEnd()}...`, lineCount: lines.length, wordCount };
}

/** Plain text copied by the order card's copy button: every labelled choice, any pictures, and the full unfolded script. */
export function orderCopyText(
  lines: readonly FilmOrderLine[],
  pictures: readonly FilmOrderPicture[],
  script: string,
): string {
  const header = lines.map(({ label, value }) => `${label}: ${value}`);
  if (pictures.length > 0) {
    header.push(`Pictures: ${pictures.map((pic) => `${pic.order}. ${pic.name}`).join(", ")}`);
  }
  const trimmed = script.trim();
  if (!trimmed) return header.join("\n");
  return `${header.join("\n")}\n\nScript:\n${trimmed}`;
}
