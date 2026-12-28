/**
 * File Description: A fake measured narration for tests: one segment per duration, laid end to end with a gap between them, and the length of each shot that follows from it.
 * Inputs and outputs: the duration of each segment (and the gap) -> segments and shot durations as the audio stage reports them.
 * Used by: backend/pipeline/pipeline.test.ts, backend/pipeline/design_visuals.test.ts.
 */

import type { SegmentAudioInfo } from "../audio";

/** Builds a narration spine of the given per-segment durations, laid end to end with gaps. */
export function spine(durations: number[], gapSec = 0.2): { segments: SegmentAudioInfo[]; shotDurations: number[] } {
  const segments: SegmentAudioInfo[] = [];
  let cursor = 0;
  durations.forEach((duration, i) => {
    segments.push({ text: `segment ${i}`, duration, startOffset: cursor, words: [], utterances: [] });
    cursor += duration + (i < durations.length - 1 ? gapSec : 0);
  });
  const shotDurations = segments.map((seg, i) => {
    const next = segments[i + 1];
    return (next ? next.startOffset : cursor) - seg.startOffset;
  });
  return { segments, shotDurations };
}
