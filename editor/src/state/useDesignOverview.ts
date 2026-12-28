/**
 * File Description: Loads a film's design overview from the dev server (/api/design/:id) - who
 * designed it, the idea, the look plan, the artwork, motion by shot and why each shot got its visual.
 * Inputs and outputs: film id and revision -> fetched DesignOverview state with refresh/error.
 * Used by: editor/src/components/DesignView.tsx.
 */

import { useCallback, useEffect, useState } from "react";
import type { DesignOverview } from "../../../backend/designSpec/shotTools";
import { designOverview } from "./panelRequests";

/** The overview for a film, refetched whenever `revision` changes. */
export function useDesignOverview(filmId: string, revision: unknown) {
  const [overview, setOverview] = useState<DesignOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    // One controller per request: a newer film or revision (or leaving the screen) cancels the one still in flight.
    const controller = new AbortController();
    designOverview<{ overview: DesignOverview }>(filmId, controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return;
        setOverview(body.overview);
        setError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => controller.abort();
  }, [filmId, revision, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { overview, error, refresh };
}
