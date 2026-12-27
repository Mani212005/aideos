/**
 * File Description: How long something takes already, for the owner to see while it goes on.
 * Inputs and outputs: when it began and whether it still runs -> the seconds since, counting each second.
 * Used by: editor/src/components/CleaningSteps.tsx, editor/src/components/chat/FilmChat.tsx, editor/src/components/team/TeamCard.tsx.
 */

import { useEffect, useState } from "react";

/** Seconds since an ISO time, counting while `running`. */
export function useElapsed(since: string | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, since]);
  return since ? Math.max(0, (now - Date.parse(since)) / 1000) : 0;
}
