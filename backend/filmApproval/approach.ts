/**
 * File Description: Pure helpers for resolving and describing a film approval's engine approach, kept separate from the approval store so `aideos approval --help` does not eagerly load record.ts or productionControls.ts.
 * Inputs and outputs: Approval record fields and optional channel default -> resolved FilmDirection and plain-word approach label.
 * Used by: backend/filmApproval/cli.ts, backend/filmApproval/record.ts, backend/filmApproval/routes.ts, backend/filmApproval/view.ts.
 */

import type { FilmDirection } from "../../src/dl/productionControls";
import { LEGACY_RECIPE_DIRECTION } from "../../src/styleRecipes";

// Resolves the production direction from a new or legacy approval record and the live channel default.
export function approvalDirection(
  record: { direction?: FilmDirection; recipe?: string | null },
  channelDirection?: FilmDirection,
): FilmDirection {
  if (record.direction) return record.direction;
  if (record.recipe && record.recipe in LEGACY_RECIPE_DIRECTION) return LEGACY_RECIPE_DIRECTION[record.recipe];
  return channelDirection ?? "canvas";
}

// Plain label describing the film's proposed engine approach without listing a fixed style menu.
export function approvalApproachLabel(direction: FilmDirection): string {
  return direction === "cinema"
    ? "3D stage (Cinema shots)"
    : "Drawn (painted pictures, SVG drawings, and 3D scenes can mix)";
}
