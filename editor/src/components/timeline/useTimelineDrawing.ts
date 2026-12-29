/**
 * File Description: Track the timeline viewport and calculate the previews drawn over its lanes.
 * Inputs and outputs: scroll container, time scale, clips and drag state -> visible range and preview geometry.
 * Used by: editor/src/components/TimelineEditor.tsx.
 */

import { useEffect, useMemo, useState, type RefObject } from "react";
import type { Clip } from "../../../../src/dl/layeredSchema";
import type { DragState } from "../../../../backend/timeline/drag_machine";
import { MIN_CLIP_DURATION, minClipDuration } from "../../../../backend/timeline/layer_engine";

interface TimelineDrawingOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  timelineSec: number;
  pxPerSec: number;
  drag: DragState;
  clipById: ReadonlyMap<string, Clip>;
}

/** Keep the lane headers, visible clips and gesture previews aligned with the scroll position. */
export function useTimelineDrawing({
  scrollRef,
  timelineSec,
  pxPerSec,
  drag,
  clipById,
}: TimelineDrawingOptions) {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState({ left: 0, width: 1200 });

  // Track the horizontal viewport so only clips in view are rendered.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    /** Cache the scroll offsets and viewport width used for virtualisation and auto-scroll. */
    const sync = () => {
      setScrollTop(node.scrollTop);
      setViewport({ left: node.scrollLeft, width: node.clientWidth });
    };
    sync();
    node.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => {
      node.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [scrollRef]);

  const contentWidth = Math.max(viewport.width, timelineSec * pxPerSec);
  const visibleFromSec = viewport.left / pxPerSec - 2;
  const visibleToSec = (viewport.left + viewport.width) / pxPerSec + 2;

  const dragGhost = useMemo(() => {
    if (drag.mode !== "move" || !drag.hasMoved || !drag.primaryClipId)
      return null;
    const clip = clipById.get(drag.primaryClipId);
    if (!clip) return null;
    return {
      clip,
      laneId: drag.targetLayerId ?? clip.layerId,
      positionSec: drag.candidateSec,
    };
  }, [clipById, drag]);

  const trimPreview = useMemo(() => {
    if (
      (drag.mode !== "trim-start" && drag.mode !== "trim-end") ||
      !drag.hasMoved ||
      !drag.primaryClipId
    )
      return null;
    const origin = drag.originById[drag.primaryClipId];
    if (!origin) return null;
    const clip = clipById.get(drag.primaryClipId);
    const minDur = clip ? minClipDuration(clip) : MIN_CLIP_DURATION;
    const originDur = origin.end - origin.start;
    if (drag.mode === "trim-start") {
      const start = Math.min(
        drag.candidateSec,
        origin.position + originDur - minDur,
      );
      return {
        laneId: origin.layerId,
        startSec: Math.max(0, start),
        endSec: origin.position + originDur,
      };
    }
    const end = Math.max(drag.candidateSec, origin.position + minDur);
    return { laneId: origin.layerId, startSec: origin.position, endSec: end };
  }, [clipById, drag]);

  const dropLaneId = drag.mode === "move" && drag.hasMoved ? drag.targetLayerId : null;

  return { scrollTop, contentWidth, visibleFromSec, visibleToSec, dragGhost, trimPreview, dropLaneId };
}
