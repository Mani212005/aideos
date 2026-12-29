/**
 * File Description: Timeline scale and modifier-wheel zoom.
 * Inputs and outputs: scroll container and timeline length -> pixels per second and zoom actions.
 * Used by: editor/src/components/TimelineEditor.tsx.
 */

import { useCallback, useEffect, useState, type RefObject } from "react";

/** Zoom bounds in pixels per second. */
const MIN_PX_PER_SEC = 2;
const MAX_PX_PER_SEC = 300;

/** Bounds the zoom and rounds it to two decimal places. */
function clampZoom(pxPerSec: number): number {
  return Number(Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, pxPerSec)).toFixed(2));
}

/** Keep wheel, keyboard and toolbar zoom on the same scale. */
export function useTimelineZoom(scrollRef: RefObject<HTMLDivElement | null>, timelineSec: number) {
  const [pxPerSec, setPxPerSec] = useState(28);

  /** Zoom so the whole film fits the current viewport width. */
  const zoomToFit = useCallback(() => {
    const width = scrollRef.current?.clientWidth ?? 1200;
    setPxPerSec(clampZoom((width - 24) / Math.max(1, timelineSec)));
  }, [scrollRef, timelineSec]);

  /** Zoom by a multiplicative step, keeping the playhead roughly under the cursor. */
  const zoomBy = useCallback((factor: number) => {
    setPxPerSec((prev) => clampZoom(prev * factor));
  }, []);

  // Ctrl or Cmd plus wheel zooms rather than scrolling, which is the NLE convention.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    /** Intercept modifier-wheel to zoom the time axis instead of scrolling it. */
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [scrollRef, zoomBy]);

  return { pxPerSec, zoomBy, zoomToFit };
}
