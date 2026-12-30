/**
 * File Description: Deck Flip Cinema Shots panel with real cached shot stills, on-still draggable caption bar with six-dot grip and inline editing, and Look / Cue / Text tabs.
 * Inputs and outputs: Open Cinema Film, format, currentFrame, readOnly flag, seek/commit/scout/close callbacks -> interactive right-hand Cinema Shots inspector.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { Loader2 } from "lucide-react";
import type { Film } from "../../../../src/dl/schema";
import type { Format } from "../../formats";
import { cn } from "../ui";
import { CinemaCueTab } from "./CinemaCueTab";
import { CinemaInspectorHeader } from "./CinemaInspectorHeader";
import { CINEMA_FOCUS_RING } from "./cinemaInspectorShared";
import { CinemaLookTab } from "./CinemaLookTab";
import { CinemaShotBar } from "./CinemaShotBar";
import { CinemaShotScrubber } from "./CinemaShotScrubber";
import { CinemaStillStage } from "./CinemaStillStage";
import { CinemaTextTab } from "./CinemaTextTab";
import { useCinemaInspectorState } from "./useCinemaInspectorState";

export interface CinemaShotInspectorProps {
  film: Film;
  format: Format;
  currentFrame: number;
  readOnly: boolean;
  onSeekFrame: (frame: number) => void;
  onCommit: (nextFilm: Film, label: string) => void;
  onOpenLookScout: () => void;
  onClose: () => void;
}

// Deck Flip Cinema Shots inspector with direct on-still caption positioning and editing.
export function CinemaShotInspector({
  film,
  format,
  currentFrame,
  readOnly,
  onSeekFrame,
  onCommit,
  onOpenLookScout,
  onClose,
}: CinemaShotInspectorProps) {
  const s = useCinemaInspectorState({
    film,
    format,
    currentFrame,
    readOnly,
    onSeekFrame,
    onCommit,
  });

  return (
    <aside
      data-testid="cinema-shot-inspector"
      aria-label="Cinema Shots"
      className="flex w-[340px] max-w-full shrink-0 flex-col overflow-hidden border-l border-line bg-paper text-ink"
    >
      <CinemaInspectorHeader
        filmTitle={s.filmTitle}
        timeline={s.timeline}
        shotCount={s.resolvedShots.length}
        loading={s.loading}
        anyHudCollision={s.anyHudCollision}
        showSafeGuide={s.showSafeGuide}
        onToggleSafeGuide={() => s.setShowSafeGuide((v) => !v)}
        onOpenLookScout={onOpenLookScout}
        onClose={onClose}
      />

      {s.error ? (
        <div role="alert" className="border-b border-line bg-danger/10 px-3 py-2 font-mono text-[11px] text-danger-text">
          {s.error}
        </div>
      ) : null}

      {s.loading && !s.snapshot ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-ink-soft">
          <Loader2 className="h-5 w-5 animate-spin text-primary motion-reduce:animate-none" aria-hidden />
          <span className="font-mono text-xs">Loading Cinema shots...</span>
        </div>
      ) : null}

      {!s.loading && (!s.snapshot?.available || !s.manifest || !s.timeline) ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-ink-soft">
          <p className="font-sans text-xs">No Cinema shots found for this film in {format} format.</p>
        </div>
      ) : null}

      {s.manifest && s.timeline && s.selectedResolvedShot && s.selectedManifestShot ? (
        <div className="flex flex-1 flex-col overflow-y-auto">
          <CinemaShotScrubber
            resolvedShots={s.resolvedShots}
            visibleWindow={s.visibleWindow}
            selectedIdx={s.selectedIdx}
            selectedShotId={s.selectedResolvedShot.id}
            liveShotId={s.liveShotId}
            palette={s.manifest.palette}
            stills={s.stills}
            onSelectShot={s.selectShotByIndex}
          />

          <CinemaStillStage
            stageRef={s.stageRef}
            isWide={s.isWide}
            readOnly={readOnly}
            selectedShotName={s.selectedShotName}
            selectedStill={s.selectedStill}
            flashPulsing={s.flashPulsing}
            onFlashPulseEnd={() => s.setFlashPulsing(false)}
            showOverlayGuide={s.showOverlayGuide}
            activeCaption={s.activeCaption}
            activeCapIdx={s.activeCapIdx}
            captionCount={s.shotCaptions.length}
            captionTopPct={s.captionTopPct}
            yBounds={s.yBounds}
            liveCaptionY={s.liveCaptionY}
            activeCaptionDanger={s.activeCaptionDanger}
            isDraggingCaption={s.isDraggingCaption}
            draftCaption={s.draftCaption}
            onGripPointerDown={s.handleGripPointerDown}
            onGripKeyDown={s.handleGripKeyDown}
            onDraftCaptionChange={s.setDraftCaption}
            onCommitCaption={s.commitCaptionText}
            onCycleShotCaption={s.cycleShotCaption}
          />

          <CinemaShotBar
            selectedShot={s.selectedResolvedShot}
            selectedShotName={s.selectedShotName}
            selectedIdx={s.selectedIdx}
            shotCount={s.resolvedShots.length}
            isLive={s.selectedResolvedShot.id === s.liveShotId}
            renderingShot={s.renderingShot}
            shotClip={s.shotClip}
            onRenderShotClip={() => void s.runSingleShotPreview()}
            onCloseShotClip={() => s.setShotClip(null)}
          />

          {/* Three Deck Flip tabs: Look / Cue / Text */}
          <div
            role="tablist"
            aria-label="Shot controls"
            className="grid shrink-0 grid-cols-3 border-y border-line bg-paper-2"
          >
            {(["look", "cue", "text"] as const).map((tab) => {
              const selected = s.activeTab === tab;
              const label = tab === "look" ? "Look" : tab === "cue" ? "Cue" : "Text";
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  data-testid={`cinema-tab-${tab}`}
                  aria-selected={selected}
                  onClick={() => s.setActiveTab(tab)}
                  className={cn(
                    "h-[34px] border-0 border-b-2 bg-transparent text-[12px] font-semibold transition-colors motion-reduce:transition-none",
                    selected
                      ? "border-select text-select-text"
                      : "border-transparent text-ink-soft hover:text-ink",
                    CINEMA_FOCUS_RING,
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Active tab body */}
          <div className="flex flex-1 flex-col gap-3 px-3 py-3.5">
            {s.activeTab === "look" ? (
              <CinemaLookTab
                selectedManifestShot={s.selectedManifestShot}
                paletteEntries={s.paletteEntries}
                effectiveDarkroom={s.effectiveDarkroom}
                readOnly={readOnly}
                onUpdateShotGround={s.updateShotGround}
                onToggleCutFlash={s.toggleCutFlash}
                onUpdateDarkroomFinish={s.updateDarkroomFinish}
              />
            ) : null}

            {s.activeTab === "cue" ? (
              <CinemaCueTab
                selectedShot={s.selectedResolvedShot}
                isWordCued={s.isWordCued}
                displayedCue={s.displayedCue}
                wordCueOffset={s.wordCueOffset}
                shotAudioCues={s.shotAudioCues}
                draftAudioGains={s.draftAudioGains}
                readOnly={readOnly}
                onDraftCueOffsetChange={s.setDraftCueOffset}
                onCommitWordCueOffset={s.commitWordCueOffset}
                onDraftAudioGainChange={(cueId, nextVal) =>
                  s.setDraftAudioGains((prev) => ({ ...prev, [cueId]: nextVal }))
                }
                onCommitAudioGain={s.commitAudioGain}
              />
            ) : null}

            {s.activeTab === "text" ? (
              <CinemaTextTab
                shotCaptions={s.shotCaptions}
                activeCapIdx={s.activeCapIdx}
                liveCaptionY={s.liveCaptionY}
                committedCaptionY={s.committedCaptionY}
                defaultCaptionY={s.yBounds.defaultY}
                activeCaptionDanger={s.activeCaptionDanger}
                readOnly={readOnly}
                draftCaption={s.draftCaption}
                onResetCaptionY={s.resetCaptionY}
                onSelectCaption={s.selectShotCaption}
                onDraftCaptionChange={s.setDraftCaption}
                onCommitCaption={s.commitCaptionText}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </aside>
  );
}
