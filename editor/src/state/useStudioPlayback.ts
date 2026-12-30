/**
 * File Description: Format selection, playhead and preview sync, timeline clip selection and moment navigation for the open film in Studio.
 * Inputs and outputs: open film, duration, layered clips and stage setter -> format, preview controller, playhead state, seek/navigation callbacks and scene/selection descriptions.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Film } from "../../../src/dl/schema";
import { deliveryTimeline } from "../../../src/dl/delivery";
import type { Stage } from "../components/shell/StudioPath";
import { describeSelection, sceneAt, sceneStart } from "../components/chat/filmWords";
import type { Format } from "../formats";
import { usePreviewController } from "../preview/previewController";

interface UseStudioPlaybackInput {
  film: Film;
  /** The derived Short manifest when this film has one of its own, else null. */
  reelFilm: Film | null;
  longReady: boolean;
  shortReady: boolean;
  durationFrames: number;
  clips: Parameters<typeof describeSelection>[1];
  stage: Stage | "films";
  setStage: (view: Stage | "films") => void;
}

export function useStudioPlayback({ film, reelFilm, longReady, shortReady, durationFrames, clips, stage, setStage }: UseStudioPlaybackInput) {
  const shortOnly = film.production?.formats?.length === 1
    ? film.production.formats[0] === "reel"
    : film.soundtrack?.defaultScore?.format === "reel";
  const [choice, setChoice] = useState<{ id: string; format: Format }>();
  const defaultFormat: Format = shortOnly || (shortReady && !longReady) ? "reel" : "long";
  const format = choice?.id === film.id ? choice.format : defaultFormat;
  const selectFormat = useCallback(
    (next: Format) => {
      setChoice({ id: film.id, format: next });
    },
    [film.id],
  );

  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  // The one playhead of the open film: the native preview draws it, the timeline and the shortcuts drive it.
  const preview = usePreviewController();

  const activeFilm = format === "reel" && reelFilm ? reelFilm : film;

  // The delivered length of the format on screen: the story plus its compulsory end card (src/dl/delivery.ts).
  const deliveredFrames = useMemo(() => {
    try {
      return deliveryTimeline(activeFilm, format).totalFrames;
    } catch {
      return durationFrames;
    }
  }, [activeFilm, format, durationFrames]);

  /** Seek the preview and keep the timeline playhead in step. */
  const seekFrame = useCallback(
    (frame: number) => {
      const clamped = Math.max(0, Math.min(deliveredFrames - 1, Math.round(frame)));
      setCurrentFrame(clamped);
      preview.seekToFrame(clamped);
    },
    [deliveredFrames, preview],
  );

  /** Moves the playhead to the start of a scene. */
  const showScene = useCallback(
    (shotId: string) => {
      const start = sceneStart(film, shotId);
      if (start !== null) seekFrame(start);
      // What was chosen on the timeline is not what is spoken about any more.
      setSelectedClipIds([]);
    },
    [film, seekFrame],
  );

  // Keep the shell's frame and playing state in step with the preview's playhead.
  useEffect(() => {
    const offs = [
      preview.onFrameUpdate((frame) => setCurrentFrame(frame)),
      preview.onPlay(() => setIsPlaying(true)),
      preview.onPause(() => setIsPlaying(false)),
      preview.onEnded(() => setIsPlaying(false)),
    ];
    return () => offs.forEach((off) => off());
  }, [preview]);

  /** Puts a moment of the film on screen, standing still. */
  const lookAt = useCallback((second?: number) => {
    preview.pause();
    if (stage !== "cut") setStage("cut");
    if (second !== undefined) seekFrame(second * film.fps);
  }, [preview, stage, setStage, seekFrame, film.fps]);

  /** Plays the film from just before a moment, to see what changed there. */
  const watchFrom = useCallback((second: number) => {
    lookAt(Math.max(0, second - 0.5));
    preview.play();
  }, [lookAt, preview]);

  const scene = useMemo(() => sceneAt(film, currentFrame), [film, currentFrame]);
  const selection = useMemo(() => describeSelection(film, clips, selectedClipIds), [film, clips, selectedClipIds]);
  const atSec = currentFrame / film.fps;

  return {
    shortOnly,
    format,
    selectFormat,
    selectedClipIds,
    setSelectedClipIds,
    currentFrame,
    isPlaying,
    preview,
    deliveredFrames,
    seekFrame,
    showScene,
    lookAt,
    watchFrom,
    scene,
    selection,
    atSec,
  };
}
