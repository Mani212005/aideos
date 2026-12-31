/**
 * File Description: Which tab of the Script page is open, for the chat to say, and the request to show another one: when the agent writes or takes back a script while the owner is on the page, or when they ask to open it.
 * Inputs and outputs: the open film's chat messages and whether the Script page is open -> the open tab, the tab to show, and how to ask for one.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../../../backend/studioChat/types";
import type { ScriptShape } from "../components/paper/usePaperScripts";

/** The tab the Script page should show and read again. A new object asks again. */
export interface ShownScript {
  shape: ScriptShape;
}

/** Keeps the open tab of the Script page and follows the scripts the chat writes. */
export function useShownScript(filmId: string, messages: ChatMessage[], onScriptPage: boolean) {
  const [tab, setTab] = useState<ScriptShape>("long");
  const [wanted, setWanted] = useState<ShownScript | null>(null);
  // The script changes already known, so that only a new one, or a new Undo, moves the page.
  const known = useRef<{ filmId: string; changes: Set<string> } | null>(null);

  useEffect(() => {
    const written = messages.flatMap(({ id, change }) => (change?.script ? [{ key: `${id}:${change.undone === true}`, shape: change.scriptParts?.includes("short") ? "reel" as const : "long" as const }] : []));
    const before = known.current?.filmId === filmId ? known.current.changes : null;
    if (!before && !messages.length) return;
    known.current = { filmId, changes: new Set(written.map(({ key }) => key)) };
    const fresh = before ? written.filter(({ key }) => !before.has(key)).pop() : undefined;
    if (fresh && onScriptPage) setWanted({ shape: fresh.shape });
  }, [filmId, messages, onScriptPage]);

  const show = useCallback((shape: ScriptShape) => setWanted({ shape }), []);
  const shown = useCallback(() => setWanted(null), []);
  return { tab, setTab, wanted, show, shown };
}
