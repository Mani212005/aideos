/**
 * File Description: Live SSE film-update subscription for Studio hot-reload and reconnect refresh.
 * Inputs and outputs: active film id, placeholder film, live film ref, sync dispatcher and failed-save retry -> EventSource lifecycle feeding external_update events to the sync machine.
 * Used by: editor/src/state/useFilmProject.ts.
 */

import { useEffect, type RefObject } from "react";
import { parseFilm, type Film } from "../../../src/dl/schema";
import { fetchFilm } from "./filmRequests";
import type { RemoteFilm, SyncEvent, Transition } from "./filmSyncMachine";
import { sameFilmContent } from "./useFilmHistory";

/** Wait before the live-update stream reconnects after it drops. */
const RECONNECT_DELAY_MS = 4000;

interface UseFilmStreamInput {
  filmId: string;
  initialFilm: Film;
  filmRef: RefObject<Film>;
  dispatchSync: (event: SyncEvent<Film>) => Transition<Film>;
  retryFailedSave: () => void;
  onAuxState?: (aux: { reelFilm: Film | null; longOwnVoice: boolean }) => void;
}

/** Subscribes to live film_updated SSE events for the active film and refreshes on every reconnect. */
export function useFilmStream({
  filmId,
  initialFilm,
  filmRef,
  dispatchSync,
  retryFailedSave,
  onAuxState,
}: UseFilmStreamInput): void {
  // Live studio hot-reload: subscribe to film_updated events over the SSE trace transport. Every
  // (re)connection also reads the film from disk, because events missed while disconnected are not replayed.
  useEffect(() => {
    const activeId = filmId;

    let eventSource: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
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

    /** Connect to the SSE endpoint to stream live film updates. */
    const connect = () => {
      if (!isMounted) return;
      try {
        const es = new EventSource(`/api/agent/trace?filmId=${encodeURIComponent(activeId)}`);
        eventSource = es;

        es.addEventListener("connected", () => {
          // On entry the temporary film has no package to refresh. Real films can also be named "untitled".
          if (filmRef.current === initialFilm) return;
          void fetchFilm(activeId)
            .then((remote) => {
              if (remote) {
                deliver(remote.rev, remote.order, parseFilm(remote.film));
                if (isMounted) onAuxState?.({ reelFilm: remote.reelFilm, longOwnVoice: remote.longOwnVoice });
              }
              if (isMounted) retryFailedSave();
            })
            .catch((error) => {
              if (isMounted) console.warn(`[Studio] Could not refresh ${activeId} after reconnecting`, error);
            });
        });

        es.addEventListener("film_updated", (event) => {
          if (!isMounted) return;
          try {
            const data = JSON.parse(event.data);
            if (data.filmId === activeId && data.film) {
              deliver(typeof data.rev === "string" ? data.rev : null, typeof data.order === "number" ? data.order : 0, parseFilm(data.film));
            }
          } catch (err) {
            console.warn("[useFilmProject] Error parsing live film update:", err);
          }
        });

        es.onerror = () => {
          if (!isMounted) return;
          es.close();
          reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
        };
      } catch (error) {
        console.warn("[Studio] Could not open the live film stream", error);
        reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
      }
    };

    connect();

    return () => {
      isMounted = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (eventSource) eventSource.close();
    };
  }, [dispatchSync, filmId, filmRef, initialFilm, onAuxState, retryFailedSave]);
}
