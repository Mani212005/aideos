/**
 * File Description: Pure synchronized dual-preview playback coordinator for Side-by-Side Comparison. Enforces strictly one audible soundtrack at a time and handles different film durations cleanly so when the shorter audible version ends, the longer version keeps playing all the way to its own end.
 * Inputs and outputs: two preview controller handles (old and now), their durations, sound selection, and playback callbacks -> seek, play/pause, and event binding helpers.
 * Used by: editor/src/components/versions/VersionCompareStage.tsx, backend/filmVersions/uiLogic.test.ts.
 */

export type CompareSoundSource = "old" | "now";

export interface ComparePreviewLike {
  play: () => void;
  pause: () => void;
  seekToFrame: (frame: number) => void;
  getCurrentFrame: () => number;
  getDurationFrames: () => number;
  setMuted: (muted: boolean) => void;
  onFrameUpdate: (cb: (frame: number) => void) => () => void;
  onPlay: (cb: () => void) => () => void;
  onPause: (cb: () => void) => () => void;
  onEnded: (cb: () => void) => () => void;
}

export interface CompareSyncCallbacks {
  onFrame: (frame: number) => void;
  onPlaying: (playing: boolean) => void;
}

/** Applies the strictly-one-sound-at-a-time rule to both preview controllers. */
export function applySingleSound(
  oldPreview: Pick<ComparePreviewLike, "setMuted">,
  nowPreview: Pick<ComparePreviewLike, "setMuted">,
  soundSource: CompareSoundSource,
  mutedAll: boolean,
): void {
  oldPreview.setMuted(mutedAll || soundSource !== "old");
  nowPreview.setMuted(mutedAll || soundSource !== "now");
}

/** Clamps a shared frame index into one preview's valid frame range. */
function clampFrameForDuration(frame: number, durationFrames: number): number {
  const limit = Math.max(1, Math.round(durationFrames));
  return Math.max(0, Math.min(limit - 1, Math.round(frame)));
}

/**
 * Wires both previews together so they play in lockstep, keep one soundtrack active,
 * and let the longer film keep playing after the shorter film reaches its end.
 */
export function bindCompareSync(
  oldPreview: ComparePreviewLike,
  nowPreview: ComparePreviewLike,
  options: {
    oldFallbackFrames: number;
    nowFallbackFrames: number;
    soundSource: CompareSoundSource;
    mutedAll: boolean;
  },
  callbacks: CompareSyncCallbacks,
): {
  seekBoth: (nextFrame: number) => void;
  startBoth: (fromFrame: number) => void;
  pauseBoth: () => void;
  getMaxFrames: () => number;
  dispose: () => void;
} {
  const oldDur = () => Math.max(1, oldPreview.getDurationFrames() || options.oldFallbackFrames);
  const nowDur = () => Math.max(1, nowPreview.getDurationFrames() || options.nowFallbackFrames);
  const getMaxFrames = () => Math.max(oldDur(), nowDur());

  let oldEnded = false;
  let nowEnded = false;
  let isPlaying = false;

  const isClockOwner = (side: CompareSoundSource): boolean => {
    const oDur = oldDur();
    const nDur = nowDur();
    // If one side already ended while the other is longer and still playing, the longer side owns the clock.
    if (oldEnded && !nowEnded && nDur > oDur) return side === "now";
    if (nowEnded && !oldEnded && oDur > nDur) return side === "old";
    // If current frame is already past one side's end, the longer side owns the clock.
    if (side === "old" && oDur < nDur && oldPreview.getCurrentFrame() >= oDur - 1 && nowPreview.getCurrentFrame() >= oDur - 1) {
      return false;
    }
    if (side === "now" && nDur < oDur && nowPreview.getCurrentFrame() >= nDur - 1 && oldPreview.getCurrentFrame() >= nDur - 1) {
      return false;
    }
    return side === options.soundSource;
  };

  const handleFrame = (side: CompareSoundSource, nextFrame: number) => {
    if (!isClockOwner(side)) return;
    callbacks.onFrame(nextFrame);
    const other = side === "old" ? nowPreview : oldPreview;
    const otherDuration = side === "old" ? nowDur() : oldDur();
    const otherEnded = side === "old" ? nowEnded : oldEnded;
    if (otherEnded) return;
    const target = clampFrameForDuration(nextFrame, otherDuration);
    if (Math.abs(other.getCurrentFrame() - target) > 2) {
      other.seekToFrame(target);
    }
  };

  const handleEnded = (side: CompareSoundSource) => {
    const oDur = oldDur();
    const nDur = nowDur();
    if (side === "old") {
      oldEnded = true;
      if (nDur > oDur && !nowEnded && nowPreview.getCurrentFrame() < nDur - 1) {
        // Shorter old film finished: keep Today playing all the way to its end!
        oldPreview.pause();
        return;
      }
    } else {
      nowEnded = true;
      if (oDur > nDur && !oldEnded && oldPreview.getCurrentFrame() < oDur - 1) {
        // Shorter current film finished: keep Old playing all the way to its end!
        nowPreview.pause();
        return;
      }
    }
    // Longest film reached its end -> stop both cleanly.
    isPlaying = false;
    oldPreview.pause();
    nowPreview.pause();
    callbacks.onPlaying(false);
  };

  const unsubs = [
    oldPreview.onFrameUpdate((f) => handleFrame("old", f)),
    nowPreview.onFrameUpdate((f) => handleFrame("now", f)),
    oldPreview.onPlay(() => {
      oldEnded = false;
      isPlaying = true;
      callbacks.onPlaying(true);
    }),
    nowPreview.onPlay(() => {
      nowEnded = false;
      isPlaying = true;
      callbacks.onPlaying(true);
    }),
    oldPreview.onPause(() => {
      if (isPlaying && !oldEnded && isClockOwner("old")) {
        isPlaying = false;
        callbacks.onPlaying(false);
      }
    }),
    nowPreview.onPause(() => {
      if (isPlaying && !nowEnded && isClockOwner("now")) {
        isPlaying = false;
        callbacks.onPlaying(false);
      }
    }),
    oldPreview.onEnded(() => handleEnded("old")),
    nowPreview.onEnded(() => handleEnded("now")),
  ];

  const seekBoth = (nextFrame: number) => {
    const maxF = getMaxFrames();
    const clamped = clampFrameForDuration(nextFrame, maxF);
    const oDur = oldDur();
    const nDur = nowDur();
    oldEnded = clamped >= oDur - 1;
    nowEnded = clamped >= nDur - 1;
    oldPreview.seekToFrame(clampFrameForDuration(clamped, oDur));
    nowPreview.seekToFrame(clampFrameForDuration(clamped, nDur));
    callbacks.onFrame(clamped);
  };

  const startBoth = (fromFrame: number) => {
    const maxF = getMaxFrames();
    const startAt = fromFrame >= maxF - 1 ? 0 : Math.max(0, Math.round(fromFrame));
    const oDur = oldDur();
    const nDur = nowDur();
    oldEnded = startAt >= oDur - 1;
    nowEnded = startAt >= nDur - 1;
    oldPreview.seekToFrame(clampFrameForDuration(startAt, oDur));
    nowPreview.seekToFrame(clampFrameForDuration(startAt, nDur));
    applySingleSound(oldPreview, nowPreview, options.soundSource, options.mutedAll);
    if (!oldEnded) oldPreview.play();
    if (!nowEnded) nowPreview.play();
    isPlaying = !oldEnded || !nowEnded;
    callbacks.onFrame(startAt);
    callbacks.onPlaying(isPlaying);
  };

  const pauseBoth = () => {
    isPlaying = false;
    oldPreview.pause();
    nowPreview.pause();
    callbacks.onPlaying(false);
  };

  return {
    seekBoth,
    startBoth,
    pauseBoth,
    getMaxFrames,
    dispose: () => {
      for (const unsub of unsubs) unsub();
    },
  };
}
