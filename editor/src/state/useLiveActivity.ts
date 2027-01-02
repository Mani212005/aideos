/**
 * File Description: Subscribes to live thinking and command activity for the open film over the shared /api/events SSE stream, seeded from GET /api/films/:film/activity on open and reconnect.
 * Inputs and outputs: filmId (or null) -> FilmLiveActivity snapshot kept up to date in real time.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import { useEffect, useState } from "react";
import type { FilmLiveActivity } from "../../../backend/agentBridge/liveActivityTypes";
import { ask } from "./ask";
import { subscribeLiveEvent } from "./liveEvents";

/** Keeps the live thinking and command feed of the open film fresh. */
export function useLiveActivity(filmId: string | null): FilmLiveActivity | null {
  const [activity, setActivity] = useState<FilmLiveActivity | null>(null);

  useEffect(() => {
    if (!filmId) return;
    let live = true;
    let seq = 0;

    const readNow = () => {
      const mySeq = ++seq;
      void ask<FilmLiveActivity>(`/api/films/${encodeURIComponent(filmId)}/activity`)
        .then((snap) => {
          if (live && mySeq === seq) setActivity(snap);
        })
        .catch(() => {
          // Transient offline state while Studio restarts; reconnected event refreshes once it returns.
        });
    };

    const offEvent = subscribeLiveEvent("live_activity", (raw) => {
      if (!live) return;
      try {
        const snap = JSON.parse(raw) as FilmLiveActivity;
        if (snap.filmId === filmId) {
          seq += 1;
          setActivity(snap);
        }
      } catch {
        // Ignore malformed frame.
      }
    });

    const offReconnect = subscribeLiveEvent("reconnected", () => {
      if (live) readNow();
    });

    readNow();
    return () => {
      live = false;
      offEvent();
      offReconnect();
    };
  }, [filmId]);

  return activity && activity.filmId === filmId ? activity : null;
}
