/**
 * File Description: Aideos multi-lane timeline and trimmer.
 * Renders the real layer model (one row per layer, ordered by z-index) and drives every edit
 * through the layer engine so the preview, the export and the timeline always agree. Supports
 * pointer-event gestures with a ghost preview, live snap guides
 * measured in screen pixels, cross-lane drops, multi-select drags that preserve relative offsets,
 * trim handles that stay grabbable on short clips, edge auto-scroll, Escape to cancel, and one
 * undoable transaction per gesture. Clips outside the visible time window are not rendered, so a
 * film with thousands of subtitle cues stays responsive.
 * Inputs and outputs: LayeredFilm state, playhead position, and clip operations -> multi-track NLE timeline editor.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { DEFAULT_FPS } from "../../../src/dl/defaults";
import { useStudioReadOnly } from "../state/studioAccess";

import library from "../../../audio/library.json";
import React, {
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeftRight,
  ChevronsLeftRight,
  Layers,
  Lock,
  Magnet,
  PanelBottomClose,
  Maximize2,
  Pause,
  Play,
  Plus,
  Scissors,
  SkipBack,
  SkipForward,
  Trash2,
  Unlink,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { Film } from "../../../src/dl/schema";
import type { Clip } from "../../../src/dl/layeredSchema";
import { isSoundtrackClipId } from "../../../src/dl/convertFilm";
import {
  clipDuration,
  clipEndSec,
} from "../../../backend/timeline/layer_engine";
import type { LayeredTimelineApi } from "../state/useLayeredTimeline";
import { sceneName } from "../utils/sceneName";
import {
  Badge,
  Button,
  KeyHint,
  Toolbar,
  ToolbarDivider,
  ToolbarGroup,
  cn,
} from "./ui";
import { ClipBody } from "./timeline/ClipBody";
import { isDraggable, useTimelineDrag } from "./timeline/useTimelineDrag";
import { useTimelineKeys } from "./timeline/useTimelineKeys";
import { useTimelineDrawing } from "./timeline/useTimelineDrawing";
import { LaneHeader } from "./timeline/LaneHeader";
import { TimelineRuler } from "./timeline/TimelineRuler";
import { useTimelineZoom } from "./timeline/useTimelineZoom";
import { peaksUrl } from "./timeline/useAudioPeaks";
import type { FilmComment } from "../../../backend/studioChat/types";
import { formatFrameTimecode } from "../utils/time";

/** Width of the lane header column. */
const HEADER_WIDTH_PX = 184;

/** Extra seconds of empty runway drawn after the last clip so there is somewhere to drop things. */
const RUNWAY_SEC = 6;

/** Narrowest end card tail, in pixels, that fits its full "End card 6.0s" label. */
const END_CARD_LABEL_PX = 104;

/** Narrowest end card tail, in pixels, that still fits its lock icon. */
const END_CARD_ICON_PX = 22;

export type TimelineTool = "select" | "razor";

export interface TimelineEditorProps {
  film: Film;
  api: LayeredTimelineApi;
  /** Authoritative total length of the film in seconds. */
  durationSec: number;
  /** The compulsory end card appended after the story in the format on screen, drawn as a locked tail. */
  endCard?: { startSec: number; endSec: number } | null;
  currentFrame: number;
  isPlaying: boolean;
  selectedClipIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onSeekFrame: (frame: number) => void;
  onTogglePlay: () => void;
  onFold: () => void;
  /** Goes back to the calm timeline. */
  onDone: () => void;
  onReject: (message: string) => void;
  onMusicSection?: (index: number) => void;
  /** The owner's comments, marked on the ruler. */
  comments?: FilmComment[];
  onComment?: (comment: FilmComment) => void;
}

/** Short human label for a clip, used inside its body and in the inspector. */
export function clipLabel(film: Film, clip: Clip): string {
  switch (clip.kind) {
    case "animation": {
      const shotId = clip.payload.shotId;
      return shotId ? sceneName(film, shotId) : clip.id;
    }
    case "audio": {
      const payload = clip.payload;
      const file = (payload.src ?? "").split("/").pop() ?? "";
      // After a cut a piece of the music knows only its file, which has the name of the library's item.
      const title = library.items.find((item) => item.id === (payload.itemId ?? file.replace(/\.\w+$/, "")))?.title ?? payload.itemId;
      if (payload.channel === "music" && payload.role && title) return `${payload.role}: ${title}`;
      if (payload.channel === "sfx" && payload.event) return payload.event;
      return title || file || clip.id;
    }
    case "video": {
      const src = clip.payload.src ?? "";
      return src.split("/").pop() || clip.id;
    }
    case "text":
      return clip.payload.text ?? clip.id;
    case "subtitle":
      return clip.payload.text ?? clip.id;
    default:
      return clip.id;
  }
}

/** Audio source a clip should draw a waveform from, when it has one. */
function waveformSourceFor(clip: Clip): string | undefined {
  if (clip.kind !== "audio") return undefined;
  const src = clip.payload.src;
  if (!src) return undefined;
  return peaksUrl(src);
}

/** Aideos multi-lane timeline: layer rows, clip slabs, playhead and the full drag interaction. */
export const TimelineEditor: React.FC<TimelineEditorProps> = ({
  film,
  api,
  durationSec,
  endCard,
  currentFrame,
  isPlaying,
  selectedClipIds,
  onSelectionChange,
  onSeekFrame,
  onTogglePlay,
  onFold,
  onDone,
  onReject,
  onMusicSection,
  comments,
  onComment,
}) => {
  const readOnly = useStudioReadOnly();
  const fps = film.fps || DEFAULT_FPS;
  const scrollRef = useRef<HTMLDivElement>(null);
  const laneStackRef = useRef<HTMLDivElement>(null);

  const [tool, setTool] = useState<TimelineTool>("select");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [rippleEnabled, setRippleEnabled] = useState(false);
  const [selectedLaneId, setSelectedLaneId] = useState<string | null>(null);
  const [dropHintSec, setDropHintSec] = useState<number | null>(null);
  const [dropHintLaneId, setDropHintLaneId] = useState<string | null>(null);

  const playheadSec = currentFrame / fps;
  const timelineSec = Math.max(durationSec, api.contentEndSec, endCard?.endSec ?? 0) + RUNWAY_SEC;
  const { pxPerSec, zoomBy, zoomToFit } = useTimelineZoom(scrollRef, timelineSec);
  const selection = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);

  const clipById = useMemo(() => {
    const map = new Map<string, Clip>();
    for (const c of api.layered.clips) map.set(c.id, c);
    return map;
  }, [api.layered.clips]);

  const primarySelected =
    selectedClipIds.length > 0 ? clipById.get(selectedClipIds[0]) : undefined;
  const selectedMusicSection = primarySelected ? /^clip-music-section-(\d+)/.exec(primarySelected.id) : null;

  /** Convert a client X coordinate into a timeline time in seconds. */
  const timeFromClientX = useCallback(
    (clientX: number) => {
      const node = scrollRef.current;
      if (!node) return 0;
      const rect = node.getBoundingClientRect();
      return Math.max(0, (clientX - rect.left + node.scrollLeft) / pxPerSec);
    },
    [pxPerSec],
  );

  /** Resolve which lane a client Y coordinate is over, for cross-lane drops. */
  const laneFromClientY = useCallback((clientY: number): string | null => {
    const stack = laneStackRef.current;
    if (!stack) return null;
    const rows = Array.from(
      stack.querySelectorAll<HTMLElement>("[data-lane-id]"),
    );
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom)
        return row.dataset.laneId ?? null;
    }
    return null;
  }, []);

  const { drag, handleClipPointerDown, handleSurfacePointerDown } = useTimelineDrag({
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
  });

  const { scrollTop, contentWidth, visibleFromSec, visibleToSec, dragGhost, trimPreview, dropLaneId } =
    useTimelineDrawing({ scrollRef, timelineSec, pxPerSec, drag, clipById });

  /**
   * Split the selected clip at the playhead. With nothing selected, split the topmost clip the
   * playhead is inside, so "park and cut" hits what the user is looking at rather than whatever
   * happens to come first in the document.
   */
  const splitAtPlayhead = useCallback(() => {
    const inside = (c: Clip | undefined): c is Clip =>
      Boolean(c) && isDraggable(c!) && playheadSec > c!.position && playheadSec < clipEndSec(c!);

    let target: Clip | undefined = selectedClipIds.map((id) => clipById.get(id)).find(inside);

    if (!target) {
      const zOf = (clip: Clip) => api.layered.layers.find((l) => l.id === clip.layerId)?.number ?? 0;
      target = api.layered.clips
        .filter(inside)
        .sort((a, b) => zOf(b) - zOf(a))[0];
    }

    if (!target) {
      onReject("Move the playhead inside a clip to split it.");
      return;
    }
    if (isSoundtrackClipId(target.id)) {
      onReject("Soundtrack clips cannot be split; swap the track or move the effect instead.");
      return;
    }
    api.splitClip(target.id, playheadSec);
  }, [api, clipById, onReject, playheadSec, selectedClipIds]);

  /** Delete every selected clip as one undoable step. */
  const deleteSelection = useCallback(() => {
    if (selectedClipIds.length === 0) return;
    if (api.removeClips(selectedClipIds, rippleEnabled)) onSelectionChange([]);
  }, [api, onSelectionChange, rippleEnabled, selectedClipIds]);

  useTimelineKeys({
    currentFrame,
    fps,
    contentEndSec: api.contentEndSec,
    readOnly,
    selectionCount: selectedClipIds.length,
    onSeekFrame,
    onTogglePlay,
    splitAtPlayhead,
    deleteSelection,
    setTool,
    setSnapEnabled,
    setRippleEnabled,
    zoomBy,
    zoomToFit,
  });

  /** Accept a media asset dropped from the asset bin onto a specific lane at a specific time. */
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDropHintSec(null);
      setDropHintLaneId(null);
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
    [api, laneFromClientY, onReject, timeFromClientX],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-sunken">
      <Toolbar className="gap-x-2 gap-y-1.5">
        <ToolbarGroup>
          <Button
            tone={isPlaying ? "warn" : "success"}
            size="sm"
            iconOnly
            onClick={onTogglePlay}
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Play className="h-4 w-4" />
            )}
          </Button>
          <Button
            tone="ghost"
            size="sm"
            iconOnly
            onClick={() => onSeekFrame(0)}
            title="Go to start (Home)"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </Button>
          <Button
            tone="ghost"
            size="sm"
            iconOnly
            onClick={() => onSeekFrame(Math.round(api.contentEndSec * fps))}
            title="Go to end (End)"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </Button>
          <div className="flex items-baseline gap-1 border border-line bg-paper-3 px-2 py-1 font-mono text-xs font-semibold tabular-nums text-ink">
            <span>{formatFrameTimecode(playheadSec, fps)}</span>
            <span className="text-ink-mute max-[1500px]:hidden">/</span>
            <span className="text-ink-soft max-[1500px]:hidden">
              {formatFrameTimecode(timelineSec - RUNWAY_SEC, fps)}
            </span>
          </div>
        </ToolbarGroup>

        <ToolbarDivider />

        <ToolbarGroup>
          <Button
            size="sm"
            tone={tool === "select" ? "select" : "default"}
            active={tool === "select"}
            onClick={() => setTool("select")}
            disabled={readOnly}
            title="Select and move clips (V)"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span className="max-[1500px]:sr-only">Select</span>
          </Button>
          <Button
            size="sm"
            tone={tool === "razor" ? "select" : "default"}
            active={tool === "razor"}
            onClick={() => setTool("razor")}
            disabled={readOnly}
            title="Razor: click a clip to cut it there (C)"
          >
            <Scissors className="h-3.5 w-3.5" />
            <span className="max-[1500px]:sr-only">Razor</span>
          </Button>
          <Button
            size="sm"
            tone={snapEnabled ? "primary" : "default"}
            active={snapEnabled}
            onClick={() => setSnapEnabled((p) => !p)}
            disabled={readOnly}
            title="Snap to clip edges, the playhead and the grid (N, hold Alt to bypass)"
          >
            <Magnet className="h-3.5 w-3.5" />
            <span className="max-[1500px]:sr-only">Snap</span>
          </Button>
          <Button
            size="sm"
            tone={rippleEnabled ? "primary" : "default"}
            active={rippleEnabled}
            onClick={() => setRippleEnabled((p) => !p)}
            disabled={readOnly}
            title="Ripple mode: auto-close gaps when trimming or deleting clips (R)"
          >
            <ChevronsLeftRight className="h-3.5 w-3.5" />
            <span className="max-[1500px]:sr-only">Ripple</span>
          </Button>
        </ToolbarGroup>

        <ToolbarDivider />

        <ToolbarGroup>
          {selectedMusicSection && onMusicSection ? <Button size="sm" disabled={readOnly} onClick={() => onMusicSection(Number(selectedMusicSection[1]))}>Swap track</Button> : null}
          <Button
            size="sm"
            onClick={splitAtPlayhead}
            disabled={readOnly}
            title="Split the clip under the playhead (S)"
          >
            <Scissors className="h-3.5 w-3.5" />
            Split
          </Button>
          <Button
            size="sm"
            tone="danger"
            disabled={readOnly || selectedClipIds.length === 0}
            onClick={deleteSelection}
            title="Delete the selected clip (Backspace)"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            disabled={readOnly || !primarySelected?.linkedClipId}
            onClick={() =>
              primarySelected && api.unlinkClip(primarySelected.id)
            }
            title="Unlink this video and audio pair so they move independently"
          >
            <Unlink className="h-3.5 w-3.5" />
          </Button>
        </ToolbarGroup>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            size="sm"
            onClick={() => api.addLane(`Lane ${api.lanes.length + 1}`)}
            disabled={readOnly}
            title="Add a new timeline lane"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="max-[1500px]:sr-only">Lane</span>
          </Button>
          <ToolbarDivider />
          <Button
            size="sm"
            iconOnly
            onClick={() => zoomBy(1 / 1.25)}
            title="Zoom out (-)"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            iconOnly
            onClick={() => zoomBy(1.25)}
            title="Zoom in (+)"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            iconOnly
            onClick={zoomToFit}
            title="Fit the whole film (F)"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
          <Badge tone="quiet" className="font-mono max-[1500px]:hidden" title="Timeline zoom">
            {pxPerSec.toFixed(0)} px/s
          </Badge>
          <Button size="sm" tone="select" active aria-pressed onClick={onDone} title="Back to the calm timeline">
            Edit by hand
          </Button>
          <Button size="sm" onClick={onFold} title="Fold the timeline away: the film gets the space">
            <PanelBottomClose className="h-3.5 w-3.5" />
            Fold
          </Button>
        </div>
      </Toolbar>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Lane headers, scrolled vertically in lockstep with the lane stack. */}
        <div
          inert={readOnly}
          className="relative shrink-0 overflow-hidden border-r border-line bg-paper"
          style={{ width: HEADER_WIDTH_PX }}
        >
          <div className="flex h-[30px] items-center gap-1.5 border-b border-line bg-sunken-2 px-2">
            <Layers className="h-3 w-3 text-ink-soft" />
            <span className="font-sans text-xs font-semibold text-ink-soft">
              Lanes
            </span>
          </div>
          <div style={{ transform: `translateY(${-scrollTop}px)` }}>
            {api.lanes.map((lane, idx) => (
              <LaneHeader
                key={lane.id}
                layer={lane}
                height={lane.height}
                clipCount={api.clipsByLayer.get(lane.id)?.length ?? 0}
                selected={selectedLaneId === lane.id}
                isDropTarget={dropLaneId === lane.id}
                canMoveUp={idx > 0}
                canMoveDown={idx < api.lanes.length - 1}
                canDelete={api.lanes.length > 1}
                onSelect={() => setSelectedLaneId(lane.id)}
                onRename={(label) => api.renameLane(lane.id, label)}
                onToggle={(patch) => api.setLaneFlag(lane.id, patch)}
                onShift={(direction) => api.shiftLane(lane.id, direction)}
                onDelete={() => api.removeLane(lane.id)}
              />
            ))}
          </div>
        </div>

        {/* Scrolling lane stack. */}
        <div
          ref={scrollRef}
          className={cn(
            "relative min-w-0 flex-1 overflow-auto bg-sunken",
            tool === "razor" && "cursor-crosshair",
          )}
          onDragOver={readOnly ? undefined : (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDropHintSec(timeFromClientX(e.clientX));
            setDropHintLaneId(laneFromClientY(e.clientY));
          }}
          onDragLeave={() => {
            setDropHintSec(null);
            setDropHintLaneId(null);
          }}
          onDrop={readOnly ? undefined : handleDrop}
        >
          <div className="relative" style={{ width: contentWidth }}>
            <div
              className="sticky top-0 z-30 cursor-ew-resize"
              onPointerDown={(e) => handleSurfacePointerDown(e, false)}
              title="Drag to scrub the playhead"
            >
              <TimelineRuler
                durationSec={timelineSec}
                pxPerSec={pxPerSec}
                widthPx={contentWidth}
                comments={comments}
                onComment={onComment}
              />
            </div>

            <div ref={laneStackRef} className="relative">
              {api.lanes.map((lane) => {
                const clips = api.clipsByLayer.get(lane.id) ?? [];
                const isDropTarget = dropLaneId === lane.id;
                return (
                  <div
                    key={lane.id}
                    data-lane-id={lane.id}
                    style={{ height: lane.height }}
                    onPointerDown={handleSurfacePointerDown}
                    className={cn(
                      "relative border-b border-line",
                      lane.hidden ? "bg-sunken-3" : "bg-sunken",
                      isDropTarget && "bg-primary/25",
                      dropHintLaneId === lane.id && "bg-primary/25",
                    )}
                  >
                    {clips.some((clip) => clip.kind === "subtitle") ? film.shots.filter((shot) => shot.captionPlacement).map((shot) => <span key={shot.id} aria-label={`Caption position exception: ${shot.id}`} title={`Caption position exception: ${shot.id}`} className="pointer-events-none absolute top-0 z-20 h-2 w-2 rotate-45 border border-line bg-primary" style={{ left: (shot.position ?? shot.startSec ?? film.shots.slice(0, film.shots.indexOf(shot)).reduce((sum, item) => sum + item.dur, 0)) * pxPerSec }} />) : null}
                    {clips.map((clip, clipIndex) => {
                      const dur = clipDuration(clip);
                      if (
                        clip.position > visibleToSec ||
                        clip.position + dur < visibleFromSec
                      )
                        return null;
                      const isBeingDragged =
                        drag.hasMoved && drag.clipIds.includes(clip.id);
                      return (
                        <ClipBody
                          key={clip.id}
                          clip={clip}
                          label={clipLabel(film, clip)}
                          pxPerSec={pxPerSec}
                          laneHeight={lane.height}
                          positionSec={clip.position}
                          durationSec={dur}
                          selected={selection.has(clip.id)}
                          locked={lane.locked || !isDraggable(clip)}
                          dimmed={isBeingDragged}
                          waveformSrc={waveformSourceFor(clip)}
                          eventRow={clipIndex % 2}
                          onPointerDown={handleClipPointerDown}
                          onDoubleClick={(c) => {
                            onSeekFrame(Math.round(c.position * fps));
                            const music = /^clip-music-section-(\d+)/.exec(c.id);
                            if (music && !readOnly) onMusicSection?.(Number(music[1]));
                          }}
                        />
                      );
                    })}

                    {/* Drag ghost showing exactly where the clip will land. */}
                    {dragGhost && dragGhost.laneId === lane.id ? (
                      <ClipBody
                        clip={dragGhost.clip}
                        label={clipLabel(film, dragGhost.clip)}
                        pxPerSec={pxPerSec}
                        laneHeight={lane.height}
                        positionSec={dragGhost.positionSec}
                        durationSec={clipDuration(dragGhost.clip)}
                        selected
                        locked={false}
                        ghost
                      />
                    ) : null}

                    {/* Trim preview showing the candidate in or out point. */}
                    {trimPreview && trimPreview.laneId === lane.id ? (
                      <div
                        className="pointer-events-none absolute top-1 z-40 border border-dashed border-select bg-select/20"
                        style={{
                          left: trimPreview.startSec * pxPerSec,
                          width: Math.max(
                            2,
                            (trimPreview.endSec - trimPreview.startSec) *
                              pxPerSec,
                          ),
                          height: Math.max(18, lane.height - 8),
                        }}
                      />
                    ) : null}

                    {!readOnly && clips.length === 0 ? (
                      <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 font-sans text-xs font-semibold text-ink-mute">
                        Drop media here
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {/* The end card is part of every delivered video but not of the edit: a locked tail. */}
            {endCard && endCard.endSec > endCard.startSec ? (
              <div
                data-testid="timeline-end-card"
                className="pointer-events-none absolute bottom-0 top-[30px] z-20 overflow-hidden border-l border-line bg-sunken-2"
                style={{ left: endCard.startSec * pxPerSec, width: (endCard.endSec - endCard.startSec) * pxPerSec }}
                title={`End card ${(endCard.endSec - endCard.startSec).toFixed(1)}s: added to every video, not editable here`}
              >
                {/* Zoomed out, the tail is narrower than its label, so it keeps only the lock. */}
                {(endCard.endSec - endCard.startSec) * pxPerSec >= END_CARD_LABEL_PX ? (
                  <span className="absolute left-1 top-1 inline-flex items-center gap-1 whitespace-nowrap border border-line bg-paper px-1 py-0.5 font-mono text-xs font-semibold text-ink">
                    <Lock className="h-2.5 w-2.5" aria-hidden />
                    End card {(endCard.endSec - endCard.startSec).toFixed(1)}s
                  </span>
                ) : (endCard.endSec - endCard.startSec) * pxPerSec >= END_CARD_ICON_PX ? (
                  <span className="absolute left-1 top-1 inline-flex items-center border border-line bg-paper p-0.5 text-ink">
                    <Lock className="h-2.5 w-2.5" aria-label="End card" />
                  </span>
                ) : null}
              </div>
            ) : null}

            {/* Snap guide naming exactly what the drag is locking on to. */}
            {drag.snapTarget ? (
              <div
                className="pointer-events-none absolute inset-y-0 z-40 w-0.5 bg-select"
                style={{ left: drag.snapTarget.timeSec * pxPerSec }}
              >
                <span className="absolute top-7 left-1 whitespace-nowrap border border-line bg-select px-1 py-0.5 font-mono text-xs font-semibold text-select-ink">
                  {drag.snapTarget.label ?? drag.snapTarget.type}
                </span>
              </div>
            ) : null}

            {/* Asset drop indicator. */}
            {dropHintSec !== null ? (
              <div
                className="pointer-events-none absolute inset-y-0 z-40 w-0.5 bg-warn"
                style={{ left: dropHintSec * pxPerSec }}
              />
            ) : null}

            {/* Playhead. */}
            <div
              className="pointer-events-none absolute inset-y-0 z-50 w-0.5 bg-ink"
              style={{ left: playheadSec * pxPerSec }}
            >
              <div className="absolute -left-[7px] top-0 h-3 w-4 border border-line bg-danger" />
            </div>

            {/* Rubber-band selection rectangle, drawn in client space over the whole app. */}
            {drag.mode === "marquee" && drag.marquee && drag.hasMoved ? (
              <div
                className="pointer-events-none fixed z-[60] border border-dashed border-select bg-select/15"
                style={{
                  left: Math.min(drag.marquee.x1, drag.marquee.x2),
                  top: Math.min(drag.marquee.y1, drag.marquee.y2),
                  width: Math.abs(drag.marquee.x2 - drag.marquee.x1),
                  height: Math.abs(drag.marquee.y2 - drag.marquee.y1),
                }}
              />
            ) : null}
          </div>
        </div>
      </div>

      <div data-testid="cut-footer" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-paper px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-ink-soft">
          <span>
            <span className="font-semibold text-ink">
              {api.layered.clips.length}
            </span>{" "}
            clips on{" "}
            <span className="font-semibold text-ink">{api.lanes.length}</span> lanes
          </span>
          {selectedClipIds.length > 0 ? (
            <Badge tone="select">{selectedClipIds.length} selected</Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-mute">
          <span className="inline-flex items-center gap-1">
            <KeyHint keys={["Space"]} /> play
          </span>
          <span className="inline-flex items-center gap-1">
            <KeyHint keys={["S"]} /> split
          </span>
          <span className="inline-flex items-center gap-1">
            <KeyHint keys={["Alt"]} /> bypass snap
          </span>
          <span className="inline-flex items-center gap-1">
            <KeyHint keys={["Esc"]} /> cancel drag
          </span>
        </div>
      </div>
    </div>
  );
};
