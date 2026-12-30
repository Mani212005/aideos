/**
 * File Description: The requests that read a film from the Studio and save it there, with the words a person reads when one goes wrong (state/ask.ts says them: no connection, an answer that cannot be read).
 * Inputs and outputs: a film id, or a film with the revision it started from -> the film and its revision, a saved, conflict or failed result, or a FilmReadError.
 * Used by: editor/src/state/useFilmProject.ts.
 */

import { parseFilm, type Film } from "../../../src/dl/schema";
import type { RemoteFilm } from "./filmSyncMachine";
import { noAnswerSentence, refusalSentence, reply } from "./ask";

export type PersistResult =
  | { kind: "saved"; rev: string; order: number }
  | { kind: "conflict"; remote: RemoteFilm<Film> }
  | { kind: "failed"; error: string };

/** The request body that saves a film, naming the revision it started from. */
export function saveBody(film: Film, baseRev: string | null): string {
  return JSON.stringify(baseRev ? { film, baseRev } : { film });
}

/** Persist a film to the dev server; a stale base revision comes back as a conflict. A `closing` save is finished by the browser after the page is gone. */
export async function persistFilm(film: Film, baseRev: string | null, closing: boolean): Promise<PersistResult> {
  try {
    const res = await reply<{ ok?: boolean; issues?: string[]; rev?: string; order?: number; film?: Film; code?: string }>(`/api/films/${film.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: saveBody(film, baseRev),
      keepalive: closing,
    });
    const payload = res.data;
    if (res.status === 409 && payload?.code === "stale_revision" && payload.film) {
      return { kind: "conflict", remote: { rev: payload.rev ?? null, order: payload.order ?? 0, film: parseFilm(payload.film), sameAsLocal: false } };
    }
    if (!res.ok) {
      return { kind: "failed", error: payload?.issues?.join("\n") ?? refusalSentence(res, (status) => `Save failed (${status})`) };
    }
    if (payload === null) return { kind: "failed", error: noAnswerSentence(res.status, null) };
    if (payload?.ok !== true || typeof payload.rev !== "string" || !payload.rev.trim()) {
      return { kind: "failed", error: payload?.error || "The server did not confirm a saved revision." };
    }
    return { kind: "saved", rev: payload.rev, order: payload.order ?? 0 };
  } catch (err) {
    return { kind: "failed", error: err instanceof Error ? err.message : String(err) };
  }
}

/** The server has the film but cannot read it, and says why (for example a corrupt film.json). */
export class FilmReadError extends Error {
  readonly filmId: string;

  // Keeps the film id apart from the server's reason so each caller can phrase its own message.
  constructor(filmId: string, reason: string) {
    super(reason);
    this.name = "FilmReadError";
    this.filmId = filmId;
  }
}

/** Fetch a film, its derived Short manifest (when present), and the revision it has on disk, or null when there is none; throws FilmReadError when the server cannot read it. */
export async function fetchFilm(id: string): Promise<{ rev: string | null; order: number; film: Film; reelFilm: Film | null; longOwnVoice: boolean } | null> {
  const res = await reply<{ ok?: boolean; film?: Film; reelFilm?: Film | null; longOwnVoice?: boolean; rev?: string; order?: number }>(`/api/films/${id}`);
  const data = res.data;
  if (res.status >= 500) throw new FilmReadError(id, data?.error || `the server answered ${res.status}`);
  if (res.ok && data === null) throw new FilmReadError(id, noAnswerSentence(res.status, null));
  if (!data?.ok || !data.film) return null;
  return {
    rev: data.rev ?? null,
    order: data.order ?? 0,
    film: data.film,
    reelFilm: data.reelFilm ? parseFilm(data.reelFilm) : null,
    longOwnVoice: data.longOwnVoice === true,
  };
}

