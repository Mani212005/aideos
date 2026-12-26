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

/** Beat state read by the deterministic primitive heuristic. */
export interface PrimitiveSelectionState {
  visual?: string;
  narration?: string;
  onscreen?: string[];
  sceneTitle?: string;
}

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

// Selects the most appropriate primitive deterministically using fast heuristic rules.
export function heuristicPrimitiveSelection(state: PrimitiveSelectionState): AnimatedPrimitive {
  const parts: string[] = [];
  if (state.visual) parts.push(state.visual);
  if (state.narration) parts.push(state.narration);
  if (state.onscreen && state.onscreen.length > 0) parts.push(...state.onscreen);
  const combined = parts.join(" ").toLowerCase();

  // 1. Explicit Card detection: if the cue explicitly calls for a card/panel
  const hasExplicitCard =
    /\b(container card|feature card|summary card|info card|overview card|property panel|module card|data card)\b/i.test(
      combined,
    );
  if (hasExplicitCard) {
    return "Card";
  }

  // 2. CodeBlock detection: code snippets, terminal commands, shell scripts, programming constructs
  const hasCodeKeywords =
    /```|`[^`]+`|\b(npm|pnpm|yarn|pip|cargo|git|curl|docker|bash|zsh|sh|cli|terminal|stdout|stdin|stderr)\b/.test(
      combined,
    ) ||
    /\b(function|const|let|var|def|class|interface|import|export|return|async|await|console\.log|println!)\b/.test(
      combined,
    ) ||
    /\b(code snippet|source code|terminal command|syntax|codeblock|code block|function signature)\b/.test(
      combined,
    );
  if (hasCodeKeywords) {
    return "CodeBlock";
  }

  // 3. StatCounter detection: numerical quantities, metrics, percentages, multipliers, benchmarks
  const hasQuantity =
    /\b\d+(?:\.\d+)?\s*(?:%|percent\b|x\b|times\b|ms\b|fps\b|gb\b|mb\b|tb\b|k\b|m\b|b\b|billion\b|million\b|trillion\b)/i.test(
      combined,
    ) ||
    /\b(two|three|four|five|ten|twenty|fifty|hundred)\s*(?:to\s+\w+\s*)?times\b/i.test(combined) ||
    /\b(speedup|latency|throughput|accuracy score|benchmark|reduction by|gain of)\s+\d+/i.test(combined);
  if (hasQuantity) {
    return "StatCounter";
  }

  // 4. ProgressBar detection: progress, steps, stages, completion ratio, sequence advancement
  const hasProgress =
    /\b(progress|progress bar|completion|percentage complete|loading state|pipeline progress)\b/i.test(
      combined,
    ) ||
    /\b(?:step|phase|stage)\s+\d+\s+(?:of|\/)\s+\d+\b/i.test(combined) ||
    /\b(halfway|milestone|step-by-step progress|linear progression)\b/i.test(combined);
  if (hasProgress) {
    return "ProgressBar";
  }

  // 5. Divider detection: separation lines, phase boundaries, section breaks, rule separators
  const hasDivider =
    /\b(divider|separation rule|hairline rule|section boundary|topic transition|horizontal separator|rule separator)\b/i.test(
      combined,
    );
  if (hasDivider) {
    return "Divider";
  }

  // 6. IconLabel detection: badges, status pills, tags, metadata chips, icon indicators
  const hasIconLabel =
    /\b(icon label|badge|status pill|tag label|status tag|metadata chip|pill badge|icon with text|status badge)\b/i.test(
      combined,
    );
  if (hasIconLabel) {
    return "IconLabel";
  }

  // 7. General Card detection: multi-item onscreen elements forming a card layout
  if (state.onscreen && state.onscreen.length >= 2) {
    return "Card";
  }

  // 8. Default to clean kinetic typography
  return "TextReveal";
}

// Selects a shot-level visual deterministically using fast heuristic rules.
export function heuristicShotVisualSelection(state: ShotVisualState): ShotVisual {
  const narration = state.narration || "";
  const last = (state.activeVisuals || []).slice(-1)[0];
  return (
    SHOT_COMPLEX_VISUALS.find((v) => v !== last && narrationSupportsVisual(v, narration)) ?? "Text"
  );
}
