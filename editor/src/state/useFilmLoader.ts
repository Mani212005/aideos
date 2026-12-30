/**
 * File Description: Project list restoration, film loading, project switching, registration and active-film pointer persistence for Studio.
 * Inputs and outputs: known film ids, access flag, film ref, sync/history/settle callbacks and toast notifier -> filmIds, selectFilm and registerFilm.
 * Used by: editor/src/state/useFilmProject.ts.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Film } from "../../../src/dl/schema";
import { FilmReadError, fetchFilm } from "./filmRequests";
import type { SyncEvent, Transition } from "./filmSyncMachine";
import type { HistoryEntry } from "./useFilmHistory";
import type { NotifyFn } from "./useToasts";

/** The film a link names (`?film=<id>`), or null. */
function linkedFilm(): string | null {
  return new URLSearchParams(window.location.search).get("film");
}

/** Puts the open film in the address, so the address can be kept, reloaded or sent. The lens after the # stays. */
function linkFilm(id: string | null): void {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("film", id);
  else url.searchParams.delete("film");
  window.history.replaceState(null, "", url);
}

// Clears the remembered active film from browser storage when it matches `id` (or unconditionally when `id` is omitted).
function forgetLocalActiveFilm(id?: string): void {
  try {
    if (!id || localStorage.getItem("aideos_active_film_id") === id) {
      localStorage.removeItem("aideos_active_film_id");
    }
  } catch (error) {
    console.warn("[Studio] Could not clear the remembered film in this browser", error);
  }
}

// The pointer is a convenience. A failed update must not discard a successfully opened project.
async function rememberActiveFilm(id: string, readOnly: boolean): Promise<void> {
  linkFilm(id);
  try {
    localStorage.setItem("aideos_active_film_id", id);
  } catch (error) {
    console.warn("[Studio] Could not remember the film in this browser", error);
  }
  if (readOnly) return;
  try {
    const response = await fetch("/api/active-film", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    console.warn(`[Studio] Could not remember ${id} on the server`, error);
  }
}

interface UseFilmLoaderInput {
  initialFilm: Film;
  knownFilmIds: string[];
  readOnly: boolean;
  filmRef: RefObject<Film>;
  dispatchSync: (event: SyncEvent<Film>) => Transition<Film>;
  writeHistory: (entries: HistoryEntry[]) => void;
  settleBeforeLeaving: () => Promise<boolean>;
  notify: NotifyFn;
  onAuxState?: (aux: { reelFilm: Film | null; longOwnVoice: boolean }) => void;
  onActiveFilmRemoved?: (deletedId: string, replacement: Film | null) => void;
}

/** Owns the project list, initial film restore on mount, film switching, new-film registration and live deletion/restoration sync. */
export function useFilmLoader({
  initialFilm,
  knownFilmIds,
  readOnly,
  filmRef,
  dispatchSync,
  writeHistory,
  settleBeforeLeaving,
  notify,
  onAuxState,
  onActiveFilmRemoved,
}: UseFilmLoaderInput) {
  const [filmIds, setFilmIds] = useState<string[]>(knownFilmIds);
  const loadSeq = useRef(0);
  const listEpoch = useRef(0);
  const initialLoadDone = useRef(false);
  const onActiveFilmRemovedRef = useRef(onActiveFilmRemoved);
  onActiveFilmRemovedRef.current = onActiveFilmRemoved;
  const currentListEpoch = useCallback(() => listEpoch.current, []);

  /** Make the open film another writer's film (project switch or registration): history restarts, the machine is told the revision. */
  const openFilmState = useCallback(
    (next: Film, rev: string | null, order: number, seq: number, aux: { reelFilm: Film | null; longOwnVoice: boolean } = { reelFilm: null, longOwnVoice: false }) => {
      const result = dispatchSync({ type: "loaded", seq, rev, order });
      if (result.rejected) return false;
      writeHistory([{ film: next, label: "Opened project", at: Date.now() }]);
      onAuxState?.(aux);
      return true;
    },
    [dispatchSync, onAuxState, writeHistory],
  );

  /** Load a project from the server into the open film, with the revision it has on disk. */
  const loadFilm = useCallback(
    async (id: string, fallback: Film | null): Promise<boolean> => {
      const seq = ++loadSeq.current;
      const started = dispatchSync({ type: "load_started", seq });
      if (started.rejected) return false;
      try {
        const loaded = await fetchFilm(id);
        if (loaded) return openFilmState(loaded.film, loaded.rev, loaded.order, seq, { reelFilm: loaded.reelFilm, longOwnVoice: loaded.longOwnVoice });
        if (fallback) return openFilmState(fallback, null, 0, seq);
        dispatchSync({ type: "load_failed", seq });
        notify("danger", `Could not open ${id}`);
      } catch (err) {
        if (fallback) return openFilmState(fallback, null, 0, seq);
        dispatchSync({ type: "load_failed", seq });
        notify("danger", `Could not open ${id}: ${err instanceof Error ? err.message : String(err)}`);
      }
      return false;
    },
    [dispatchSync, notify, openFilmState],
  );

  /** Load another project, replacing the open film and its history; unsaved edits are saved first, never dropped. */
  const selectFilm = useCallback(
    async (id: string): Promise<Film | null> => {
      if (id === filmRef.current.id) {
        linkFilm(id);
        return filmRef.current;
      }
      if (!(await settleBeforeLeaving())) return null;
      if (!(await loadFilm(id, null))) return null;
      await rememberActiveFilm(id, readOnly);
      return filmRef.current;
    },
    [filmRef, loadFilm, readOnly, settleBeforeLeaving],
  );

  /** Add a newly created project to the switcher and open it. */
  const registerFilm = useCallback(
    async (next: Film): Promise<boolean> => {
      listEpoch.current += 1;
      setFilmIds((prev) => Array.from(new Set([next.id, ...prev])).sort());
      if (filmRef.current !== initialFilm && !(await settleBeforeLeaving())) return false;
      if (!(await loadFilm(next.id, next))) return false;
      await rememberActiveFilm(next.id, readOnly);
      return true;
    },
    [filmRef, initialFilm, loadFilm, readOnly, settleBeforeLeaving],
  );

  /** Applies an authoritative film list after a delete, restore or reconnect, switching away cleanly if the open film disappeared. */
  const syncFilmList = useCallback(
    async (nextIds: string[], opts: { deletedId?: string; restoredId?: string; expectedEpoch?: number } = {}): Promise<void> => {
      // Never race the initial mount restore (which resolves ?film=, localStorage and /api/active-film).
      if (!initialLoadDone.current) return;
      // Drop a stale reconnect list snapshot if a delete, restore or register already advanced the list.
      if (opts.expectedEpoch !== undefined && opts.expectedEpoch !== listEpoch.current) return;
      listEpoch.current += 1;
      setFilmIds(nextIds);
      const { deletedId, restoredId } = opts;
      if (deletedId) {
        forgetLocalActiveFilm(deletedId);
        if (linkedFilm() === deletedId) linkFilm(nextIds[0] ?? null);
      }

      const current = filmRef.current;
      const currentMissing = current !== initialFilm && !nextIds.includes(current.id);
      const needOpenFromEmpty = current === initialFilm && nextIds.length > 0;

      if (currentMissing) {
        const goneId = current.id;
        forgetLocalActiveFilm(goneId);
        const fallbackId = nextIds[0] ?? null;
        if (fallbackId) {
          const opened = await loadFilm(fallbackId, null);
          if (opened) {
            if (linkedFilm() === goneId) linkFilm(fallbackId);
            onActiveFilmRemovedRef.current?.(goneId, filmRef.current);
            return;
          }
        }
        const seq = ++loadSeq.current;
        dispatchSync({ type: "load_started", seq });
        openFilmState(initialFilm, null, 0, seq);
        linkFilm(null);
        onActiveFilmRemovedRef.current?.(goneId, null);
        return;
      }

      if (needOpenFromEmpty) {
        const targetId = restoredId && nextIds.includes(restoredId) ? restoredId : nextIds[0];
        await loadFilm(targetId, null);
      }
    },
    [dispatchSync, filmRef, initialFilm, loadFilm, openFilmState],
  );

  // Restore the project list and the last active project on mount.
  useEffect(() => {
    let live = true;
    const seq = ++loadSeq.current;
    dispatchSync({ type: "load_started", seq });
    (async () => {
      let opened = false;
      try {
        const res = await fetch("/api/films");
        if (!res.ok) throw new Error(`Film list request failed (${res.status})`);
        const ids = (await res.json()) as string[];
        if (!live || !Array.isArray(ids)) return;
        setFilmIds(ids);

        if (ids.length === 0) {
          forgetLocalActiveFilm();
          if (linkedFilm()) linkFilm(null);
          opened = openFilmState(initialFilm, null, 0, seq);
          return;
        }

        // A link to one film wins over the film that was open last.
        let activeId = linkedFilm();
        const unknown = activeId !== null && !ids.includes(activeId);
        if (unknown) {
          notify("warn", `There is no film "${activeId}" here. The film you had open last is shown.`, { sticky: true });
          activeId = null;
        }
        if (!activeId) {
          try {
            activeId = localStorage.getItem("aideos_active_film_id");
          } catch (error) {
            console.warn("[Studio] Could not read the last film from this browser", error);
          }
        }
        if (!activeId || !ids.includes(activeId)) {
          try {
            const activeRes = await fetch("/api/active-film");
            if (!activeRes.ok) throw new Error(`HTTP ${activeRes.status}`);
            const activeData = await activeRes.json();
            if (activeData.activeId && ids.includes(activeData.activeId)) activeId = activeData.activeId;
          } catch (error) {
            console.warn("[Studio] Could not restore the active film", error);
          }
        }
        if (!activeId || !ids.includes(activeId)) {
          activeId = ids[0];
        }

        const loaded = await fetchFilm(activeId);
        if (live && loaded) {
          if (unknown) linkFilm(activeId);
          // Only a user pick (selectFilm, registerFilm) writes the pointer: a late write here would
          // overwrite a pointer set while this load was in flight.
          opened = openFilmState(loaded.film, loaded.rev, loaded.order, seq, { reelFilm: loaded.reelFilm, longOwnVoice: loaded.longOwnVoice });
        }
      } catch (err) {
        // A film the server cannot read is named with its reason; offline or server-less, the bundled film stays open.
        if (!live) return;
        if (err instanceof FilmReadError) notify("danger", `Could not open ${err.filmId}: ${err.message}`);
        else console.warn("[Studio] Could not restore the project", err);
      } finally {
        if (live) {
          initialLoadDone.current = true;
          if (!opened) dispatchSync({ type: "load_failed", seq });
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [dispatchSync, initialFilm, notify, openFilmState]);

  return { filmIds, selectFilm, registerFilm, syncFilmList, currentListEpoch };
}
