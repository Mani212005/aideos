/**
 * File Description: Validates Three-stage invariants (treatment, treatment spans, dots resource hash, opt-in lit look, shared square, explicit prop planes and bundled SVG plane resources) and refuses removed character cast/performances with a clear message.
 * Inputs and outputs: Scene (and optional SVG sources) -> stage diagnostics.
 * Used by: src/dl/scene/validateScene.ts.
 */

import { DOT_RESOURCE_HASH } from "./rigs/registry";
import { stageTreatmentSchema, treatmentSpanSchema } from "./materials/treatment";
import { REMOVED_CHARACTERS_MESSAGE } from "./schema";
import type { Scene } from "./types";

// Rejects missing bundled SVG planes rather than rendering a blank placeholder.
export function validateStageSvgResources(scene: Scene, sources: Record<string, string>): string[] {
  // A picture plane is checked against its own file (validateSceneNode), not the SVG sources.
  return scene.renderer === "three"
    ? [scene.background, ...scene.props].flatMap((a) => (a.raster || (a.svgSource && sources[a.svgSource]?.trim()) ? [] : [`Three stage ${a.assetId}: missing SVG resource ${a.svgSource}.`]))
    : [];
}

// Validates the 3D stage's treatment, spans, lit look, coordinate square, prop planes and removed-character fields.
export function validateStage(scene: Scene): string[] {
  const errors: string[] = [];
  const removed = Boolean(scene.cast?.length || scene.performances?.length);
  if (removed) errors.push(REMOVED_CHARACTERS_MESSAGE);
  if (scene.renderer !== "three") {
    if (scene.treatment || scene.treatments?.length || scene.treatmentResourceHash) {
      errors.push("Three stage treatment requires renderer three.");
    }
    if (scene.lit) errors.push("scene.lit: the lit look lights a Three stage; it requires renderer three.");
    return errors;
  }
  // Characters were the only thing a film could put on this stage, so a film that asks for it has nothing to show there.
  if (!removed) errors.push("Three stage has no 3D object to draw; use the svg renderer.");
  if (scene.treatment !== undefined && !stageTreatmentSchema.safeParse(scene.treatment).success) {
    errors.push("scene.treatment: expected cel-v1 or dots-v1.");
  }
  const usesDots = scene.treatment === "dots-v1" || Boolean(scene.treatments?.some((span) => span.treatment === "dots-v1"));
  if (usesDots && scene.treatmentResourceHash !== DOT_RESOURCE_HASH) {
    errors.push("scene.treatmentResourceHash: incompatible dots resources; rebuild the design.");
  }
  if (scene.lit && usesDots) {
    errors.push("scene.lit: the lit look draws only cel-v1 stages; this stage uses dots-v1.");
  }
  let previousEnd = 0;
  for (const [i, span] of (scene.treatments ?? []).entries()) {
    const parsed = treatmentSpanSchema.safeParse(span);
    if (!parsed.success) {
      errors.push(...parsed.error.issues.map((issue) => `scene.treatments.${i}.${issue.path.join(".")}: ${issue.message}`));
    }
    if (span.startFrame < previousEnd || span.endFrame <= span.startFrame || span.endFrame > scene.durationFrames) {
      errors.push(`scene.treatments.${i}: spans must be ordered, nonoverlapping and inside the film.`);
    }
    previousEnd = span.endFrame;
  }
  if (scene.sceneSize.w !== 1920 || scene.sceneSize.h !== 1920) {
    errors.push("Three stage requires the shared 1920 square.");
  }
  for (const prop of scene.props) {
    if (!prop.plane) errors.push(`SVG ${prop.assetId}: three stage requires explicit background/foreground plane.`);
  }
  return errors;
}
