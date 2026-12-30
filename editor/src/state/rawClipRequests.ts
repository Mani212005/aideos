/**
 * File Description: Studio HTTP requests for the in-place Paper Cut raw-clip flow: dropping a video in StartBox, loading the film's cut list on the Paper Page, and keeping or removing a cut.
 * Inputs and outputs: Video File, filmId and cutId -> Film + RawClipCutlist JSON, or a readable Error.
 * Used by: editor/src/components/shell/StartBox.tsx, editor/src/components/paper/PaperPage.tsx, editor/src/components/paper/PaperCutBar.tsx.
 */

import type { RawClipCutlist } from "../../../backend/rawClip/cutlist";
import type { Film } from "../../../src/dl/schema";
import { jsonInit, send } from "./ask";

export interface RawClipStartReply {
  ok: true;
  film: Film;
  cutlist: RawClipCutlist;
}

export interface RawClipCutlistReply {
  ok: true;
  cutlist: RawClipCutlist | null;
}

/** Uploads a dropped raw video clip to create a new film with acoustic rough cuts and rights tracking. */
export function startFromRawClip(file: File, job: string, options: { title?: string; consentNote?: string }): Promise<RawClipStartReply> {
  const qs = new URLSearchParams({ filename: file.name, job });
  if (options.title?.trim()) qs.set("title", options.title.trim());
  if (options.consentNote?.trim()) qs.set("consent", options.consentNote.trim());
  return send<RawClipStartReply>(
    `/api/raw-clip/start?${qs.toString()}`,
    { method: "POST", body: file },
    `${file.name} could not be cleaned into a film.`,
  );
}

/** Loads the raw-clip cut list for a film, or null when the film started from an idea. */
export function getRawClipCutlist(filmId: string): Promise<RawClipCutlistReply> {
  return send<RawClipCutlistReply>(
    `/api/raw-clip/${encodeURIComponent(filmId)}`,
    undefined,
    "The cut list could not be loaded.",
  );
}

/** Toggles one cut between "cut" and "kept", returning the updated Film and RawClipCutlist. */
export function toggleRawClipCutRequest(filmId: string, cutId: string, baseRev: string): Promise<RawClipStartReply> {
  return send<RawClipStartReply>(
    `/api/raw-clip/${encodeURIComponent(filmId)}/toggle`,
    jsonInit("POST", { cutId, baseRev }),
    "That cut could not be changed.",
  );
}

/** The server owns an import once the bytes have arrived, even if this tab closes. */
export function clipProgress(id: string, cancel = false) {
  return send<{ step: string; film?: Film; error?: string }>(
    `/api/raw-clip/jobs/${encodeURIComponent(id)}`, { method: cancel ? "DELETE" : "GET", cache: "no-store" },
  );
}
