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
import { minClipDuration, resolveLayerCollisions, round3 } from "./layer_engine";

/**
 * Close an audio gap at gapStartSec of length gapLengthSec (U-9).
 * Shifts all following audio clips left by gapLengthSec AND shifts all dependent
 * animation, text, and subtitle clips positioned after gapStartSec left by the same amount.
 */
export function closeAudioGapWithDependencies(
  film: LayeredFilm,
  gapStartSec: number,
  gapLengthSec: number
): { film: LayeredFilm } {
  if (gapLengthSec <= 0) {
    return { film };
  }

  const gapEndSec = gapStartSec + gapLengthSec;
  const newClips = JSON.parse(JSON.stringify(film.clips)) as Clip[];

  for (let i = 0; i < newClips.length; i++) {
    const clip = newClips[i];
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
        ? Number(gapStartSec.toFixed(3))
        : Number(Math.max(gapStartSec, oldPos - gapLengthSec).toFixed(3));

      clip.position = newPos;

      continue;
    }

    // Case 3: Clip straddles across the gap. When it runs past the gap too, shorten it by the gap
    // instead of chopping its whole tail off; otherwise trim its out-point to the gap boundary.
    // Never shorten a clip below its minimum duration (0.5 s for scenes).
    const targetDur = clipEnd > gapEndSec + 0.001
      ? round3(clipDur - gapLengthSec)
      : round3(gapStartSec - clipStart);
    const minDur = minClipDuration(clip);
    const trimmedDur = clipDur >= minDur ? Math.min(clipDur, Math.max(targetDur, minDur)) : targetDur;
    if (trimmedDur > 0) {
      clip.end = round3(clip.start + trimmedDur);
    }
  }

  // Resolve collisions once across every layer. The earliest clip on each layer anchors the pass
  // and everything after it ripples downstream, which is a single linear sweep per layer. Two clips
  // that overlapped before the gap closed and moved by the same amount keep their overlap; an overlap the ripple made is pushed apart.
  const anchors: number[] = [];
  for (const layer of film.layers) {
    let earliest = -1;
    for (let i = 0; i < newClips.length; i++) {
      if (newClips[i].layerId !== layer.id) continue;
      if (earliest === -1 || newClips[i].position < newClips[earliest].position) earliest = i;
    }
    if (earliest !== -1) anchors.push(earliest);
  }

  return { film: { ...film, clips: resolveLayerCollisions(newClips, anchors, film.clips) } };
}
