/**
 * File Description: What the Films home shows of every film: its title, its revision and its Check state (Draft, Fail, Pass, Old, OK). It reads the films first, so every title is there at once, and then asks the acceptance route for the states, one film after the other so a long list never floods the server. It reads again each time the home opens, because a check may have finished meanwhile.
 * Inputs and outputs: the film ids and whether the home is open -> a map from film id to its title, its revision and a loading, ready or unavailable state.
 * Used by: editor/src/components/shell/FilmsHome.tsx.
 */

import { useEffect, useState } from "react";
import type { CheckState, CheckView } from "../../../backend/filmAcceptance/checkView";

/** What the home knows about one film. */
export type FilmStateLoad = { title?: string; rev?: string } & (
  | { status: "loading" }
  | { status: "ready"; state: CheckState }
  | { status: "unavailable" }
);

interface StoredFilm {
  film: { title?: string };
  rev?: string;
}

/** Reads one film as it is stored. */
async function readStored(id: string, signal: AbortSignal): Promise<StoredFilm> {
  const res = await fetch(`/api/films/${encodeURIComponent(id)}`, { signal });
  const body = (await res.json()) as Partial<StoredFilm>;
  if (!res.ok || !body.film) throw new Error(`Film unavailable (${res.status})`);
  return { film: body.film, rev: body.rev };
}

/** Reads the Check state of one film, or null when it has none. */
async function readState(id: string, film: unknown, signal: AbortSignal): Promise<CheckState | null> {
  const res = await fetch(`/api/acceptance/${encodeURIComponent(id)}?format=long`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film }),
    signal,
  });
  if (!res.ok) throw new Error(`Check unavailable (${res.status})`);
  return ((await res.json()) as { check?: CheckView }).check?.state ?? null;
}

/** The title and Check state of each film in `ids`, read while `active` is true. */
export function useFilmStates(ids: readonly string[], active: boolean): Record<string, FilmStateLoad> {
  const [states, setStates] = useState<Record<string, FilmStateLoad>>({});
  const key = ids.join("\n");

  useEffect(() => {
    if (!active) return;
    // Closing the home (or a changed film list) aborts the read in flight instead of letting it finish unseen.
    const controller = new AbortController();
    const { signal } = controller;
    const unavailable = (id: string, error: unknown) => {
      if (signal.aborted) return;
      console.warn(`[Studio] Could not read ${id} for the Films home`, error);
      setStates((prev) => ({ ...prev, [id]: { ...prev[id], status: "unavailable" } }));
    };
    void (async () => {
      const stored = new Map<string, StoredFilm>();
      for (const id of key.split("\n").filter(Boolean)) {
        try {
          const read = await readStored(id, signal);
          stored.set(id, read);
          setStates((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { status: "loading" }), title: read.film.title, rev: read.rev } }));
        } catch (error) {
          unavailable(id, error);
        }
        if (signal.aborted) return;
      }
      for (const [id, { film, rev }] of stored) {
        try {
          const state = await readState(id, film, signal);
          if (signal.aborted) return;
          setStates((prev) => ({ ...prev, [id]: { title: film.title, rev, ...(state ? { status: "ready", state } : { status: "unavailable" }) } }));
        } catch (error) {
          unavailable(id, error);
        }
        if (signal.aborted) return;
      }
    })();
    return () => controller.abort();
  }, [key, active]);

  return states;
}
