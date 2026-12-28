/**
 * File Description: Voiceover Editing & Close-Gap Dependency Shift Engine (Phase L-4).
 * Implements the Close-Gap action that ripples following audio clips AND shifts dependent
 * visual/subtitle clips (U-9).
 * This module stays free of Node-only imports so the editor bundle can use it in the browser;
 * PCM waveform extraction lives in ./waveform.ts because it shells out to ffmpeg.
 * Inputs and outputs: a gap start and length -> shifted dependent audio and caption clips.
 * Used by: backend/editPlanner/interpreter.ts.
 */

import type { LayeredFilm, Clip } from "../../src/dl/layeredSchema";
import { MIN_SCENE_DURATION_SEC } from "../../src/dl/schema";
import { splitPieceId } from "../../src/dl/validateLayeredFilm";
import { TimelineEditError, clipDuration, minClipDuration, resolveLayerCollisions, round3 } from "./layer_engine";
import { generateUUID } from "./updates";

const EPS = 1e-4;

/**
 * Cut `[cutStart, cutEnd]` out of every scene (`kind === "animation"`) on every lane in one place.
 * Keeps scenes contiguous and synced with the voice: if either side of an interior cut would be shorter
 * than MIN_SCENE_DURATION_SEC, the scene stays whole and shortens by what the cut took; if less than the
 * minimum of the whole scene remains, its rest goes to the scene beside it on the same lane (preferring
 * the preceding scene so later scenes never shift against the voice). Refuses when no neighbour can take it.
 */
function cutScenesInSpan(film: LayeredFilm, cutStart: number, cutEnd: number): Clip[] {
  const gap = round3(cutEnd - cutStart);
  const byLayer = new Map<string, Clip[]>();
  for (const clip of film.clips) {
    if (clip.kind !== "animation") continue;
    const list = byLayer.get(clip.layerId) ?? [];
    list.push(JSON.parse(JSON.stringify(clip)) as Clip);
    byLayer.set(clip.layerId, list);
  }

  const result: Clip[] = [];
  for (const [layerId, laneClips] of byLayer.entries()) {
    const layer = film.layers.find((l) => l.id === layerId);
    laneClips.sort((a, b) => a.position - b.position);

    if (layer?.locked && laneClips.some((c) => c.position + clipDuration(c) > cutStart + EPS)) {
      throw new TimelineEditError(
        `Cut rejected: layer "${layer.label}" is locked. Unlock the layer to edit its clips.`,
      );
    }

    const pieces: Clip[] = [];
    for (const clip of laneClips) {
      const cStart = clip.position;
      const cDur = clipDuration(clip);
      const cEnd = round3(cStart + cDur);

      if (cEnd <= cutStart + EPS) {
        pieces.push(clip);
        continue;
      }

      if (cStart >= cutEnd - EPS) {
        clip.position = Math.max(0, round3(cStart - gap));
        pieces.push(clip);
        continue;
      }

      const left = Math.max(0, round3(Math.min(cEnd, cutStart) - cStart));
      const right = Math.max(0, round3(cEnd - Math.max(cStart, cutEnd)));
      const surviving = round3(left + right);
      if (surviving <= EPS) continue;

      const taken = round3(cDur - surviving);

      if (left >= MIN_SCENE_DURATION_SEC && right >= MIN_SCENE_DURATION_SEC) {
        const suffix = generateUUID().slice(-4);
        const makeHalf = (half: "a" | "b", overrides: Pick<Clip, "position" | "start" | "end">): Clip => {
          const clone = JSON.parse(JSON.stringify(clip)) as Clip;
          if (clone.kind === "animation") {
            clone.payload.shotId = `${clone.payload.shotId ?? clip.id}-${half}${suffix}`;
          }
          return { ...clone, ...overrides, id: splitPieceId(clip.id, half, suffix), linkedClipId: null };
        };
        const leftEnd = round3(clip.start + left);
        const rightStart = round3(clip.start + round3(cutEnd - cStart));
        pieces.push(
          makeHalf("a", { position: cStart, start: clip.start, end: leftEnd }),
          makeHalf("b", { position: round3(cutStart), start: rightStart, end: clip.end }),
        );
        continue;
      }

      const newPos = left > EPS ? cStart : round3(cutStart);
      if (left <= EPS || (left < MIN_SCENE_DURATION_SEC && right >= MIN_SCENE_DURATION_SEC)) {
        clip.position = newPos;
        clip.start = round3(clip.start + taken);
      } else {
        clip.position = newPos;
        clip.end = round3(clip.start + surviving);
      }
      pieces.push(clip);
    }

    for (;;) {
      const idx = pieces.findIndex((p) => round3(clipDuration(p)) < MIN_SCENE_DURATION_SEC);
      if (idx === -1) break;
      const sliver = pieces[idx];
      const sliverStart = sliver.position;
      const sliverLen = round3(clipDuration(sliver));
      const sliverEnd = round3(sliverStart + sliverLen);

      const prev = idx > 0 ? pieces[idx - 1] : null;
      const next = idx + 1 < pieces.length ? pieces[idx + 1] : null;
      const prevTouches = prev !== null && Math.abs(round3(prev.position + clipDuration(prev)) - sliverStart) <= 0.01;
      const nextTouches = next !== null && Math.abs(sliverEnd - next.position) <= 0.01;

      if (prev && prevTouches) {
        const grownLen = round3(sliverEnd - prev.position);
        prev.end = round3(prev.start + grownLen);
        pieces.splice(idx, 1);
      } else if (next && nextTouches) {
        const nextEnd = round3(next.position + clipDuration(next));
        const grownLen = round3(nextEnd - sliverStart);
        const extra = round3(grownLen - clipDuration(next));
        next.position = sliverStart;
        if (next.start >= extra) {
          next.start = round3(next.start - extra);
        } else {
          next.end = round3(next.end + (extra - next.start));
          next.start = 0;
        }
        pieces.splice(idx, 1);
      } else {
        throw new TimelineEditError(
          "This cut would leave a scene shorter than half a second.",
          "min-duration",
        );
      }
    }

    if (laneClips.length > 0 && pieces.length === 0) {
      throw new TimelineEditError(
        "This cut would remove every scene from the film.",
        "min-duration",
      );
    }

    result.push(...pieces);
  }

  return result;
}

/**
 * Close an audio gap at gapStartSec of length gapLengthSec (U-9).
 * Shifts all following audio clips left by gapLengthSec AND updates dependent
 * animation, text, and subtitle clips so picture and voice stay in sync.
 */
export function closeAudioGapWithDependencies(
  film: LayeredFilm,
  gapStartSec: number,
  gapLengthSec: number
): { film: LayeredFilm } {
  if (gapLengthSec <= 0) {
    return { film };
  }

  const gapEndSec = round3(gapStartSec + gapLengthSec);
  const sceneClips = cutScenesInSpan(film, gapStartSec, gapEndSec);

  const beforeNonScene = film.clips.filter((c) => c.kind !== "animation");
  const nonSceneClips = JSON.parse(JSON.stringify(beforeNonScene)) as Clip[];

  for (let i = 0; i < nonSceneClips.length; i++) {
    const clip = nonSceneClips[i];
    const clipStart = clip.position;
    const clipDur = clip.end - clip.start;
    const clipEnd = clipStart + clipDur;

    // Case 1: Clip ends before the gap -> untouched
    if (clipEnd <= gapStartSec + 0.001) {
      continue;
    }

    // Case 2: Clip starts at or after gapStartSec -> shift left by gapLengthSec or snap to gapStartSec
    if (clipStart >= gapStartSec - 0.001) {
      const oldPos = clip.position;
      // If clip started inside the gap (between gapStart and gapEnd), it lands at gapStartSec
      // If clip started after the gap (>= gapEnd), it shifts left by gapLengthSec
      const newPos = clipStart < gapEndSec
        ? round3(gapStartSec)
        : round3(Math.max(gapStartSec, oldPos - gapLengthSec));

      clip.position = newPos;
      continue;
    }

    // Case 3: Clip straddles across the gap. When it runs past the gap too, shorten it by the gap
    // instead of chopping its whole tail off; otherwise trim its out-point to the gap boundary.
    const targetDur = clipEnd > gapEndSec + 0.001
      ? round3(clipDur - gapLengthSec)
      : round3(gapStartSec - clipStart);
    const minDur = minClipDuration(clip);
    const trimmedDur = clipDur >= minDur ? Math.min(clipDur, Math.max(targetDur, minDur)) : targetDur;
    if (trimmedDur > 0) {
      clip.end = round3(clip.start + trimmedDur);
    }
  }

  // Resolve collisions once across every non-scene layer. The earliest clip on each layer anchors the pass
  // and everything after it ripples downstream, which is a single linear sweep per layer. Two clips
  // that overlapped before the gap closed and moved by the same amount keep their overlap; an overlap the ripple made is pushed apart.
  const anchors: number[] = [];
  for (const layer of film.layers) {
    let earliest = -1;
    for (let i = 0; i < nonSceneClips.length; i++) {
      if (nonSceneClips[i].layerId !== layer.id) continue;
      if (earliest === -1 || nonSceneClips[i].position < nonSceneClips[earliest].position) earliest = i;
    }
    if (earliest !== -1) anchors.push(earliest);
  }

  const resolvedNonScene = resolveLayerCollisions(nonSceneClips, anchors, beforeNonScene);
  const combined = [...resolvedNonScene, ...sceneClips];
  const survivingIds = new Set(combined.map((c) => c.id));
  for (const clip of combined) {
    if (clip.linkedClipId && !survivingIds.has(clip.linkedClipId)) {
      clip.linkedClipId = null;
    }
  }

  return { film: { ...film, clips: combined } };
}
