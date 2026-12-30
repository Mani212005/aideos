/**
 * File Description: Header bar for the Cinema Shot Inspector showing film title, shot summary, HUD safe-area toggle, Style Scout launch, and close button.
 * Inputs and outputs: Film title, timeline metadata, safe-area state, and button callbacks -> inspector header bar.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx.
 */

import { AlertTriangle, Sparkles, SquareCheck, X } from "lucide-react";
import type { CinemaProjectSnapshot } from "../../../../backend/preview/cinemaPreview";
import { cn } from "../ui";
import { CINEMA_FOCUS_RING } from "./cinemaInspectorShared";

interface CinemaInspectorHeaderProps {
  filmTitle: string;
  timeline: CinemaProjectSnapshot["timeline"];
  shotCount: number;
  loading: boolean;
  anyHudCollision: boolean;
  showSafeGuide: boolean;
  onToggleSafeGuide: () => void;
  onOpenLookScout: () => void;
  onClose: () => void;
}

// Panel header: film name, facts line, safe-area indicator, Style Scout, close.
export function CinemaInspectorHeader({
  filmTitle,
  timeline,
  shotCount,
  loading,
  anyHudCollision,
  showSafeGuide,
  onToggleSafeGuide,
  onOpenLookScout,
  onClose,
}: CinemaInspectorHeaderProps) {
  return (
    <header className="flex min-h-[44px] shrink-0 items-center justify-between gap-2 border-b border-line bg-paper-2 px-3 py-2">
      <div className="flex min-w-0 flex-col gap-[1px]">
        <h2
          title={filmTitle}
          className="m-0 truncate font-title text-[13.5px] font-semibold leading-tight tracking-[-0.015em] text-ink"
        >
          {filmTitle}
        </h2>
        <span className="truncate font-mono text-[10.5px] leading-tight text-ink-soft tabular-nums">
          {timeline
            ? `${shotCount} ${shotCount === 1 ? "shot" : "shots"} \u00b7 ${timeline.durationSec.toFixed(2)}s \u00b7 ${timeline.fps} fps`
            : loading
              ? "Loading shots..."
              : "Cinema Shots"}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {timeline ? (
          anyHudCollision ? (
            <button
              type="button"
              data-testid="cinema-safe-toggle"
              onClick={onToggleSafeGuide}
              aria-pressed={showSafeGuide}
              aria-label="Safe area warning: caption enters player controls"
              title="Caption sits inside the player controls zone"
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-[5px] border border-danger bg-transparent px-[7px] text-[11px] font-semibold text-danger-text transition-colors hover:bg-sunken motion-reduce:transition-none",
                showSafeGuide && "bg-sunken",
                CINEMA_FOCUS_RING,
              )}
            >
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
              <span>Low</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="cinema-safe-toggle"
              onClick={onToggleSafeGuide}
              aria-pressed={showSafeGuide}
              aria-label="Safe area clear, toggle safe-area guide"
              title="Safe area clear - toggle guide"
              className={cn(
                "inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-transparent text-success transition-colors hover:bg-sunken motion-reduce:transition-none",
                showSafeGuide && "border-select bg-select-tint text-select-text",
                CINEMA_FOCUS_RING,
              )}
            >
              <SquareCheck className="h-[14px] w-[14px]" aria-hidden />
            </button>
          )
        ) : null}

        <button
          type="button"
          data-testid="open-style-scout"
          onClick={onOpenLookScout}
          aria-label="Style Scout"
          title="Style Scout - compare 3 visual looks"
          className={cn(
            "inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-transparent text-ink-soft transition-colors hover:bg-sunken hover:text-ink motion-reduce:transition-none",
            CINEMA_FOCUS_RING,
          )}
        >
          <Sparkles className="h-[15px] w-[15px]" aria-hidden />
        </button>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close Cinema Shots"
          title="Close Cinema Shots"
          className={cn(
            "inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-transparent text-ink-soft transition-colors hover:bg-sunken hover:text-ink motion-reduce:transition-none",
            CINEMA_FOCUS_RING,
          )}
        >
          <X className="h-[15px] w-[15px]" aria-hidden />
        </button>
      </div>
    </header>
  );
}
