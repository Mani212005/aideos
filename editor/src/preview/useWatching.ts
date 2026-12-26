/**
 * File Description: "Just watch" and full screen for the film: the same picture, playing on, with everything else out of the way. Escape or the button goes back.
 * Inputs and outputs: the element that holds the film and its controls -> whether it fills the window or the screen, and the two switches.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useCallback, useEffect, useState } from "react";

/** Lets the film fill the window (`watch`) or the whole screen (`fullScreen`). */
export function useWatching(host: HTMLElement | null) {
  const [watch, setWatch] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);

  useEffect(() => {
    const follow = () => setFullScreen(host !== null && document.fullscreenElement === host);
    document.addEventListener("fullscreenchange", follow);
    return () => document.removeEventListener("fullscreenchange", follow);
  }, [host]);

  // The browser itself leaves the full screen on Escape and does not report the key.
  useEffect(() => {
    if (!watch) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setWatch(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [watch]);

  const toggleFullScreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    // A browser that refuses the full screen still gives the whole window.
    else host?.requestFullscreen().catch(() => setWatch(true));
  }, [host]);

  return { watching: watch || fullScreen, fullScreen, setWatch, toggleFullScreen };
}
