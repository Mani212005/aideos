/**
 * File Description: Deterministic heuristics for picking screenplay animated primitives and
 * shot-level visual strategies from beat narration, visual directions and on-screen copy.
 * Browser-safe (no Node imports) so backend/scriptIntake.ts can run in both Studio and backend.
 * Inputs and outputs: screenplay beat text and recent visuals -> deterministic primitive or shot visual choice.
 * Used by: backend/pipeline/design.ts, backend/pipeline/deviceData.ts, backend/pipeline/visualChoices.ts, backend/scriptIntake.ts, backend/eval/shotVisualEval.test.ts.
 */

import { narrationSupportsVisual } from "./shotVisualCues";
import type { ShotVisual } from "./shotVisualTypes";

export { SHOT_VISUALS } from "./shotVisualTypes";
export type { ShotVisual } from "./shotVisualTypes";

/** The 7 animated primitives in the design system closed set. */
export const ANIMATED_PRIMITIVES = [
  "TextReveal",
  "StatCounter",
  "CodeBlock",
  "Card",
  "Divider",
  "IconLabel",
  "ProgressBar",
] as const;

export type AnimatedPrimitive = (typeof ANIMATED_PRIMITIVES)[number];

/** Device visuals that assert data the narration must carry. */
export const SHOT_COMPLEX_VISUALS: readonly ShotVisual[] = [
  "StatCounter",
  "TokenStrip",
  "Plot",
  "MatrixGrid",
  "Distribution",
  "LayerStack",
  "ScaleBar",
] as const;

/** Beat state read by the deterministic shot-visual heuristic. */
export interface ShotVisualState {
  visual?: string;
  narration?: string;
  onscreen?: string[];
  activeVisuals?: string[];
  sceneTitle?: string;
  durationSec?: number;
  wantsFootage?: boolean;
}

/** Recorded shot-visual selection with provenance. */
export interface ShotVisualResult {
  visual: ShotVisual;
  source: "heuristic" | "look-plan";
  rawChoice?: string;
  fallbackReason?: string;
}

// Selects a shot-level visual deterministically using fast heuristic rules.
export function heuristicShotVisualSelection(state: ShotVisualState): ShotVisual {
  const narration = state.narration || "";
  const last = (state.activeVisuals || []).slice(-1)[0];
  return (
    SHOT_COMPLEX_VISUALS.find((v) => v !== last && narrationSupportsVisual(v, narration)) ?? "Text"
  );
}
