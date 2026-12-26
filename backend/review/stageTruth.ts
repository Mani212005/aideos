/**
 * File Description: Reports the compiled Three camera's motion in the reviewed crop.
 * Inputs and outputs: per-output film facts and optional narration -> camera facts and review text.
 * Used by: backend/geminiReview/facts.ts and backend/geminiReview/types.ts.
 */
import type { FilmFacts, ReviewViewport } from "./source";
import type { Narration } from "./speech";

export interface StageTruth {
  renderer: "three";
  format: "long" | "reel";
  viewport: ReviewViewport;
  fps: number;
  camera: { moves: number; maxSpeedWidthsPerSec: number };
}

// Only a Three stage supplies a compiled camera projected into the reviewed viewport.
export function stageTruth(facts: FilmFacts, _narration: Narration | null): StageTruth | undefined {
  if (!facts.viewport || !facts.format) return undefined;
  return {
    renderer: "three", format: facts.format, viewport: facts.viewport, fps: facts.fps,
    camera: { moves: facts.camera.moves.length, maxSpeedWidthsPerSec: facts.camera.maxSpeed },
  };
}

// Keep the crop with the measurement so a reviewer can distinguish the long and reel cuts.
export function stageTruthText(truth: StageTruth): string {
  const { format, viewport, camera } = truth;
  return `Compiled camera in the ${format} output (${viewport.width}x${viewport.height}) made ${camera.moves} moves. Peak speed was ${Math.round(camera.maxSpeedWidthsPerSec * 100)}% of the output width per second. Pixel visibility and occlusion were not measured.`;
}
