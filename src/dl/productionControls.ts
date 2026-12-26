/**
 * File Description: Optional per-film controls for direction, timing, components and delivery formats.
 * Inputs and outputs: Production settings -> validated, browser-safe production controls and direction helpers.
 * Used by: the film schema, production pipeline, delivery gates, look plans, renderers and review.
 */

import { z } from "zod";

export const filmDirectionSchema = z.enum(["canvas", "cinema"]);
export type FilmDirection = z.infer<typeof filmDirectionSchema>;

export const productionFormatSchema = z.enum(["long", "reel"]);
export const productionFormatsSchema = z.array(productionFormatSchema).min(1).max(2)
  .refine((formats) => new Set(formats).size === formats.length, "each format may appear only once");

const component = z.enum(["on", "off"]);

export const productionControlsSchema = z.strictObject({
  direction: filmDirectionSchema.optional(),
  timeSource: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("narration") }),
    z.strictObject({ kind: z.literal("shots"), seconds: z.array(z.number().min(0.5).max(90)).min(1) }),
  ]).optional(),
  voice: component.optional(),
  captions: component.optional(),
  music: component.optional(),
  sfx: component.optional(),
  /** Moves cuts onto the beat of the library music, inside the silences between words (backend/beatTiming/). Absent means off. */
  cutOnBeat: component.optional(),
  background: z.union([
    z.literal("textured"),
    z.literal("multi-ground"),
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

// Resolves a film's creative direction mode, defaulting to "canvas" for backward compatibility.
export function filmDirection(
  film: { direction?: FilmDirection; production?: ProductionControls } | null | undefined,
): FilmDirection {
  return film?.direction ?? film?.production?.direction ?? "canvas";
}
