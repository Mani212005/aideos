/**
 * File Description: Reports whether a film uses the Cinema renderer in a given format by checking its own manifest metadata and probing `/api/cinema/project`.
 * Inputs and outputs: film and format -> boolean indicating whether Cinema controls should be shown.
 * Used by: editor/src/screens/EditStage.tsx, editor/src/screens/LookStage.tsx.
 */

import { useEffect, useState } from "react";
import type { Film } from "../../../src/dl/schema";
import { filmDirection } from "../../../src/dl/productionControls";

/** Returns true when a film is a Cinema film or has a Cinema manifest on disk for the given format. */
export function useIsCinemaFilm(film: Film, format: "long" | "reel"): boolean {
  const [cinemaAvailable, setCinemaAvailable] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    fetch(`/api/cinema/project?slug=${encodeURIComponent(film.id)}&format=${format}`, { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { available?: boolean } | null) => {
        if (!abort.signal.aborted) setCinemaAvailable(Boolean(data?.available));
      })
      .catch(() => {
        if (!abort.signal.aborted) setCinemaAvailable(false);
      });
    return () => abort.abort();
  }, [film.id, format]);

  return cinemaAvailable || filmDirection(film) === "cinema" || Boolean(film.cinema?.manifest || film.cinema?.reelManifest);
}
