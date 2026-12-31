/**
 * File Description: The calm warm banner shown above the Film stage while looking at a saved version, keeping the owner oriented ("Your current film is safe") with quick Side by side, Back to now, and Go back to this buttons.
 * Inputs and outputs: FilmVersions state -> top banner bar above the video stage.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { AlertTriangle, Columns2, X } from "lucide-react";
import type { FilmVersions } from "../../state/useFilmVersions";
import { Button, Spinner } from "../ui";

export interface VersionStageBannerProps {
  versions: FilmVersions;
}

/** Warm top bar shown while previewing an older version without modifying today's film. */
export function VersionStageBanner({ versions }: VersionStageBannerProps) {
  const viewing = versions.viewing;
  if (!viewing) return null;
  const v = viewing.version;
  const restoring = versions.restoringId === v.id;

  return (
    <div className="flex shrink-0 flex-col border-b border-select/25 bg-select-tint text-ink" data-testid="version-preview-banner">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2 font-sans text-xs sm:text-sm">
          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-select" />
          <span className="truncate">
            <strong className="font-semibold">Looking at &ldquo;{v.name}&rdquo;</strong>
            <span className="ml-1.5 text-ink-soft max-sm:hidden">- Your current film is safe</span>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            tone="default"
            active={versions.compareMode}
            aria-pressed={versions.compareMode}
            data-testid="banner-compare-btn"
            onClick={() => versions.toggleCompareMode()}
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span>{versions.compareMode ? "Old only" : "Side by side"}</span>
          </Button>
          <Button
            size="sm"
            tone="default"
            data-testid="banner-back-to-now"
            onClick={() => versions.stopLooking()}
          >
            Back to now
          </Button>
          <Button
            size="sm"
            tone="primary"
            data-testid="banner-restore-btn"
            disabled={restoring}
            onClick={() => void versions.restoreVersion(v.id)}
          >
            {restoring ? <Spinner /> : null}
            {restoring ? "Restoring" : "Go back to this"}
          </Button>
        </div>
      </div>
      {!versions.open && versions.error ? (
        <div
          role="alert"
          data-testid="banner-error-alert"
          className="flex items-center gap-2 border-t border-danger/25 bg-danger/10 px-4 py-2 font-sans text-xs text-danger-text"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{versions.error}</span>
          <button type="button" aria-label="Dismiss alert" onClick={versions.clearError}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
