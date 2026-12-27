/**
 * File Description: How the space of the film page is shared between the film and the timeline: the dragged split, whether the timeline is folded and whether it is the full one to edit by hand, remembered in this browser.
 * Inputs and outputs: the format on screen and the element both sit in -> the timeline's height, its fold, and the handlers of the split.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Format } from "../formats";

const HEIGHT_KEY = "aideos_timeline_height";
const foldedKey = (format: Format) => `aideos_timeline_folded_${format}`;
/** The least the timeline keeps: its bar and one lane (px). */
const MIN_TIMELINE_PX = 160;
/** The least the film keeps (px). */
const MIN_FILM_PX = 240;
/** Its height until the owner drags the split: a third of a small window, and no more than its four rows need. */
const DEFAULT_TIMELINE = "min(264px, 36%)";
const BY_HAND_KEY = "aideos_timeline_by_hand";
/** One press of an arrow key on the split (px). */
const KEY_STEP_PX = 24;

// Reads a remembered value; without storage nothing is remembered.
function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Remembers a value. */
function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The choice still holds until the page is closed.
  }
}

// Whether the timeline is folded for a format.
function isFolded(format: Format): boolean {
  return remembered(foldedKey(format)) === "1";
}

// The timeline's height on screen, measured from the split above it.
function heightNow(split: Element): number {
  return split.nextElementSibling?.getBoundingClientRect().height ?? MIN_TIMELINE_PX;
}

/** The timeline's share of the film page. `area` holds the film, the split and the timeline. */
export function useTimelinePane(format: Format, area: RefObject<HTMLElement | null>) {
  const [wanted, setWanted] = useState(() => Number(remembered(HEIGHT_KEY)) || null);
  const [folded, setFoldedState] = useState(() => isFolded(format));
  const [byHand, setByHandState] = useState(() => remembered(BY_HAND_KEY) === "1");
  const [resizing, setResizing] = useState(false);
  useEffect(() => setFoldedState(isFolded(format)), [format]);

  /** Folds or opens the timeline for this format. */
  const setFolded = useCallback((next: boolean) => {
    setFoldedState(next);
    remember(foldedKey(format), next ? "1" : "0");
  }, [format]);

  /** Shows the full timeline, or the calm one again. */
  const setByHand = useCallback((next: boolean) => {
    setByHandState(next);
    remember(BY_HAND_KEY, next ? "1" : "0");
  }, []);

  /** Sets the height within what leaves room for the film. */
  const setHeight = useCallback((next: number) => {
    const room = area.current?.getBoundingClientRect().height ?? Infinity;
    const height = Math.round(Math.max(MIN_TIMELINE_PX, Math.min(room - MIN_FILM_PX, next)));
    setWanted(height);
    remember(HEIGHT_KEY, String(height));
  }, [area]);

  // Where the pointer took hold of the split, so the split never jumps to the pointer.
  const grip = useRef(0);
  useEffect(() => {
    if (!resizing) return;
    /** Follows the pointer. */
    const move = (event: PointerEvent) => {
      const bottom = area.current?.getBoundingClientRect().bottom;
      if (bottom !== undefined) setHeight(bottom - event.clientY + grip.current);
    };
    /** Ends the drag, however the pointer is released. */
    const end = () => setResizing(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [area, resizing, setHeight]);

  return {
    /** The CSS height: a height remembered from a larger window still leaves the film its room. */
    height: `max(${MIN_TIMELINE_PX}px, min(${wanted === null ? DEFAULT_TIMELINE : `${wanted}px`}, 100% - ${MIN_FILM_PX}px))`,
    folded,
    setFolded,
    /** True while the full timeline is shown. */
    byHand,
    setByHand,
    resizing,
    /** Takes hold of the split. */
    onGrab: (event: React.PointerEvent) => {
      event.preventDefault();
      const bottom = area.current?.getBoundingClientRect().bottom ?? 0;
      grip.current = heightNow(event.currentTarget) - (bottom - event.clientY);
      setResizing(true);
    },
    /** Moves the split with the arrow keys. */
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      event.stopPropagation();
      setHeight(heightNow(event.currentTarget) + (event.key === "ArrowUp" ? KEY_STEP_PX : -KEY_STEP_PX));
    },
  };
}
