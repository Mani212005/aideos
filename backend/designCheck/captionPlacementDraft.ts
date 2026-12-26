/**
 * File Description: Runs caption collision checks for the studio placement preview.
 * Inputs and outputs: draft film, scene, format and active frame -> caption collision findings.
 * Used by: the studio caption placement check endpoint.
 */
import type { Film } from "../../src/dl/schema";
import type { Scene } from "../../src/dl/scene/types";
import type { DesignFinding } from "./designCheck";
import { checkCaptionPlacementsAsync } from "./captionPlacement";

// Returns scene caption collisions for the active caption frame.
export async function checkCaptionPlacementDraftAsync(
  film: Film,
  scene: Scene | undefined,
  sample: { format: "long" | "reel"; shotId: string; frame: number },
  timingFilm: Film = film,
): Promise<DesignFinding[]> {
  return checkCaptionPlacementsAsync(film, scene, sample, timingFilm);
}
