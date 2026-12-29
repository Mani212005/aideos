/**
 * File Description: Media drops from the asset bin onto the timeline.
 * Inputs and outputs: pointer hit testing and timeline API -> drop hints and drag event handlers.
 * Used by: editor/src/components/TimelineEditor.tsx.
 */

import { useCallback, useState, type DragEvent } from "react";
import type { LayeredTimelineApi } from "../../state/useLayeredTimeline";

interface TimelineDropOptions {
  api: LayeredTimelineApi;
  laneFromClientY: (clientY: number) => string | null;
  timeFromClientX: (clientX: number) => number;
  onReject: (message: string) => void;
}

/** Show where the asset will land and import it on release. */
export function useTimelineDrop({ api, laneFromClientY, timeFromClientX, onReject }: TimelineDropOptions) {
  const [dropHintSec, setDropHintSec] = useState<number | null>(null);
  const [dropHintLaneId, setDropHintLaneId] = useState<string | null>(null);

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDropHintSec(timeFromClientX(e.clientX));
    setDropHintLaneId(laneFromClientY(e.clientY));
  };

  const clearDropHint = useCallback(() => {
    setDropHintSec(null);
    setDropHintLaneId(null);
  }, []);

  /** Accept a media asset dropped from the asset bin onto a specific lane at a specific time. */
  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      clearDropHint();
      try {
        const raw = e.dataTransfer.getData("application/json");
        if (!raw) return;
        const asset = JSON.parse(raw) as {
          filename?: string;
          src?: string;
          type?: "video" | "audio" | "image";
          duration?: number;
          width?: number;
          height?: number;
        };
        if (!asset.src || !asset.type) return;
        const at = timeFromClientX(e.clientX);
        const laneId = laneFromClientY(e.clientY) ?? undefined;
        api.importAsset(
          {
            filename: asset.filename ?? "asset",
            src: asset.src,
            type: asset.type,
            duration: asset.duration && asset.duration > 0 ? asset.duration : 5,
            width: asset.width,
            height: asset.height,
          },
          at,
          laneId,
        );
      } catch (err) {
        onReject(
          `Could not add that asset: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    [api, clearDropHint, laneFromClientY, onReject, timeFromClientX],
  );

  return { dropHintSec, dropHintLaneId, handleDragOver, clearDropHint, handleDrop };
}
