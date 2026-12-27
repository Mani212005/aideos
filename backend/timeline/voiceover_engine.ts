/**
 * File Description: Voiceover Editing & Close-Gap Dependency Shift Engine (Phase L-4).
 * Implements OpenShot-grade audio clip manipulations:
 * - Splitting and trimming voiceover audio clips.
 * - Deleting audio sections leaving silent gaps (U-8).
 * - Close-Gap action that ripples following audio clips AND shifts dependent visual/subtitle clips (U-9).
 * This module stays free of Node-only imports so the editor bundle can use it in the browser;
 * PCM waveform extraction lives in ./waveform.ts because it shells out to ffmpeg.
 * Inputs and outputs: voiceover clips, split points, and trim bounds -> shifted dependent audio and caption clips.
 * Used by: backend/editPlanner/interpreter.ts.
 */

import type { LayeredFilm, Clip } from "../../src/dl/layeredSchema";
import { resolveLayerCollisions } from "./layer_engine";

/**
 * Split an audio clip at an exact playhead timestamp.
 */
export function splitAudioClip(
  film: LayeredFilm,
  clipId: string,
  playheadSec: number
): { film: LayeredFilm } {
  const clipIndex = film.clips.findIndex((c) => c.id === clipId);
  if (clipIndex === -1) {
    throw new Error(`Audio clip "${clipId}" not found in film`);
  }

  const clip = film.clips[clipIndex];
  if (clip.kind !== "audio") {
    throw new Error(`Clip "${clipId}" is of kind "${clip.kind}", not audio`);
  }

  const clipDur = clip.end - clip.start;
  const clipEndPos = clip.position + clipDur;

  if (playheadSec <= clip.position || playheadSec >= clipEndPos) {
    throw new Error(`Playhead at ${playheadSec.toFixed(2)}s is outside clip range [${clip.position}s..${clipEndPos.toFixed(2)}s]`);
  }

  const splitOffset = playheadSec - clip.position;
  const leftDur = Number(splitOffset.toFixed(3));

  const leftClip: Clip = {
    ...JSON.parse(JSON.stringify(clip)),
    id: `${clip.id}-part1`,
    position: clip.position,
    start: clip.start,
    end: Number((clip.start + leftDur).toFixed(3)),
  };

  const rightClip: Clip = {
    ...JSON.parse(JSON.stringify(clip)),
    id: `${clip.id}-part2`,
    position: Number(playheadSec.toFixed(3)),
    start: Number((clip.start + leftDur).toFixed(3)),
    end: clip.end,
  };

  const newClips = JSON.parse(JSON.stringify(film.clips)) as Clip[];
  newClips.splice(clipIndex, 1, leftClip, rightClip);

  return {
    film: { ...film, clips: newClips },
  };
}

/**
 * Delete a voiceover section leaving a silent gap (U-8).
 * Subsequent clips remain at their exact stored positions.
 */
export function deleteAudioSection(
  film: LayeredFilm,
  clipId: string
): { film: LayeredFilm } {
  const clipIndex = film.clips.findIndex((c) => c.id === clipId);
  if (clipIndex === -1) {
    throw new Error(`Clip "${clipId}" not found`);
  }

  const newClips = film.clips.filter((c) => c.id !== clipId);

  return {
    film: { ...film, clips: newClips },
  };
}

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

    // Case 3: Clip straddles across the gap -> trim its out-point to end at gap boundary
    const trimmedDur = Number((gapStartSec - clipStart).toFixed(3));
    if (trimmedDur > 0) {
      clip.end = Number((clip.start + trimmedDur).toFixed(3));
    }
  }

  // Resolve collisions once across every layer. The earliest clip on each layer anchors the pass
  // and everything after it ripples downstream, which is a single linear sweep per layer.
  const anchors: number[] = [];
  for (const layer of film.layers) {
    let earliest = -1;
    for (let i = 0; i < newClips.length; i++) {
      if (newClips[i].layerId !== layer.id) continue;
      if (earliest === -1 || newClips[i].position < newClips[earliest].position) earliest = i;
    }
    if (earliest !== -1) anchors.push(earliest);
  }

  return { film: { ...film, clips: resolveLayerCollisions(newClips, anchors) } };
}
