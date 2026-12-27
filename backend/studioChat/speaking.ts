/**
 * File Description: Which films have a new line spoken right now, so that nobody else changes them meanwhile.
 * Inputs and outputs: none -> the message whose line is being spoken, by film.
 * Used by: backend/studioChat/chat.ts, backend/team/studioTeam.ts.
 */

/** The messages whose new line a computer voice is saying now, by film. */
export const speaking = new Map<string, string>();
