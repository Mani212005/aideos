/**
 * File Description: Big rendered shot still with cut-flash pulse, HUD safe-area guide overlay, and on-still draggable/editable caption bar.
 * Inputs and outputs: Still entry, shot geometry, safe-area flags, active caption, drag/edit callbacks -> interactive still stage.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx.
 */

import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import { GripVertical, Loader2 } from "lucide-react";
import type { CinemaProjectSnapshot } from "../../../../backend/preview/cinemaPreview";
import { cn } from "../ui";
import { CinemaCaptionInput } from "./CinemaCaptionInput";
import {
  CINEMA_FOCUS_RING,
  type CachedStillEntry,
  type CaptionDraft,
} from "./cinemaInspectorShared";
import type { CaptionYBounds } from "./cinemaPanelLogic";

type ResolvedCaption = NonNullable<CinemaProjectSnapshot["timeline"]>["captions"][number];

interface CinemaStillStageProps {
  stageRef: RefObject<HTMLDivElement | null>;
  isWide: boolean;
  readOnly: boolean;
  selectedShotName: string;
  selectedStill: CachedStillEntry | undefined;
  flashPulsing: boolean;
  onFlashPulseEnd: () => void;
  showOverlayGuide: boolean;
  activeCaption: ResolvedCaption | null;
  activeCapIdx: number;
  captionCount: number;
  captionTopPct: number;
  yBounds: CaptionYBounds;
  liveCaptionY: number;
  activeCaptionDanger: boolean;
  isDraggingCaption: boolean;
  draftCaption: CaptionDraft | null;
  onGripPointerDown: (e: PointerEvent<HTMLButtonElement>) => void;
  onGripKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
  onDraftCaptionChange: (draft: CaptionDraft | null) => void;
  onCommitCaption: (captionId: string, originalText: string, nextText: string) => void;
  onCycleShotCaption: () => void;
}

// Big still with real frame, safe-area guide, and on-still draggable caption bar.
export function CinemaStillStage({
  stageRef,
  isWide,
  readOnly,
  selectedShotName,
  selectedStill,
  flashPulsing,
  onFlashPulseEnd,
  showOverlayGuide,
  activeCaption,
  activeCapIdx,
  captionCount,
  captionTopPct,
  yBounds,
  liveCaptionY,
  activeCaptionDanger,
  isDraggingCaption,
  draftCaption,
  onGripPointerDown,
  onGripKeyDown,
  onDraftCaptionChange,
  onCommitCaption,
  onCycleShotCaption,
}: CinemaStillStageProps) {
  return (
    <div className="px-3 pt-3">
      <div className="overflow-hidden rounded-[8px] border border-line bg-matte">
        <div
          ref={stageRef}
          data-testid="cinema-big-still-stage"
          className={cn(
            "relative select-none overflow-hidden bg-matte",
            isWide ? "aspect-video w-full" : "mx-auto aspect-[9/16] max-h-[268px] w-auto",
          )}
        >
          {selectedStill?.url ? (
            <img
              src={selectedStill.url}
              alt={`${selectedShotName} still`}
              data-testid="cinema-big-still-img"
              className={cn(
                "pointer-events-none block h-full w-full object-cover transition-opacity duration-150 motion-reduce:transition-none",
                selectedStill.loading && "opacity-75",
              )}
            />
          ) : (
            <div
              aria-label="Loading shot frame"
              className="flex h-full w-full items-center justify-center bg-sunken/30 text-matte-text/70 motion-safe:animate-pulse"
            >
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
            </div>
          )}

          {/* Warm cut flash feedback pulse */}
          {flashPulsing ? (
            <div
              aria-hidden
              onAnimationEnd={onFlashPulseEnd}
              className="pointer-events-none absolute inset-0 bg-paper-2/60 motion-safe:animate-ping motion-reduce:hidden"
              style={{ animationDuration: "240ms", animationIterationCount: 1 }}
            />
          ) : null}

          {/* Safe-area guide overlay (shown when toggled, dragging, or caption enters danger zone) */}
          {showOverlayGuide ? (
            isWide ? (
              <div
                data-testid="cinema-safe-guide"
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-0 top-[92%] flex items-end justify-end border-t border-dashed px-1.5 py-0.5 font-mono text-[9px] text-matte-text"
                style={{
                  borderTopColor: "var(--nb-hud-danger)",
                  backgroundColor: "color-mix(in srgb, var(--nb-hud-danger) 28%, transparent)",
                }}
              >
                Player controls
              </div>
            ) : (
              <>
                <div
                  data-testid="cinema-safe-guide"
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 bottom-0 top-[62%] flex items-end justify-end border-t border-dashed px-1.5 py-0.5 font-mono text-[9px] text-matte-text"
                  style={{
                    borderTopColor: "var(--nb-hud-danger)",
                    backgroundColor: "color-mix(in srgb, var(--nb-hud-danger) 26%, transparent)",
                  }}
                >
                  Platform controls
                </div>
                <div
                  aria-hidden
                  className="pointer-events-none absolute bottom-[20%] left-[87%] right-0 top-[40%] border-l border-dashed"
                  style={{
                    borderLeftColor: "var(--nb-hud-warn)",
                    backgroundColor: "color-mix(in srgb, var(--nb-hud-warn) 22%, transparent)",
                  }}
                />
              </>
            )
          ) : null}

          {/* On-still caption bar with six-dot grip, inline text input, and counter */}
          {activeCaption ? (
            <div
              data-testid="cinema-still-caption-bar"
              className="absolute left-1/2 z-10 flex max-w-[90%] -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-[4px] border bg-matte py-[2px] pl-1 pr-1.5 text-matte-text shadow-frame touch-none"
              style={{
                top: `${captionTopPct.toFixed(1)}%`,
                borderColor: activeCaptionDanger
                  ? "var(--nb-danger)"
                  : "color-mix(in srgb, var(--nb-matte-text) 24%, transparent)",
              }}
            >
              <button
                type="button"
                role="slider"
                data-testid="cinema-caption-grip"
                disabled={readOnly}
                tabIndex={readOnly ? -1 : 0}
                aria-label="Caption height"
                aria-valuemin={yBounds.min}
                aria-valuemax={yBounds.max}
                aria-valuenow={liveCaptionY}
                aria-valuetext={`${liveCaptionY} pixels`}
                title="Drag up or down (or use arrow keys) to set caption height"
                onPointerDown={onGripPointerDown}
                onKeyDown={onGripKeyDown}
                className={cn(
                  "inline-flex h-[18px] w-4 shrink-0 cursor-ns-resize items-center justify-center rounded-[2px] border-0 bg-transparent p-0 text-matte-text opacity-65 transition-opacity hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-35 motion-reduce:transition-none touch-none",
                  CINEMA_FOCUS_RING,
                )}
              >
                <GripVertical className="h-3 w-3" aria-hidden />
              </button>

              <CinemaCaptionInput
                testId="cinema-still-caption-input"
                ariaLabel="Edit caption text"
                captionId={activeCaption.id}
                savedText={activeCaption.text}
                draftCaption={draftCaption}
                disabled={readOnly}
                onDraftChange={onDraftCaptionChange}
                onCommitCaption={onCommitCaption}
                className={cn(
                  "h-[18px] rounded-[2px] border-0 bg-transparent px-0.5 py-0 text-center font-sans text-[11px] font-semibold leading-none text-matte-text focus:outline focus:outline-[1.5px] focus:outline-select disabled:cursor-default",
                  isWide ? "min-w-[76px] w-[176px] max-w-[214px]" : "min-w-0 w-full flex-1",
                )}
              />

              {captionCount > 1 ? (
                <button
                  type="button"
                  data-testid="cinema-caption-counter"
                  onClick={onCycleShotCaption}
                  aria-label={`Caption ${activeCapIdx + 1} of ${captionCount}, click for next`}
                  title={`Switch caption (${activeCapIdx + 1} of ${captionCount})`}
                  className={cn(
                    "inline-flex h-4 shrink-0 items-center justify-center rounded-[3px] border px-1 font-mono text-[9px] leading-none text-matte-text transition-opacity hover:opacity-100 motion-reduce:transition-none",
                    CINEMA_FOCUS_RING,
                  )}
                  style={{
                    borderColor: "color-mix(in srgb, var(--nb-matte-text) 28%, transparent)",
                    backgroundColor: "color-mix(in srgb, var(--nb-matte-text) 10%, transparent)",
                  }}
                >
                  {activeCapIdx + 1}/{captionCount}
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Live Y coordinate readout at top-right while dragging the caption grip */}
          {isDraggingCaption ? (
            <div
              data-testid="cinema-caption-y-pill"
              className={cn(
                "pointer-events-none absolute right-2 top-2 z-20 rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] tabular-nums",
                activeCaptionDanger ? "text-danger-text" : "text-matte-text",
              )}
              style={{
                backgroundColor: "color-mix(in srgb, var(--nb-matte) 88%, transparent)",
              }}
            >
              {liveCaptionY}px{activeCaptionDanger ? " \u00b7 Low" : ""}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
