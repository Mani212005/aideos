/**
 * File Description: Single-undo Cinema manifest mutation and saving actions for the Cinema Shot Inspector.
 * Inputs and outputs: Current Film, format, resolved manifest/shot/darkroom, readOnly flag, and onCommit callback -> manifest edit handlers that each emit one Studio undo step.
 * Used by: editor/src/components/cinema/useCinemaInspectorState.ts.
 */

import { useCallback } from "react";
import type { CinemaManifest, CinemaShotManifest } from "../../../../backend/cinema/schema";
import {
  DARKROOM_PRESETS,
  type DarkroomManifestChoice,
  type ResolvedDarkroomFinish,
} from "../../../../backend/cinema/darkroom/presets";
import { withCinemaManifest } from "../../../../src/dl/cinemaPresets";
import type { Film } from "../../../../src/dl/schema";
import type { Format } from "../../formats";
import { clampCueOffset } from "./cinemaPanelLogic";

interface UseCinemaManifestActionsInput {
  film: Film;
  format: Format;
  manifest: CinemaManifest | null;
  selectedManifestShot: CinemaShotManifest | null;
  selectedShotName: string;
  effectiveDarkroom: ResolvedDarkroomFinish | null;
  committedCaptionY: number;
  readOnly: boolean;
  onCommit: (nextFilm: Film, label: string) => void;
  onFlashTriggered: () => void;
  onClearShotClip: () => void;
}

// Builds single-undo Cinema manifest update actions backed by Studio's commit callback.
export function useCinemaManifestActions({
  film,
  format,
  manifest,
  selectedManifestShot,
  selectedShotName,
  effectiveDarkroom,
  committedCaptionY,
  readOnly,
  onCommit,
  onFlashTriggered,
  onClearShotClip,
}: UseCinemaManifestActionsInput) {
  // Applies one pure updater to the Cinema manifest and commits it as a single Studio undo step.
  const mutateManifest = useCallback(
    (label: string, updater: (draft: CinemaManifest) => CinemaManifest) => {
      if (!manifest || readOnly) return;
      const cloned = JSON.parse(JSON.stringify(manifest)) as CinemaManifest;
      const next = updater(cloned);
      onCommit({ ...film, direction: "cinema", cinema: withCinemaManifest(film, format, next) }, label);
    },
    [manifest, readOnly, onCommit, film, format],
  );

  // Commits a single ground colour change for the selected shot.
  const updateShotGround = (ground: string) => {
    if (!selectedManifestShot || selectedManifestShot.ground === ground) return;
    mutateManifest(`Change background of ${selectedShotName}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target) target.ground = ground;
      return draft;
    });
  };

  // Toggles the warm cut flash for the selected shot.
  const toggleCutFlash = () => {
    if (!selectedManifestShot) return;
    const turningOn = !selectedManifestShot.flashOnCut;
    mutateManifest(`Turn cut flash of ${selectedShotName} ${turningOn ? "on" : "off"}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target) target.flashOnCut = turningOn;
      return draft;
    });
    if (turningOn) {
      onFlashTriggered();
    }
  };

  // Sets the film-wide Darkroom finish (explicit "none" overrides any channel finish) as one Studio undo step.
  const updateDarkroomFinish = (choice: DarkroomManifestChoice) => {
    if (!manifest || !effectiveDarkroom) return;
    const nextPreset = choice === "none" ? null : choice;
    if (
      effectiveDarkroom.preset === nextPreset &&
      (manifest.darkroom === choice || (choice === "none" && !effectiveDarkroom.channelDefault))
    ) {
      return;
    }
    onClearShotClip();
    const label = choice === "none" ? "Turn off Darkroom finish" : `Set Darkroom finish to ${DARKROOM_PRESETS[choice].name}`;
    mutateManifest(label, (draft) => {
      draft.darkroom = choice;
      return draft;
    });
  };

  // Commits a word-cue offset change in seconds for the selected shot (only on word-cued shots).
  const commitWordCueOffset = (nextOffsetSec: number) => {
    if (!selectedManifestShot || selectedManifestShot.startCue.kind !== "word") return;
    const clamped = clampCueOffset(nextOffsetSec);
    if (Math.abs((selectedManifestShot.startCue.offsetSec ?? 0) - clamped) < 0.001) return;
    mutateManifest(`Adjust cue timing of ${selectedShotName}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target && target.startCue.kind === "word") {
        target.startCue = { ...target.startCue, offsetSec: clamped };
      }
      return draft;
    });
  };

  // Commits a vertical caption position change as one undo step.
  const commitCaptionY = useCallback(
    (nextY: number) => {
      if (!selectedManifestShot) return;
      const rounded = Math.round(nextY);
      if (rounded === committedCaptionY) return;
      mutateManifest(`Move caption height of ${selectedShotName}`, (draft) => {
        const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
        if (target) {
          target.params = { ...(target.params ?? {}), captionY: rounded };
        }
        return draft;
      });
    },
    [selectedManifestShot, committedCaptionY, mutateManifest, selectedShotName],
  );

  // Resets custom caption Y back to the format's default height.
  const resetCaptionY = () => {
    if (!selectedManifestShot) return;
    mutateManifest(`Reset caption height of ${selectedShotName}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target && target.params) {
        const nextParams = { ...target.params };
        delete nextParams.captionY;
        target.params = nextParams;
      }
      return draft;
    });
  };

  // Commits edited caption text as one undo step when it differs from the saved phrase.
  const commitCaptionText = (captionId: string, originalText: string, nextText: string) => {
    const trimmed = nextText.trim();
    if (!trimmed || nextText === originalText) return;
    mutateManifest(`Edit caption in ${selectedShotName}`, (draft) => {
      const cap = draft.captions.find((c) => c.id === captionId);
      if (cap) cap.text = nextText;
      return draft;
    });
  };

  // Commits one tactile audio cue gain change as one undo step.
  const commitAudioGain = (cueId: string, originalGain: number, nextGain: number) => {
    const clamped = Number(Math.max(0, Math.min(2, nextGain)).toFixed(2));
    if (Math.abs(clamped - originalGain) < 0.005) return;
    mutateManifest(`Adjust sound level in ${selectedShotName}`, (draft) => {
      const cue = draft.audioCues.find((a) => a.id === cueId);
      if (cue) cue.gain = clamped;
      return draft;
    });
  };

  return {
    updateShotGround,
    toggleCutFlash,
    updateDarkroomFinish,
    commitWordCueOffset,
    commitCaptionY,
    resetCaptionY,
    commitCaptionText,
    commitAudioGain,
  };
}
