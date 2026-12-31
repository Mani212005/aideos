/**
 * File Description: Side-by-side comparison stage for Saved Versions: plays the old version and today's film in step with one sound at a time and a clear label on each picture. On narrow phone screens, lets the owner switch between Old, Today, or stacked one above the other.
 * Inputs and outputs: old preview Film, current live Film, format, version label, and initial frame -> synchronized dual native preview stage with shared play/seek controls and a single-sound selector.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import { deliveryTimeline } from "../../../../src/dl/delivery";
import type { Film } from "../../../../src/dl/schema";
import type { Format } from "../../formats";
import { FilmPreviewCanvas } from "../../preview/FilmPreviewCanvas";
import { usePreviewController } from "../../preview/previewController";
import { Button, Range, SegmentedTabs, cn } from "../ui";
import { applySingleSound, bindCompareSync, type CompareSoundSource } from "./compareSync";

export interface VersionCompareStageProps {
  oldFilm: Film;
  currentFilm: Film;
  oldLabel: string;
  format: Format;
  initialFrame: number;
  refreshKey?: string | number;
}

type PhoneView = "stacked" | "old" | "now";

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function estimateDeliveryFrames(film: Film, format: Format): number {
  try {
    return Math.max(1, deliveryTimeline(film, format).totalFrames);
  } catch {
    const fps = Math.max(1, film.fps || 30);
    return Math.max(1, Math.round(film.shots.reduce((a, s) => a + s.dur, 0) * fps));
  }
}

/** Plays an older saved version and today's film side-by-side in lockstep, with only one soundtrack audible at a time. */
export function VersionCompareStage({
  oldFilm,
  currentFilm,
  oldLabel,
  format,
  initialFrame,
  refreshKey,
}: VersionCompareStageProps) {
  const oldPreview = usePreviewController();
  const nowPreview = usePreviewController();
  const [soundSource, setSoundSource] = useState<CompareSoundSource>("old");
  const [mutedAll, setMutedAll] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState(initialFrame);
  const [phoneView, setPhoneView] = useState<PhoneView>("stacked");

  const oldFallbackFrames = useMemo(() => estimateDeliveryFrames(oldFilm, format), [oldFilm, format]);
  const nowFallbackFrames = useMemo(() => estimateDeliveryFrames(currentFilm, format), [currentFilm, format]);

  // Enforce strictly one sound at a time (or both muted).
  useEffect(() => {
    applySingleSound(oldPreview, nowPreview, soundSource, mutedAll);
  }, [oldPreview, nowPreview, soundSource, mutedAll]);

  const syncRef = useRef<ReturnType<typeof bindCompareSync> | null>(null);

  // Bind synchronized playback so the longer film always finishes even when the shorter audible film ends first.
  useEffect(() => {
    const bound = bindCompareSync(
      oldPreview,
      nowPreview,
      { oldFallbackFrames, nowFallbackFrames, soundSource, mutedAll },
      { onFrame: setFrame, onPlaying: setPlaying },
    );
    syncRef.current = bound;
    return () => {
      bound.dispose();
      if (syncRef.current === bound) syncRef.current = null;
    };
  }, [oldPreview, nowPreview, oldFallbackFrames, nowFallbackFrames, soundSource, mutedAll]);

  // Stop both controllers cleanly on unmount.
  useEffect(() => {
    return () => {
      oldPreview.pause();
      nowPreview.pause();
    };
  }, [oldPreview, nowPreview]);

  const fps = Math.max(1, currentFilm.fps || oldFilm.fps || 30);
  const maxFrames = Math.max(
    1,
    oldPreview.getDurationFrames() || oldFallbackFrames,
    nowPreview.getDurationFrames() || nowFallbackFrames,
  );

  const seekBoth = useCallback((nextFrame: number) => {
    syncRef.current?.seekBoth(nextFrame);
  }, []);

  const togglePlayBoth = useCallback(() => {
    if (playing) {
      syncRef.current?.pauseBoth();
      return;
    }
    syncRef.current?.startBoth(frame);
  }, [frame, playing]);

  const showOld = phoneView !== "now";
  const showNow = phoneView !== "old";

  return (
    <div data-testid="version-compare-stage" className="flex min-h-0 flex-1 flex-col gap-2 bg-sunken p-3 text-ink">
      {/* Phone-only layout switcher: stacked one above the other, or switch Old / Today */}
      <div className="flex items-center justify-between gap-2 md:hidden">
        <span className="font-sans text-xs font-semibold text-ink-soft">View</span>
        <SegmentedTabs
          ariaLabel="Phone compare layout"
          value={phoneView}
          onChange={setPhoneView}
          items={[
            { value: "stacked", label: "Both" },
            { value: "old", label: "Old" },
            { value: "now", label: "Today" },
          ]}
        />
      </div>

      {/* Dual synchronized picture panes: side-by-side on wide, stacked or switched on phone */}
      <div
        className={cn(
          "grid min-h-0 flex-1 gap-3",
          "md:grid-cols-2",
          phoneView === "stacked" ? "max-md:grid-rows-2" : "max-md:grid-rows-1",
        )}
      >
        {/* Old version pane */}
        <div
          data-testid="compare-pane-old"
          className={cn(
            "flex min-h-0 flex-col overflow-hidden rounded-xl border bg-paper-2",
            soundSource === "old" && !mutedAll ? "border-select" : "border-line",
            !showOld && "max-md:hidden",
          )}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5 font-sans text-xs font-semibold text-ink">
              <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-select" />
              <span className="truncate">Old: {oldLabel}</span>
            </div>
            <button
              type="button"
              data-testid="compare-sound-old-badge"
              onClick={() => {
                setMutedAll(false);
                setSoundSource("old");
              }}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-sans text-[11px] font-semibold",
                soundSource === "old" && !mutedAll
                  ? "bg-select-tint text-select-text"
                  : "bg-sunken text-ink-soft hover:text-ink",
              )}
            >
              {soundSource === "old" && !mutedAll ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
              <span>{soundSource === "old" && !mutedAll ? "Sound on" : "Listen"}</span>
            </button>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center bg-sunken p-2">
            <FilmPreviewCanvas
              controller={oldPreview}
              film={oldFilm}
              format={format}
              initialFrame={initialFrame}
              controls={false}
              refreshKey={refreshKey}
            />
          </div>
        </div>

        {/* Today's current film pane */}
        <div
          data-testid="compare-pane-now"
          className={cn(
            "flex min-h-0 flex-col overflow-hidden rounded-xl border bg-paper-2",
            soundSource === "now" && !mutedAll ? "border-success" : "border-line",
            !showNow && "max-md:hidden",
          )}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5 font-sans text-xs font-semibold text-ink">
              <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-success" />
              <span className="truncate">Today (current)</span>
            </div>
            <button
              type="button"
              data-testid="compare-sound-now-badge"
              onClick={() => {
                setMutedAll(false);
                setSoundSource("now");
              }}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-sans text-[11px] font-semibold",
                soundSource === "now" && !mutedAll
                  ? "bg-success/15 text-success"
                  : "bg-sunken text-ink-soft hover:text-ink",
              )}
            >
              {soundSource === "now" && !mutedAll ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
              <span>{soundSource === "now" && !mutedAll ? "Sound on" : "Listen"}</span>
            </button>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center bg-sunken p-2">
            <FilmPreviewCanvas
              controller={nowPreview}
              film={currentFilm}
              format={format}
              initialFrame={initialFrame}
              controls={false}
              refreshKey={refreshKey}
            />
          </div>
        </div>
      </div>

      {/* Shared synchronized playback + single-sound selector bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper-2 px-3 py-2">
        <Button
          size="sm"
          tone="primary"
          iconOnly
          aria-label={playing ? "Pause both" : "Play both"}
          data-testid="compare-play-btn"
          onClick={togglePlayBoth}
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        </Button>

        <span className="font-mono text-xs text-ink-soft tabular-nums">
          {clock(frame / fps)} / {clock(maxFrames / fps)}
        </span>

        <Range
          aria-label="Move both films together"
          min={0}
          max={Math.max(1, maxFrames - 1)}
          step={1}
          value={Math.min(frame, Math.max(1, maxFrames - 1))}
          onChange={(e) => seekBoth(Number(e.target.value))}
          className="min-w-[100px] flex-1"
        />

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            tone="ghost"
            iconOnly
            aria-label={mutedAll ? "Unmute sound" : "Mute sound"}
            onClick={() => setMutedAll((was) => !was)}
          >
            {mutedAll ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </Button>
          <SegmentedTabs
            ariaLabel="Choose which version plays sound"
            value={soundSource}
            onChange={(next) => {
              setMutedAll(false);
              setSoundSource(next);
            }}
            items={[
              { value: "old", label: "Old sound" },
              { value: "now", label: "Today sound" },
            ]}
          />
        </div>
      </div>
    </div>
  );
}
