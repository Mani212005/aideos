/**
 * File Description: Optional per-film controls for timing, components and delivery formats.
 * Inputs and outputs: Production settings -> validated, browser-safe production controls.
 * Used by: the film schema, production pipeline, renderers and review.
 */

import { z } from "zod";

export const productionFormatSchema = z.enum(["long", "reel"]);
export const productionFormatsSchema = z.array(productionFormatSchema).min(1).max(2)
  .refine((formats) => new Set(formats).size === formats.length, "each format may appear only once");

const component = z.enum(["on", "off"]);

export const productionControlsSchema = z.strictObject({
  timeSource: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("narration") }),
    z.strictObject({ kind: z.literal("shots"), seconds: z.array(z.number().min(0.5).max(90)).min(1) }),
  ]).optional(),
  voice: component.optional(),
  captions: component.optional(),
  music: component.optional(),
  sfx: component.optional(),
  background: z.union([
    z.literal("textured"),
    z.strictObject({ plain: z.string().trim().min(1).max(200) }),
  ]).optional(),
  cta: component.optional(),
  chapterRail: component.optional(),
  formats: productionFormatsSchema.optional(),
}).superRefine((controls, ctx) => {
  const timedByShots = controls.timeSource?.kind === "shots";
  if (timedByShots !== (controls.voice === "off")) {
    ctx.addIssue({ code: "custom", path: ["timeSource"], message: "shot timing and voice: off must be selected together" });
  }
  if (controls.voice === "off" && controls.captions === "on") {
    ctx.addIssue({ code: "custom", path: ["captions"], message: "narration captions require a voice track" });
  }
});

export type ProductionControls = z.infer<typeof productionControlsSchema>;

// Returns whether this production explicitly disables narration captions.
export function productionCaptionsOff(controls: ProductionControls | undefined): boolean {
  return controls?.captions === "off" || controls?.voice === "off";
}
