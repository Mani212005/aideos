/**
 * File Description: Connect timeline pointer gestures, snapping and edge scrolling to the drag machine.
 * Inputs and outputs: timeline state, hit testing and edit actions -> drag state and pointer handlers.
 * Used by: editor/src/components/TimelineEditor.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Clip } from "../../../../src/dl/layeredSchema";
import { isSoundtrackClipId } from "../../../../src/dl/convertFilm";
import { clipEndSec } from "../../../../backend/timeline/layer_engine";
import {
  IDLE_DRAG,
  autoScrollVelocity,
  beginDrag,
  cancelDrag,
  endDrag,
  updateDrag,
  type DragState,
} from "../../../../backend/timeline/drag_machine";
import {
  calculateClipSnap,
  calculateStickySnap,
  collectSnapTargets,
  type SnapTarget,
} from "../../../../backend/timeline/snap";
import type { TimelineEditorProps, TimelineTool } from "../TimelineEditor";
import type { ClipPointerMode } from "./ClipBody";

/** Snap threshold in screen pixels, so snapping feels identical at every zoom level. */
const SNAP_TOLERANCE_PX = 10;

/** Subtitle cues are derived from the caption track, so the timeline never moves, trims or splits them. A click still selects one. */
export function isDraggable(clip: Clip): boolean {
  return clip.kind !== "subtitle";
}

interface TimelineDragOptions extends Pick<
  TimelineEditorProps,
  "api" | "selectedClipIds" | "onSelectionChange" | "onSeekFrame" | "onReject"
> {
  scrollRef: RefObject<HTMLDivElement | null>;
  laneStackRef: RefObject<HTMLDivElement | null>;
  timeFromClientX: (clientX: number) => number;
  laneFromClientY: (clientY: number) => string | null;
  fps: number;
  playheadSec: number;
  timelineSec: number;
  pxPerSec: number;
  tool: TimelineTool;
  readOnly: boolean;
  snapEnabled: boolean;
  rippleEnabled: boolean;
  selection: ReadonlySet<string>;
  clipById: ReadonlyMap<string, Clip>;
}

/** Keep the latest gesture available to window listeners between renders. */
export function useTimelineDrag({
  api,
  scrollRef,
  laneStackRef,
  timeFromClientX,
  laneFromClientY,
  fps,
  playheadSec,
  timelineSec,
  pxPerSec,
  tool,
  readOnly,
  snapEnabled,
  rippleEnabled,
  selectedClipIds,
  selection,
  clipById,
  onSelectionChange,
  onSeekFrame,
  onReject,
}: TimelineDragOptions) {
  const dragRef = useRef<DragState>(IDLE_DRAG);
  const autoScrollRef = useRef<number | null>(null);
  const [drag, setDrag] = useState<DragState>(IDLE_DRAG);

  const snapTargets = useMemo(() => {
    if (drag.mode === "idle") return [] as SnapTarget[];
    return collectSnapTargets(
      api.layered,
      playheadSec,
      timelineSec,
      drag.clipIds,
      pxPerSec,
    );
  }, [
    api.layered,
    drag.mode,
    drag.clipIds,
    playheadSec,
    timelineSec,
    pxPerSec,
  ]);

  /** Stop any running auto-scroll loop. */
  const stopAutoScroll = useCallback(() => {
    if (autoScrollRef.current !== null) {
      cancelAnimationFrame(autoScrollRef.current);
      autoScrollRef.current = null;
    }
  }, []);

  /** Creep the timeline horizontally while a drag sits near the viewport edge. */
  const runAutoScroll = useCallback(() => {
    stopAutoScroll();
    /** One auto-scroll frame, re-queued while the pointer stays inside an edge zone. */
    const step = () => {
      const node = scrollRef.current;
      const state = dragRef.current;
      if (!node || state.mode === "idle") {
        autoScrollRef.current = null;
        return;
      }
      const rect = node.getBoundingClientRect();
      const velocity = autoScrollVelocity(
        state.pointerX,
        rect.left,
        rect.right,
      );
      if (velocity !== 0) node.scrollLeft += velocity;
      autoScrollRef.current = requestAnimationFrame(step);
    };
    autoScrollRef.current = requestAnimationFrame(step);
  }, [scrollRef, stopAutoScroll]);

  /** Push a new drag state into both the ref (for rAF loops) and React state (for rendering). */
  const setDragState = useCallback((next: DragState) => {
    dragRef.current = next;
    setDrag(next);
  }, []);

  /** Open a gesture on a clip: move it, or trim either of its edges. */
  const handleClipPointerDown = useCallback(
    (e: React.PointerEvent, clip: Clip, mode: ClipPointerMode) => {
      if (readOnly) return;
      if (!isDraggable(clip)) {
        // A caption word cannot be dragged, but a click selects it and moves the playhead to it, so its text can be edited in the inspector.
        e.preventDefault();
        e.stopPropagation();
        onSelectionChange([clip.id]);
        onSeekFrame(Math.round(clip.position * fps));
        return;
      }
      const lane = api.layered.layers.find((l) => l.id === clip.layerId);
      if (lane?.locked) {
        onReject(
          `Lane "${lane.label}" is locked. Unlock it to edit its clips.`,
        );
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      if (tool === "razor") {
        if (isSoundtrackClipId(clip.id)) {
          onReject("Soundtrack clips cannot be split; swap the track or move the effect instead.");
          return;
        }
        const at = timeFromClientX(e.clientX);
        api.splitClip(clip.id, at);
        return;
      }

      // Find associated audio/video partner
      const partner = clip.linkedClipId
        ? api.layered.clips.find((c) => c.id === clip.linkedClipId)
        : undefined;

      const additive = e.shiftKey || e.metaKey || e.ctrlKey;
      let nextSelection: string[];
      if (additive) {
        if (selection.has(clip.id)) {
          const toRemove = new Set([clip.id, ...(partner ? [partner.id] : [])]);
          nextSelection = selectedClipIds.filter((id) => !toRemove.has(id));
        } else {
          nextSelection = [
            ...selectedClipIds,
            clip.id,
            ...(partner && !selectedClipIds.includes(partner.id) ? [partner.id] : []),
          ];
        }
      } else {
        nextSelection = partner ? [clip.id, partner.id] : [clip.id];
      }
      onSelectionChange(nextSelection);
      // Choosing a scene shows it; a playhead that is already inside it stays where it is.
      if (clip.kind === "animation" && !additive && (playheadSec < clip.position || playheadSec >= clipEndSec(clip))) {
        onSeekFrame(Math.round(clip.position * fps));
      }

      const participants =
        mode === "move"
          ? nextSelection
              .map((id) => clipById.get(id))
              .filter((c): c is Clip => Boolean(c) && isDraggable(c!))
          : partner && isDraggable(partner)
            ? [clip, partner]
            : [clip];

      setDragState(
        beginDrag({
          mode,
          pointerX: e.clientX,
          pointerY: e.clientY,
          timeSec: timeFromClientX(e.clientX),
          clip,
          selection: participants,
          snapEnabled: snapEnabled && !e.altKey,
        }),
      );
      runAutoScroll();
    },
    [
      api,
      clipById,
      fps,
      onReject,
      onSeekFrame,
      onSelectionChange,
      playheadSec,
      readOnly,
      runAutoScroll,
      selectedClipIds,
      selection,
      setDragState,
      snapEnabled,
      timeFromClientX,
      tool,
    ],
  );

  /** Lane ids whose rows intersect a vertical client-coordinate band, used by marquee select. */
  const lanesBetweenClientY = useCallback(
    (y1: number, y2: number): string[] => {
      const stack = laneStackRef.current;
      if (!stack) return [];
      const top = Math.min(y1, y2);
      const bottom = Math.max(y1, y2);
      return Array.from(stack.querySelectorAll<HTMLElement>("[data-lane-id]"))
        .filter((row) => {
          const rect = row.getBoundingClientRect();
          return rect.bottom >= top && rect.top <= bottom;
        })
        .map((row) => row.dataset.laneId ?? "")
        .filter(Boolean);
    },
    [laneStackRef],
  );

  /**
   * Open a gesture on empty timeline space: Shift-drag rubber-bands a selection, a plain press
   * scrubs the playhead the way the ruler does.
   */
  const handleSurfacePointerDown = useCallback(
    (e: React.PointerEvent, clearSelection = true) => {
      if (e.button !== 0) return;
      const at = timeFromClientX(e.clientX);

      if (e.shiftKey) {
        e.preventDefault();
        setDragState(
          beginDrag({
            mode: "marquee",
            pointerX: e.clientX,
            pointerY: e.clientY,
            timeSec: at,
            snapEnabled: false,
          }),
        );
        return;
      }

      // Scrubbing on the ruler keeps the current selection: only pressing empty lane space clears
      // it, which is what makes "select a clip, park the playhead in it, split" work.
      if (clearSelection) onSelectionChange([]);
      onSeekFrame(Math.round(at * fps));
      setDragState(
        beginDrag({
          mode: "scrub",
          pointerX: e.clientX,
          pointerY: e.clientY,
          timeSec: at,
          snapEnabled: snapEnabled && !e.altKey,
        }),
      );
    },
    [
      fps,
      onSeekFrame,
      onSelectionChange,
      setDragState,
      snapEnabled,
      timeFromClientX,
    ],
  );

  // Global pointer handling. The listeners are always attached rather than being wired up once a
  // drag starts: attaching them lazily leaves a window between pointerdown and the next render in
  // which a fast release would be missed and the gesture would stick. They no-op while idle.
  useEffect(() => {
    /** Advance the gesture with the latest pointer sample, applying snapping where relevant. */
    const onMove = (e: PointerEvent) => {
      const state = dragRef.current;
      if (state.mode === "idle") return;
      const timeSec = timeFromClientX(e.clientX);
      const snapActive = snapEnabled && !e.altKey;

      let snapped: { timeSec: number; target: SnapTarget | null } | null = null;
      if (snapActive) {
        // A move snaps the clip position, so the drag machine can use that result directly.
        const moveClipId = state.mode === "move" ? state.primaryClipId : null;
        const origin = moveClipId ? state.originById[moveClipId] : undefined;
        const res = moveClipId
          ? calculateClipSnap(
              timeSec - state.grabOffsetSec,
              origin ? origin.end - origin.start : 0,
              snapTargets,
              pxPerSec,
              state.snapTarget,
              SNAP_TOLERANCE_PX,
            )
          : calculateStickySnap(timeSec, snapTargets, pxPerSec, state.snapTarget, SNAP_TOLERANCE_PX);
        snapped = { timeSec: res.snappedTimeSec, target: res.activeSnap };
      }

      setDragState(
        updateDrag(state, {
          pointerX: e.clientX,
          pointerY: e.clientY,
          timeSec,
          layerId:
            state.mode === "move" ? laneFromClientY(e.clientY) : undefined,
          snapEnabled: snapActive,
          snapped,
        }),
      );

      if (dragRef.current.mode === "scrub") {
        onSeekFrame(Math.round(dragRef.current.candidateSec * fps));
      }
    };

    /** Close the gesture and commit exactly one transaction for it. */
    const onUp = () => {
      if (dragRef.current.mode === "idle") return;
      stopAutoScroll();
      const { next, commit } = endDrag(dragRef.current);
      setDragState(next);
      if (!commit || !commit.hasMoved) return;

      if (commit.mode === "scrub") return;

      if (commit.mode === "marquee") {
        const box = commit.marquee;
        if (!box) return;
        const fromSec = Math.min(
          timeFromClientX(box.x1),
          timeFromClientX(box.x2),
        );
        const toSec = Math.max(
          timeFromClientX(box.x1),
          timeFromClientX(box.x2),
        );
        const laneIds = new Set(lanesBetweenClientY(box.y1, box.y2));
        const picked = api.layered.clips
          .filter(
            (c) =>
              laneIds.has(c.layerId) &&
              isDraggable(c) &&
              c.position < toSec &&
              clipEndSec(c) > fromSec,
          )
          .map((c) => c.id);
        onSelectionChange(picked);
        return;
      }

      const primaryId = commit.primaryClipId;
      if (!primaryId) return;
      const origin = commit.originById[primaryId];
      if (!origin) return;

      if (commit.mode === "move") {
        const laneChanged =
          commit.targetLayerId && commit.targetLayerId !== commit.originLayerId;
        if (commit.clipIds.length > 1 && !laneChanged) {
          api.moveClips(commit.clipIds, commit.candidateSec - origin.position);
        } else {
          api.moveClip(
            primaryId,
            commit.candidateSec,
            commit.targetLayerId ?? undefined,
          );
        }
        return;
      }

      if (commit.mode === "trim-start") {
        api.trimClip(primaryId, "left", commit.candidateSec - origin.position, rippleEnabled);
        return;
      }

      if (commit.mode === "trim-end") {
        const originEnd = origin.position + (origin.end - origin.start);
        api.trimClip(primaryId, "right", commit.candidateSec - originEnd, rippleEnabled);
      }
    };

    /** Abandon the gesture and leave the film exactly as it was. */
    const onCancel = () => {
      if (dragRef.current.mode === "idle") return;
      stopAutoScroll();
      setDragState(cancelDrag(dragRef.current).next);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dragRef.current.mode !== "idle") {
        e.preventDefault();
        onCancel();
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [
    api,
    drag.mode,
    fps,
    laneFromClientY,
    lanesBetweenClientY,
    onSelectionChange,
    onSeekFrame,
    pxPerSec,
    rippleEnabled,
    setDragState,
    snapEnabled,
    snapTargets,
    stopAutoScroll,
    timeFromClientX,
  ]);

  useEffect(() => stopAutoScroll, [stopAutoScroll]);

  return { drag, handleClipPointerDown, handleSurfacePointerDown };
}
