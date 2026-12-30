/**
 * File Description: Validates Three-stage invariants (treatment, treatment spans, dots resource hash, opt-in lit look, shared square and explicit prop planes) and refuses removed character cast/performances with a clear message.
 * Inputs and outputs: Scene -> stage diagnostics.
 * Used by: src/dl/scene/validateScene.ts.
 */

import { DOT_RESOURCE_HASH } from "./rigs/registry";
import { stageTreatmentSchema, treatmentSpanSchema } from "./materials/treatment";
import { REMOVED_CHARACTERS_MESSAGE } from "./schema";
import type { Scene } from "./types";

// Validates the 3D stage's treatment, spans, lit look, coordinate square, prop planes and removed-character fields.
export function validateStage(scene: Scene): string[] {
  const errors: string[] = [];
  const removed = Boolean(scene.cast?.length || scene.performances?.length);
  if (removed) errors.push(REMOVED_CHARACTERS_MESSAGE);
  if (scene.renderer !== "three") {
    if (scene.treatment || scene.treatments?.length || scene.treatmentResourceHash) {
      errors.push("Three stage treatment requires renderer three.");
    }
    if (scene.stageObjects?.length) errors.push("scene.stageObjects: 3D stage objects require renderer three.");
    if (scene.lit) errors.push("scene.lit: the lit look lights a Three stage; it requires renderer three.");
    return errors;
  }
  const stageObjects = scene.stageObjects ?? [];
  if (!removed && stageObjects.length === 0) {
    errors.push("Three stage has no 3D object to draw; use the svg renderer.");
  }
  const seenStageObjects = new Set<string>();
  for (const obj of stageObjects) {
    if (seenStageObjects.has(obj.id)) errors.push(`scene.stageObjects.${obj.id}: duplicate 3D stage object id.`);
    seenStageObjects.add(obj.id);
    for (const [i, clip] of (obj.motion ?? []).entries()) {
      if (clip.startFrame >= scene.durationFrames) {
        errors.push(`scene.stageObjects.${obj.id}.motion.${i}: startFrame ${clip.startFrame} is outside the film.`);
      }
      if (clip.property === "scale" && (clip.from <= 0 || clip.to <= 0)) {
        errors.push(`scene.stageObjects.${obj.id}.motion.${i}: scale must be positive.`);
      }
    }
  }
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
