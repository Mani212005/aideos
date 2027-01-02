/**
 * File Description: Live SSE film-update subscription for Studio hot-reload and reconnect refresh.
 * Inputs and outputs: active film id, placeholder film, live film ref, sync dispatcher and failed-save retry -> EventSource lifecycle feeding external_update events to the sync machine.
 * Used by: editor/src/state/useFilmProject.ts.
 */

import { useEffect, useRef, type RefObject } from "react";
import { parseFilm, type Film } from "../../../src/dl/schema";
import { fetchFilm, fetchFilmList } from "./filmRequests";
import { subscribeLiveEvent } from "./liveEvents";
import type { RemoteFilm, SyncEvent, Transition } from "./filmSyncMachine";
import { sameFilmContent } from "./useFilmHistory";

export interface FilmListChangePayload {
  action: "created" | "deleted" | "restored" | "deletion_requested" | "deletion_dismissed";
  filmId: string;
  filmIds: string[];
}

interface UseFilmStreamInput {
  filmId: string;
  initialFilm: Film;
  filmRef: RefObject<Film>;
  dispatchSync: (event: SyncEvent<Film>) => Transition<Film>;
  retryFailedSave: () => void;
  onAuxState?: (aux: { reelFilm: Film | null; longOwnVoice: boolean }) => void;
  getListEpoch: () => number;
  onFilmListChanged: (change: FilmListChangePayload) => void;
  onFilmListSynced: (ids: string[], expectedEpoch: number) => void;
  onVersionsChanged?: () => void;
}

/** Subscribes to live film_updated, films_changed and versions_changed SSE events and refreshes on every reconnect. */
export function useFilmStream({
  filmId,
  initialFilm,
  filmRef,
  dispatchSync,
  retryFailedSave,
  onAuxState,
  getListEpoch,
  onFilmListChanged,
  onFilmListSynced,
  onVersionsChanged,
}: UseFilmStreamInput): void {
  const getListEpochRef = useRef(getListEpoch);
  getListEpochRef.current = getListEpoch;
  const onListChangedRef = useRef(onFilmListChanged);
  onListChangedRef.current = onFilmListChanged;
  const onListSyncedRef = useRef(onFilmListSynced);
  onListSyncedRef.current = onFilmListSynced;
  const onVersionsChangedRef = useRef(onVersionsChanged);
  onVersionsChangedRef.current = onVersionsChanged;

  // Live studio hot-reload: subscribe to film_updated and films_changed events over the shared /api/events stream.
  // Every (re)connection also reads the film list and active film from disk, because events missed while disconnected are not replayed.
  useEffect(() => {
    const activeId = filmId;
    let isMounted = true;

    /** Hand a film written by anyone to the sync machine, which decides whether it is ours, new, or a conflict. */
    const deliver = (rev: string | null, order: number, incoming: Film) => {
      if (!isMounted) return;
      const remote: RemoteFilm<Film> = {
        rev,
        order,
        film: incoming,
        sameAsLocal: sameFilmContent(filmRef.current, incoming),
      };
      dispatchSync({ type: "external_update", remote });
    };

    const offConnected = subscribeLiveEvent(
      "connected",
      () => {
        if (!isMounted) return;
        const epoch = getListEpochRef.current();
        void fetchFilmList().then((ids) => {
          if (!isMounted || !ids) return;
          onListSyncedRef.current(ids, epoch);
          // On entry or when all films are deleted the temporary film has no package to refresh.
          if (filmRef.current === initialFilm || !ids.includes(activeId)) return;
          void fetchFilm(activeId)
            .then((remote) => {
              if (remote) {
                deliver(remote.rev, remote.order, parseFilm(remote.film));
                if (isMounted) onAuxState?.({ reelFilm: remote.reelFilm, longOwnVoice: remote.longOwnVoice });
              }
              if (isMounted) retryFailedSave();
              if (isMounted) onVersionsChangedRef.current?.();
            })
            .catch((error) => {
              if (isMounted) console.warn(`[Studio] Could not refresh ${activeId} after reconnecting`, error);
            });
        });
      },
      { replayConnected: true },
    );

    const offUpdated = subscribeLiveEvent("film_updated", (raw) => {
      if (!isMounted) return;
      try {
        const data = JSON.parse(raw);
        if (data.filmId === activeId && data.film) {
          deliver(typeof data.rev === "string" ? data.rev : null, typeof data.order === "number" ? data.order : 0, parseFilm(data.film));
        }
      } catch (err) {
        console.warn("[useFilmProject] Error parsing live film update:", err);
      }
    });

    const offChanged = subscribeLiveEvent("films_changed", (raw) => {
      if (!isMounted) return;
      try {
        const data = JSON.parse(raw) as Partial<FilmListChangePayload>;
        if (data.action && typeof data.filmId === "string" && Array.isArray(data.filmIds)) {
          onListChangedRef.current({
            action: data.action,
            filmId: data.filmId,
            filmIds: data.filmIds,
          });
        }
      } catch (err) {
        console.warn("[useFilmProject] Error parsing films_changed event:", err);
      }
    });

    const offVersions = subscribeLiveEvent("versions_changed", (raw) => {
      if (!isMounted) return;
      try {
        const data = JSON.parse(raw) as { filmId?: unknown };
        if (data.filmId === activeId) onVersionsChangedRef.current?.();
      } catch (err) {
        console.warn("[useFilmProject] Error parsing versions_changed event:", err);
      }
    });

    return () => {
      isMounted = false;
      offConnected();
      offUpdated();
      offChanged();
      offVersions();
    };
  }, [dispatchSync, filmId, filmRef, initialFilm, onAuxState, retryFailedSave]);
}
