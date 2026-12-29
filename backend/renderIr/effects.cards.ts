/**
 * File Description: Tool cards of the effects in design.json and film.json
 * (backend/renderIr/schema.ts).
 * Inputs and outputs: none (data) -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import type { z } from "zod";
import type { ToolCard } from "../../src/toolbox/card";
import type { RenderIr, renderIrSchemaEffects, renderIrSchemaV3, textNodeSchema, textNodeSchemaV4 } from "./schema";

type TransitionKind = NonNullable<z.infer<typeof renderIrSchemaEffects>["transition"]>["kind"];

/** The document fields and text tracks that draw an effect. A new field needs a card here, or its name beside "underlay", which only places a ground. */
type NativeEffect = Exclude<keyof RenderIr, keyof z.infer<typeof renderIrSchemaV3> | "underlay" | "transition" | "cuts">
  | Exclude<keyof z.infer<typeof textNodeSchemaV4>, keyof z.infer<typeof textNodeSchema>>;

/** One card per effect the renderer draws. */
export const NATIVE_EFFECT_CARDS = {
  particles: {
    id: "motion/particles", name: "Particles",
    does: "Dust, snow, sparks or rain that drift through the frame.",
    goodFor: "weather, magic, age, celebration, unease", notFor: "clean technical slides",
    use: "Set effects.particles in design.json with a seed, count, startFrame, lifetimeFrames, x, y, velocityX, velocityY, spread, gravity, radius and color per emitter.", reach: "film", direction: "canvas",
  },
  shutter: {
    id: "motion/motion-blur", name: "Motion blur",
    does: "Smears fast movement the way a real camera does.",
    goodFor: "whip moves, launches, action", notFor: "slow or reading shots",
    use: "Set effects.shutter in design.json with samples (2 to 16) and angle in degrees (up to 360) on a 2D stage.", reach: "film", direction: "canvas", limits: "Makes a render several times slower.",
  },
  glyphTracks: {
    id: "motion/letters", name: "Moving letters",
    does: "Animates every letter of a line on its own.",
    goodFor: "titles that tremble, bounce, fall or type themselves", notFor: "long text",
    use: "Set effects.titles in design.json with text, fromFrame, toFrame, x, y, size, color and glyphTracks in shaped paint order.", reach: "film", direction: "canvas",
  },
} satisfies Record<NativeEffect, ToolCard>;

/** One card per transition the renderer draws. */
export const TRANSITION_CARDS = {
  fade: {
    id: "transitions/fade", name: "Fade through a colour",
    does: "Covers or uncovers the picture with one colour.",
    goodFor: "time passing, sleep, death, a new chapter", notFor: "every shot change",
    use: "Set effects.transition in design.json to kind fade with direction in or out, startFrame, durationFrames and color. One per film.", reach: "film", direction: "canvas",
  },
  wipe: {
    id: "transitions/wipe", name: "Wipe",
    does: "Pushes the next colour across the frame.",
    goodFor: "playful chapters, retro or comic films", notFor: "serious or tender moments",
    use: "Set effects.transition in design.json to kind wipe with direction in or out, startFrame, durationFrames and color. One per film.", reach: "film", direction: "canvas",
  },
} satisfies Record<TransitionKind, ToolCard>;
