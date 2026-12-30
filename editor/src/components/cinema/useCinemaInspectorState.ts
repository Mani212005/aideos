/**
 * File Description: State, Cinema project fetching, manifest saving, single-shot clip preview, and caption drag handlers for CinemaShotInspector.
 * Inputs and outputs: Film, format, currentFrame, readOnly, onSeekFrame, onCommit -> resolved Cinema state and undo-safe edit handlers for every inspector part.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { CueRef } from "../../../../backend/cinema/schema";
import { resolveDarkroomFinish } from "../../../../backend/cinema/darkroom/presets";
import type { CinemaProjectSnapshot } from "../../../../backend/preview/cinemaPreview";
import type { Film } from "../../../../src/dl/schema";
import type { Format } from "../../formats";
import { cinemaProject, cinemaShotRender } from "../../state/panelRequests";
import type { CaptionDraft, InspectorTab, ShotClipResult } from "./cinemaInspectorShared";
import {
  captionYBounds,
  createCaptionDragSession,
  formatShotName,
  isCaptionInDangerZone,
  nudgeCaptionY,
  pickDefaultCaptionIndex,
  scrubberWindow,
  type CaptionDragSession,
} from "./cinemaPanelLogic";
import { useCinemaManifestActions } from "./useCinemaManifestActions";
import { useCinemaShotStills } from "./useCinemaShotStills";

interface UseCinemaInspectorStateInput {
  film: Film;
  format: Format;
  currentFrame: number;
  readOnly: boolean;
  onSeekFrame: (frame: number) => void;
  onCommit: (nextFilm: Film, label: string) => void;
}

// Owns Cinema Shots panel state, backend snapshot/still/clip requests, and single-undo manifest mutations.
export function useCinemaInspectorState({
  film,
  format,
  currentFrame,
  readOnly,
  onSeekFrame,
  onCommit,
}: UseCinemaInspectorStateInput) {
  const [snapshot, setSnapshot] = useState<CinemaProjectSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>("look");
  const [showSafeGuide, setShowSafeGuide] = useState(false);
  const [activeCapIndexByShot, setActiveCapIndexByShot] = useState<Record<string, number>>({});

  // Single-shot preview clip state.
  const [renderingShot, setRenderingShot] = useState(false);
  const [shotClip, setShotClip] = useState<ShotClipResult | null>(null);

  // On-still caption drag state (one drag -> one undo commit on release).
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<CaptionDragSession | null>(null);
  const [dragCaptionY, setDragCaptionY] = useState<number | null>(null);

  // Inline text draft state (one edit -> one undo commit on blur or Enter).
  const [draftCaption, setDraftCaption] = useState<CaptionDraft | null>(null);

  // Cue slider & audio gain local drafts so range drags commit once on release.
  const [draftCueOffset, setDraftCueOffset] = useState<number | null>(null);
  const [draftAudioGains, setDraftAudioGains] = useState<Record<string, number>>({});

  // Brief optical flash visual pulse when toggling flash on.
  const [flashPulsing, setFlashPulsing] = useState(false);

  const embeddedManifest = format === "reel" ? film.cinema?.reelManifest : film.cinema?.manifest;
  const manifestKey = useMemo(() => JSON.stringify(embeddedManifest ?? null), [embeddedManifest]);

  // Fetches resolved Cinema timeline and HUD safety snapshot whenever the film or format changes.
  useEffect(() => {
    const controller = new AbortController();
    setLoading((prev) => (snapshot ? prev : true));
    setError(null);
    cinemaProject<CinemaProjectSnapshot>({ slug: film.id, format, film, manifest: embeddedManifest }, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setSnapshot(data);
        if (data.timeline?.shots.length) {
          setSelectedShotId((prev) =>
            prev && data.timeline!.shots.some((s) => s.id === prev) ? prev : data.timeline!.shots[0].id,
          );
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- manifestKey tracks structural changes in embeddedManifest.
  }, [film.id, format, manifestKey]);

  const manifest = snapshot?.manifest ?? null;
  const timeline = snapshot?.timeline ?? null;
  const effectiveDarkroom = snapshot?.darkroom ?? (manifest ? resolveDarkroomFinish(manifest.darkroom) : null);
  const effectiveDarkroomPreset = effectiveDarkroom?.preset ?? null;
  const resolvedShots = useMemo(() => timeline?.shots ?? [], [timeline]);

  const selectedIdx = useMemo(() => {
    if (resolvedShots.length === 0) return -1;
    const found = resolvedShots.findIndex((s) => s.id === selectedShotId);
    return found >= 0 ? found : 0;
  }, [resolvedShots, selectedShotId]);

  const selectedResolvedShot = selectedIdx >= 0 ? resolvedShots[selectedIdx] : null;
  const selectedManifestShot = useMemo(() => {
    if (!manifest || !selectedResolvedShot) return null;
    return manifest.shots.find((s) => s.id === selectedResolvedShot.id) ?? null;
  }, [manifest, selectedResolvedShot]);

  const liveShotId = useMemo(() => {
    const active = resolvedShots.find((s) => currentFrame >= s.startFrame && currentFrame < s.endFrame);
    return active?.id ?? resolvedShots[0]?.id ?? null;
  }, [resolvedShots, currentFrame]);

  const isWide = (manifest?.width ?? 1920) >= (manifest?.height ?? 1080);
  const frameHeight = manifest?.height ?? (isWide ? 1080 : 1920);
  const yBounds = useMemo(() => captionYBounds(isWide), [isWide]);

  const paletteEntries = useMemo(() => Object.entries(manifest?.palette ?? {}), [manifest]);
  const paletteKey = useMemo(() => JSON.stringify(manifest?.palette ?? {}), [manifest]);

  const visibleWindow = useMemo(
    () => scrubberWindow(resolvedShots.length, Math.max(0, selectedIdx), 5),
    [resolvedShots.length, selectedIdx],
  );

  const stills = useCinemaShotStills({
    filmId: film.id,
    format,
    manifest,
    timeline,
    resolvedShots,
    selectedResolvedShot,
    visibleWindow,
    isWide,
    paletteKey,
    effectiveDarkroomPreset,
  });

  // Resets transient drafts when switching shots or after an undo/redo updates the manifest.
  useEffect(() => {
    setDragCaptionY(null);
    dragSessionRef.current = null;
    setDraftCaption(null);
    setDraftCueOffset(null);
    setDraftAudioGains({});
  }, [selectedShotId, manifestKey]);

  const shotCaptions = useMemo(() => {
    if (!timeline || !selectedResolvedShot) return [];
    return timeline.captions.filter(
      (c) => c.endFrame > selectedResolvedShot.startFrame && c.startFrame < selectedResolvedShot.endFrame,
    );
  }, [timeline, selectedResolvedShot]);

  const shotAudioCues = useMemo(() => {
    if (!timeline || !selectedResolvedShot) return [];
    return timeline.audioCues.filter(
      (a) => a.frame >= selectedResolvedShot.startFrame && a.frame < selectedResolvedShot.endFrame,
    );
  }, [timeline, selectedResolvedShot]);

  const selectedStill = selectedResolvedShot ? stills[selectedResolvedShot.id] : undefined;

  const activeCapIdx = useMemo(() => {
    if (!selectedResolvedShot || shotCaptions.length === 0) return 0;
    const picked = activeCapIndexByShot[selectedResolvedShot.id];
    if (picked !== undefined) {
      return Math.max(0, Math.min(shotCaptions.length - 1, picked));
    }
    const chosen = pickDefaultCaptionIndex(
      shotCaptions,
      selectedResolvedShot.startFrame,
      selectedStill?.frameIndex,
    );
    return Math.max(0, chosen);
  }, [selectedResolvedShot, shotCaptions, activeCapIndexByShot, selectedStill?.frameIndex]);

  const activeCaption = shotCaptions[activeCapIdx] ?? null;

  const committedCaptionY =
    typeof selectedManifestShot?.params?.captionY === "number"
      ? selectedManifestShot.params.captionY
      : yBounds.defaultY;
  const liveCaptionY = dragCaptionY ?? committedCaptionY;

  const activeCaptionDanger = shotCaptions.length > 0 && isCaptionInDangerZone(liveCaptionY, isWide);

  const anyHudCollision = useMemo(() => {
    if (activeCaptionDanger) return true;
    if (snapshot?.hudCheck && !snapshot.hudCheck.passed) return true;
    if (!manifest) return false;
    return manifest.shots.some(
      (s) => typeof s.params?.captionY === "number" && isCaptionInDangerZone(s.params.captionY, isWide),
    );
  }, [activeCaptionDanger, snapshot?.hudCheck, manifest, isWide]);

  const selectedShotName = selectedResolvedShot ? formatShotName(selectedResolvedShot.id) : "Shot";
  const filmTitle = film.title?.trim() || (manifest?.title ? manifest.title : formatShotName(manifest?.id ?? film.id));

  const {
    updateShotGround,
    toggleCutFlash,
    updateDarkroomFinish,
    commitWordCueOffset,
    commitCaptionY,
    resetCaptionY,
    commitCaptionText,
    commitAudioGain,
  } = useCinemaManifestActions({
    film,
    format,
    manifest,
    selectedManifestShot,
    selectedShotName,
    effectiveDarkroom,
    committedCaptionY,
    readOnly,
    onCommit,
    onFlashTriggered: () => {
      setFlashPulsing(false);
      requestAnimationFrame(() => setFlashPulsing(true));
    },
    onClearShotClip: () => setShotClip(null),
  });

  // Selects a shot by index and moves Studio's playhead to that shot's start frame.
  const selectShotByIndex = (index: number) => {
    const target = resolvedShots[index];
    if (!target) return;
    setSelectedShotId(target.id);
    setShotClip(null);
    onSeekFrame(target.startFrame);
  };

  // Renders only the selected shot as an MP4 clip via the fast Cinema endpoint.
  const runSingleShotPreview = async () => {
    if (!selectedResolvedShot || !manifest) return;
    setRenderingShot(true);
    setError(null);
    try {
      setShotClip(await cinemaShotRender<ShotClipResult>({ slug: film.id, format, shotId: selectedResolvedShot.id, manifest }));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenderingShot(false);
    }
  };

  // Cleans up any active window-level pointer listeners if the panel unmounts mid-drag.
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);

  // Starts a single-undo pointer drag gesture on the six-dot caption grip using window listeners so moves never drop.
  const handleGripPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (readOnly || !stageRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    dragCleanupRef.current?.();

    const session = createCaptionDragSession(committedCaptionY, isWide, commitCaptionY);
    dragSessionRef.current = session;
    setDragCaptionY(committedCaptionY);

    const onMove = (moveEvent: PointerEvent) => {
      const stageEl = stageRef.current;
      if (!stageEl) return;
      const nextY = session.move(moveEvent.clientY, stageEl.getBoundingClientRect(), frameHeight);
      setDragCaptionY(nextY);
    };

    const finish = (canceled: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      dragCleanupRef.current = null;
      dragSessionRef.current = null;
      if (canceled) {
        session.cancel();
      } else {
        session.end();
      }
      setDragCaptionY(null);
    };

    const onUp = () => finish(false);
    const onCancel = () => finish(true);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    dragCleanupRef.current = () => finish(true);
  };

  const handleGripKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (readOnly) return;
    const step = e.shiftKey ? yBounds.step * 5 : yBounds.step;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      commitCaptionY(nudgeCaptionY(committedCaptionY, -step, isWide));
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      commitCaptionY(nudgeCaptionY(committedCaptionY, step, isWide));
    } else if (e.key === "Home") {
      e.preventDefault();
      commitCaptionY(yBounds.min);
    } else if (e.key === "End") {
      e.preventDefault();
      commitCaptionY(yBounds.max);
    }
  };

  // Cycles to the next caption line inside the current shot and preserves the user's pick.
  const cycleShotCaption = () => {
    if (!selectedResolvedShot || shotCaptions.length <= 1) return;
    setDraftCaption(null);
    setActiveCapIndexByShot((prev) => ({
      ...prev,
      [selectedResolvedShot.id]: (activeCapIdx + 1) % shotCaptions.length,
    }));
  };

  // Marks one caption line as active in the current shot when focused from the Text tab.
  const selectShotCaption = (index: number) => {
    if (!selectedResolvedShot) return;
    setActiveCapIndexByShot((prev) => ({
      ...prev,
      [selectedResolvedShot.id]: index,
    }));
  };

  const isDraggingCaption = dragCaptionY !== null;
  const showOverlayGuide = showSafeGuide || isDraggingCaption || activeCaptionDanger;

  const isWordCued = selectedManifestShot?.startCue.kind === "word";
  const wordCueOffset =
    selectedManifestShot?.startCue.kind === "word"
      ? draftCueOffset ?? (selectedManifestShot.startCue.offsetSec ?? 0)
      : 0;
  const displayedCue: CueRef | null = selectedManifestShot
    ? selectedManifestShot.startCue.kind === "word"
      ? { ...selectedManifestShot.startCue, offsetSec: wordCueOffset }
      : selectedManifestShot.startCue
    : null;

  const captionTopPct = Math.max(10, Math.min(92, (liveCaptionY / frameHeight) * 100));

  return {
    snapshot,
    loading,
    error,
    activeTab,
    setActiveTab,
    showSafeGuide,
    setShowSafeGuide,
    renderingShot,
    shotClip,
    setShotClip,
    stageRef,
    draftCaption,
    setDraftCaption,
    setDraftCueOffset,
    draftAudioGains,
    setDraftAudioGains,
    flashPulsing,
    setFlashPulsing,
    manifest,
    timeline,
    effectiveDarkroom,
    resolvedShots,
    selectedIdx,
    selectedResolvedShot,
    selectedManifestShot,
    liveShotId,
    isWide,
    yBounds,
    paletteEntries,
    visibleWindow,
    stills,
    shotCaptions,
    shotAudioCues,
    selectedStill,
    activeCapIdx,
    activeCaption,
    committedCaptionY,
    liveCaptionY,
    activeCaptionDanger,
    anyHudCollision,
    selectedShotName,
    filmTitle,
    selectShotByIndex,
    updateShotGround,
    toggleCutFlash,
    updateDarkroomFinish,
    commitWordCueOffset,
    resetCaptionY,
    commitCaptionText,
    commitAudioGain,
    runSingleShotPreview,
    handleGripPointerDown,
    handleGripKeyDown,
    cycleShotCaption,
    selectShotCaption,
    isDraggingCaption,
    showOverlayGuide,
    isWordCued,
    wordCueOffset,
    displayedCue,
    captionTopPct,
  };
}
