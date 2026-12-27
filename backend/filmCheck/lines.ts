/**
 * File Description: How the program that checks a film talks to the Studio that started it.
 * Inputs and outputs: none -> the mark that starts each of its lines, what a line can say, and the name of the sheet with the stills.
 * Used by: backend/filmCheck/worker.ts, backend/filmCheck/studioCheck.ts.
 */

import type { FormatRoundRecord } from "../allCheck/types";

/** Starts every line that is meant for the Studio; tools may write other lines. */
export const MARK = "@film-check ";
/** One picture with moments of the drawn film, in order and evenly spread. */
export const SHEET = "stills.jpg";
/** How many moments it shows. */
export const MOMENTS = 24;

/** One line: how far it is, how it ended, or why it broke off. */
export type WorkerLine = { percent: number } | { record: FormatRoundRecord; durationSec: number } | { error: string };
