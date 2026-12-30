/**
 * File Description: Selected shot metadata row, single-shot Clip preview trigger, and collapsible rendered MP4 clip player.
 * Inputs and outputs: Selected shot details, live status, clip preview state, and render/close callbacks -> shot bar and optional clip player.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx.
 */

import { Loader2, Play, X } from "lucide-react";
import type { CinemaProjectSnapshot } from "../../../../backend/preview/cinemaPreview";
import { cn } from "../ui";
import { CINEMA_FOCUS_RING, type ShotClipResult } from "./cinemaInspectorShared";

type ResolvedShot = NonNullable<CinemaProjectSnapshot["timeline"]>["shots"][number];

interface CinemaShotBarProps {
  selectedShot: ResolvedShot;
  selectedShotName: string;
  selectedIdx: number;
  shotCount: number;
  isLive: boolean;
  renderingShot: boolean;
  shotClip: ShotClipResult | null;
  onRenderShotClip: () => void;
  onCloseShotClip: () => void;
}

// Shot bar: live indicator, short readable name, timing, Clip button, and optional rendered clip player.
export function CinemaShotBar({
  selectedShot,
  selectedShotName,
  selectedIdx,
  shotCount,
  isLive,
  renderingShot,
  shotClip,
  onRenderShotClip,
  onCloseShotClip,
}: CinemaShotBarProps) {
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-baseline gap-[7px]">
          <span
            aria-hidden
            title={isLive ? "At playhead" : undefined}
            className={cn(
              "inline-block h-[6px] w-[6px] shrink-0 self-center rounded-full",
              isLive ? "bg-select" : "bg-sunken-3",
            )}
          />
          <span
            title={selectedShotName}
            data-testid="cinema-shot-name"
            className="truncate font-title text-[15px] font-semibold tracking-[-0.02em] text-ink"
          >
            {selectedShotName}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-ink-soft tabular-nums">
            {selectedShot.startSec.toFixed(2)}s &middot; {selectedShot.durationSec.toFixed(2)}s
          </span>
          {shotCount > 5 ? (
            <span className="shrink-0 font-mono text-[10px] text-ink-soft/80 tabular-nums">
              ({selectedIdx + 1}/{shotCount})
            </span>
          ) : null}
        </div>

        <button
          type="button"
          data-testid="cinema-clip-btn"
          disabled={renderingShot}
          onClick={onRenderShotClip}
          aria-label="Export this shot as a clip"
          title="Render and preview just this shot"
          className={cn(
            "inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-[5px] border border-transparent bg-primary px-2 text-[11px] font-semibold text-primary-ink transition-opacity hover:opacity-95 disabled:opacity-60 motion-reduce:transition-none",
            CINEMA_FOCUS_RING,
          )}
        >
          {renderingShot ? (
            <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden />
          ) : (
            <Play className="h-3 w-3 fill-current" aria-hidden />
          )}
          <span>{renderingShot ? "..." : "Clip"}</span>
        </button>
      </div>

      {/* Rendered single-shot clip player */}
      {shotClip && shotClip.shotId === selectedShot.id ? (
        <div className="mx-3 mb-2.5 flex flex-col gap-1.5 rounded-[8px] border border-line bg-paper-2 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] text-ink-soft tabular-nums">
              {selectedShotName} clip &middot; {shotClip.frameCount}f &middot; {Math.round(shotClip.renderMs)}ms
            </span>
            <button
              type="button"
              onClick={onCloseShotClip}
              aria-label="Close shot clip"
              className={cn(
                "inline-flex h-5 w-5 items-center justify-center rounded text-ink-soft hover:bg-sunken hover:text-ink",
                CINEMA_FOCUS_RING,
              )}
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </div>
          <video
            key={shotClip.key}
            src={shotClip.url}
            controls
            autoPlay
            loop
            playsInline
            className="max-h-44 w-full rounded bg-matte"
          />
        </div>
      ) : null}
    </>
  );
}
