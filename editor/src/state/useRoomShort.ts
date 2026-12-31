/**
 * File Description: Whether this Mac lacks room to finish a film, asked again and again so the warning goes once space is free.
 * Inputs and outputs: whether to ask -> the Studio's sentence, or null.
 * Used by: editor/src/components/shell/StartBox.tsx, editor/src/components/film/FilmProcessingScreen.tsx.
 */

import { useEffect, useState } from "react";
import { ask } from "./ask";

const ASK_AGAIN_MS = 10_000;

export function useRoomShort(): string | null {
  const [short, setShort] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      // A Studio that cannot be reached says so elsewhere; this warning only stands while it can be told.
      void ask<{ short?: string | null }>("/api/room").then((body) => live && setShort(body.short ?? null), () => live && setShort(null));
    };
    read();
    const timer = window.setInterval(read, ASK_AGAIN_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  return short;
}
