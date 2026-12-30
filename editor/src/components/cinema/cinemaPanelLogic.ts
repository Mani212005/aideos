/**
 * File Description: Pure browser-safe layout, naming, scrubber windowing, and caption-drag math for the Deck Flip Cinema Shots panel.
 * Inputs and outputs: Cinema shot IDs, pointer coordinates, manifest bounds -> human-readable labels, visible scrubber slice, clamped captionY, and single-undo drag sessions.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx, backend/preview/cinemaPanelLogic.test.ts.
 */

import type { CueRef } from "../../../../backend/cinema/schema";

/** Vertical caption placement bounds and HUD danger line for a Cinema format. */
export interface CaptionYBounds {
  min: number;
  max: number;
  defaultY: number;
  step: number;
  dangerY: number;
}

/** Bounding rect slice needed to convert pointer Y coordinates into frame Y pixels. */
export interface StageRectLike {
  top: number;
  height: number;
}

/** Visible window of shot indices for the top scrubber strip. */
export interface ScrubberWindow {
  start: number;
  end: number;
  indices: number[];
}

/** Converts a raw shot id (such as "billing-dock" or "cartridge_swap") into a plain readable label. */
export function formatShotName(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return "Shot";
  const numbered = /^s(?:hot)?[-_\s]?(\d+)$/i.exec(trimmed);
  if (numbered) return `Shot ${Number(numbered[1])}`;
  const words = trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[-_\s]+/)
    .filter(Boolean);
  if (words.length === 0) return "Shot";
  return words
    .map((word, index) => {
      if (word.length >= 2 && word === word.toUpperCase() && /[A-Z]/.test(word)) return word;
      const lower = word.toLowerCase();
      return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(" ");
}

/** Converts a palette key (such as "cobalt" or "warm-ivory") into a readable colour name. */
export function formatGroundName(key: string): string {
  return formatShotName(key);
}

/** Converts a raw audio cue id/kind into a plain readable sound label. */
export function formatAudioCueLabel(id: string, kind: string): string {
  const stripped = id.replace(/^sfx[-_]?/i, "");
  const name = formatShotName(stripped || kind);
  return name;
}

/** Formats a shot's start cue in plain language without raw schema jargon. */
export function formatCueShort(cue: CueRef): string {
  if (cue.kind === "word") {
    const off = cue.offsetSec ?? 0;
    const suffix = Math.abs(off) >= 0.005 ? ` ${off > 0 ? "+" : ""}${off.toFixed(2)}s` : "";
    return `On "${cue.word}"${suffix}`;
  }
  if (cue.kind === "phrase") {
    const off = cue.offsetSec ?? 0;
    const suffix = Math.abs(off) >= 0.005 ? ` ${off > 0 ? "+" : ""}${off.toFixed(2)}s` : "";
    return `On "${cue.phrase}"${suffix}`;
  }
  if (cue.kind === "beat") {
    const off = cue.offsetSec ?? 0;
    const suffix = Math.abs(off) >= 0.005 ? ` ${off > 0 ? "+" : ""}${off.toFixed(2)}s` : "";
    return `Beat ${cue.beat}${suffix}`;
  }
  if (cue.kind === "time") {
    return cue.sec === 0 ? "Starts film" : `At ${cue.sec.toFixed(2)}s`;
  }
  if (cue.kind === "afterShot") {
    return `After ${formatShotName(cue.shotId)}`;
  }
  if (cue.kind === "shotStart") {
    return `With ${formatShotName(cue.shotId)}`;
  }
  return `End of ${formatShotName(cue.shotId)}`;
}

/** Returns the caption vertical bounds and safe-area danger threshold for wide (16:9) or tall (9:16) Cinema formats. */
export function captionYBounds(isWide: boolean): CaptionYBounds {
  if (isWide) {
    return { min: 760, max: 1000, defaultY: 929, step: 4, dangerY: 957 };
  }
  return { min: 880, max: 1145, defaultY: 1122, step: 4, dangerY: 1140 };
}

/** Snaps and clamps a raw caption Y value to the valid format range. */
export function clampCaptionY(y: number, isWide: boolean): number {
  const b = captionYBounds(isWide);
  if (!Number.isFinite(y)) return b.defaultY;
  const snapped = Math.round(y / b.step) * b.step;
  return Math.max(b.min, Math.min(b.max, snapped));
}

/** Maps a pointer clientY over the rendered still stage to a clamped caption Y coordinate in reference pixels. */
export function captionYFromPointer(
  clientY: number,
  stageRect: StageRectLike,
  frameHeight: number,
  isWide: boolean,
): number {
  const safeHeight = Math.max(1, stageRect.height);
  const frac = (clientY - stageRect.top) / safeHeight;
  return clampCaptionY(frac * frameHeight, isWide);
}

/** Nudges caption Y up or down by deltaPx (for keyboard arrow adjustments) and clamps to valid bounds. */
export function nudgeCaptionY(currentY: number, deltaPx: number, isWide: boolean): number {
  const b = captionYBounds(isWide);
  const next = currentY + deltaPx;
  if (deltaPx > 0 && next >= b.max) return b.max;
  if (deltaPx < 0 && next <= b.min) return b.min;
  return clampCaptionY(next, isWide);
}

/** Returns true when a caption Y coordinate sits inside or clips the bottom player/platform safe zone. */
export function isCaptionInDangerZone(captionY: number, isWide: boolean): boolean {
  return captionY >= captionYBounds(isWide).dangerY;
}

/** Stateful helper guaranteeing that one pointer drag gesture commits at most one undo step on release. */
export interface CaptionDragSession {
  currentY: () => number;
  move: (clientY: number, stageRect: StageRectLike, frameHeight: number) => number;
  end: () => boolean;
  cancel: () => void;
}

/** Creates a single-gesture caption drag session that tracks live moves and commits once on release if changed. */
export function createCaptionDragSession(
  initialY: number,
  isWide: boolean,
  onCommitOnce: (finalY: number) => void,
): CaptionDragSession {
  let latestY = initialY;
  let finished = false;
  return {
    currentY: () => latestY,
    move: (clientY, stageRect, frameHeight) => {
      if (finished) return latestY;
      latestY = captionYFromPointer(clientY, stageRect, frameHeight, isWide);
      return latestY;
    },
    end: () => {
      if (finished) return false;
      finished = true;
      if (latestY === initialY) return false;
      onCommitOnce(latestY);
      return true;
    },
    cancel: () => {
      finished = true;
    },
  };
}

/** Computes a sliding window of up to `visibleCount` shot indices centered on `selectedIdx`. */
export function scrubberWindow(total: number, selectedIdx: number, visibleCount = 5): ScrubberWindow {
  if (total <= 0) return { start: 0, end: 0, indices: [] };
  const clampedIdx = Math.max(0, Math.min(total - 1, selectedIdx));
  if (total <= visibleCount) {
    return {
      start: 0,
      end: total,
      indices: Array.from({ length: total }, (_, i) => i),
    };
  }
  const half = Math.floor(visibleCount / 2);
  const start = Math.max(0, Math.min(total - visibleCount, clampedIdx - half));
  const end = start + visibleCount;
  return {
    start,
    end,
    indices: Array.from({ length: visibleCount }, (_, i) => start + i),
  };
}

/** Clamps a word-cue offset in seconds to its true [-1.0, 1.0] bounds with two decimal places. */
export function clampCueOffset(offsetSec: number): number {
  if (!Number.isFinite(offsetSec)) return 0;
  return Number(Math.max(-1.0, Math.min(1.0, offsetSec)).toFixed(2));
}

/** Frame range of one caption line used to choose which caption the still bar opens on. */
export interface CaptionFrameSpan {
  startFrame: number;
  endFrame: number;
}

/**
 * Picks the initial caption index for a shot's on-still caption bar:
 * 1) the caption on screen at `stillFrameIndex`,
 * 2) else the first caption starting inside the shot (`startFrame >= shotStartFrame`),
 * 3) else the first overlapping caption (`0`), or `-1` when the shot has no captions.
 */
export function pickDefaultCaptionIndex(
  shotCaptions: ReadonlyArray<CaptionFrameSpan>,
  shotStartFrame: number,
  stillFrameIndex?: number | null,
): number {
  if (shotCaptions.length === 0) return -1;
  if (typeof stillFrameIndex === "number" && Number.isFinite(stillFrameIndex)) {
    const atStill = shotCaptions.findIndex(
      (c) => c.startFrame <= stillFrameIndex && stillFrameIndex < c.endFrame,
    );
    if (atStill >= 0) return atStill;
  }
  const startsInside = shotCaptions.findIndex((c) => c.startFrame >= shotStartFrame);
  if (startsInside >= 0) return startsInside;
  return 0;
}

/** Inputs that determine whether a cached shot still needs to be re-rendered. */
export interface ShotStillSignatureInput {
  filmId: string;
  format: string;
  width: number;
  height: number;
  shotId: string;
  startFrame: number;
  endFrame: number;
  ground: string;
  flashOnCut: boolean;
  camera?: unknown;
  params?: unknown;
  paletteKey: string;
  darkroomPreset?: string | null;
}

/** Computes a stable cache signature for one Cinema shot's rendered still, including its effective Darkroom finish. */
export function shotStillSignature(input: ShotStillSignatureInput): string {
  const finish = input.darkroomPreset ?? "none";
  return `${input.filmId}:${input.format}:${input.width}x${input.height}:${input.shotId}:${input.startFrame}-${input.endFrame}:${input.ground}:${String(input.flashOnCut)}:${JSON.stringify(input.camera ?? [])}:${JSON.stringify(input.params ?? {})}:${input.paletteKey}:${finish}`;
}
