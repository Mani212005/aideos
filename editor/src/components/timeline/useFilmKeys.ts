/**
 * File Description: The keys of the film page while the calm timeline is shown: Space plays, Shift with Space marks a part while the film runs and Space ends it, C comments on this moment, the arrows move, Shift with an arrow chooses word by word, Command or Control with Enter sends the waiting comments. Typing in a field never triggers them.
 * Inputs and outputs: the film's comments and playhead -> the keys, from the moment the page shows the timeline until it goes.
 * Used by: editor/src/components/timeline/CalmTimeline.tsx.
 */

import { useEffect, useRef } from "react";
import type { FilmComments } from "../../state/useFilmComments";

/** How far one press of an arrow moves (seconds). */
const STEP_SEC = 0.2;

interface FilmKeys {
  /** Null where no comments can be made. */
  comments: FilmComments | null;
  /** True while a full-workspace overlay (Test Swim or Settings) covers the film. */
  disabled?: boolean;
  atSec: number;
  totalSec: number;
  onSeek: (sec: number) => void;
  onTogglePlay: () => void;
  onPause: () => void;
}

// True when the press belongs to a field, a control of its own, or an open window.
function isTaken(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement | null;
  if (!target?.closest) return false;
  if (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="separator"], [data-caption-object]')) return true;
  // A button that was reached with the keys is pressed with the keys; one that was clicked does not keep Space from the film.
  return (event.key === " " || event.key === "Enter") && target.matches("button:focus-visible, a:focus-visible, [role=button]:focus-visible");
}

/** Puts the keys of the film to work. */
export function useFilmKeys(keys: FilmKeys): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    /** Does what a key asks for; true when it was used, "typed" when it goes on into a field. */
    const answer = (event: KeyboardEvent): boolean | "typed" => {
      const { comments, disabled, atSec, totalSec, onSeek, onTogglePlay, onPause } = latest.current;
      if (disabled) return false;
      if (comments?.marking && (event.key === " " || event.key === "Enter")) return comments.stopMarking(), true;
      if (event.defaultPrevented || isTaken(event)) return false;
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        const send = document.querySelector<HTMLFormElement>('[data-testid="film-chat"] form');
        if (!send || !comments?.waiting.length) return false;
        send.requestSubmit();
        return true;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return false;
      switch (event.key) {
        case " ":
          if (event.shiftKey && comments) comments.startMarking();
          else {
            if (comments?.draft && !comments.draft.text.trim()) comments.cancel();
            onTogglePlay();
          }
          return true;
        case "Escape":
          if (comments?.draft) comments.cancel();
          else if (comments?.opened) comments.close();
          else return false;
          return true;
        case "ArrowLeft":
        case "ArrowRight": {
          const direction = event.key === "ArrowRight" ? 1 : -1;
          onPause();
          if (event.shiftKey && comments) comments.grow(direction);
          else {
            if (comments?.draft && !comments.draft.text.trim()) comments.cancel();
            onSeek(Math.max(0, Math.min(totalSec, atSec + direction * STEP_SEC)));
          }
          return true;
        }
        case "Home":
          onSeek(0);
          return true;
        case "End":
          onSeek(totalSec);
          return true;
      }
      // With a card open, writing goes into it.
      const field = comments?.draft && document.querySelector<HTMLTextAreaElement>('[data-testid="comment-field"]');
      if (field && (event.key === "Enter" || event.key.length === 1)) {
        field.focus({ preventScroll: true });
        return event.key === "Enter" || "typed";
      }
      if (event.key.toLowerCase() === "c" && comments) return comments.onMoment(), true;
      return false;
    };
    const press = (event: KeyboardEvent) => {
      const used = answer(event);
      if (!used) return;
      if (used !== "typed") event.preventDefault();
      event.stopImmediatePropagation();
    };
    // Before the page's other keys: a digit typed into an open card must not leave the film.
    window.addEventListener("keydown", press, true);
    return () => window.removeEventListener("keydown", press, true);
  }, []);
}
