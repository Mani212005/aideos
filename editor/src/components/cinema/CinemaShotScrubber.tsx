/**
 * File Description: Top shot-scrubber strip for the Cinema Shot Inspector showing previous/next arrows and up to five real cached shot stills.
 * Inputs and outputs: Resolved shots, visible scrubber indices, palette, cached stills, selection state, and select callback -> interactive scrubber tablist.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CinemaManifest } from "../../../../backend/cinema/schema";
import type { CinemaProjectSnapshot } from "../../../../backend/preview/cinemaPreview";
import { cn } from "../ui";
import { CINEMA_FOCUS_RING, colorSpecToCss, type CachedStillEntry } from "./cinemaInspectorShared";
import { formatShotName, type ScrubberWindow } from "./cinemaPanelLogic";

type ResolvedShot = NonNullable<CinemaProjectSnapshot["timeline"]>["shots"][number];

interface CinemaShotScrubberProps {
  resolvedShots: ResolvedShot[];
  visibleWindow: ScrubberWindow;
  selectedIdx: number;
  selectedShotId: string;
  liveShotId: string | null;
  palette: CinemaManifest["palette"];
  stills: Record<string, CachedStillEntry>;
  onSelectShot: (index: number) => void;
}

// Scrubber strip: prev/next arrows and up to 5 real shot stills.
export function CinemaShotScrubber({
  resolvedShots,
  visibleWindow,
  selectedIdx,
  selectedShotId,
  liveShotId,
  palette,
  stills,
  onSelectShot,
}: CinemaShotScrubberProps) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-paper px-3 py-2">
      <button
        type="button"
        data-testid="cinema-prev-shot"
        disabled={selectedIdx <= 0}
        onClick={() => onSelectShot(selectedIdx - 1)}
        aria-label="Previous shot"
        title="Previous shot"
        className={cn(
          "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] border border-transparent text-ink-soft transition-colors hover:bg-sunken hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent motion-reduce:transition-none",
          CINEMA_FOCUS_RING,
        )}
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </button>

      <div
        role="tablist"
        aria-label="Shots"
        data-testid="cinema-scrubber-strip"
        className="grid flex-1 grid-cols-5 gap-[5px]"
      >
        {visibleWindow.indices.map((idx) => {
          const shot = resolvedShots[idx];
          const isSelected = shot.id === selectedShotId;
          const isLive = shot.id === liveShotId;
          const groundCss = colorSpecToCss(palette[shot.ground]);
          const still = stills[shot.id];
          const label = formatShotName(shot.id);
          return (
            <button
              key={shot.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-shot-id={shot.id}
              onClick={() => onSelectShot(idx)}
              title={`${label} (${shot.startSec.toFixed(2)}s)`}
              aria-label={`Shot ${idx + 1} of ${resolvedShots.length}: ${label}`}
              className={cn(
                "relative aspect-video overflow-hidden rounded-[4px] border-2 bg-matte p-0 transition-colors motion-reduce:transition-none",
                isSelected ? "border-select" : "border-transparent hover:border-line",
                CINEMA_FOCUS_RING,
              )}
            >
              {still?.url ? (
                <img
                  src={still.url}
                  alt=""
                  className="block h-full w-full object-cover"
                />
              ) : (
                <span
                  aria-hidden
                  className="block h-full w-full bg-sunken motion-safe:animate-pulse"
                />
              )}
              <span
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px]"
                style={{ backgroundColor: groundCss }}
              />
              {isLive ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute right-[3px] top-[3px] h-[6px] w-[6px] rounded-full border border-matte bg-select"
                />
              ) : null}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        data-testid="cinema-next-shot"
        disabled={selectedIdx >= resolvedShots.length - 1}
        onClick={() => onSelectShot(selectedIdx + 1)}
        aria-label="Next shot"
        title="Next shot"
        className={cn(
          "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] border border-transparent text-ink-soft transition-colors hover:bg-sunken hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent motion-reduce:transition-none",
          CINEMA_FOCUS_RING,
        )}
      >
        <ChevronRight className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
