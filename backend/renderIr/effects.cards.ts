/**
 * File Description: Tool cards of the effects in design.json and film.json
 * (backend/renderIr/schema.ts).
 * Inputs and outputs: none (data) -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import type { z } from "zod";
import type { ToolCard } from "../../src/toolbox/card";
import type { RenderIr, renderIrSchemaEffects, renderIrSchemaV3, textNodeSchema, textNodeSchemaV4 } from "./schema";

type Move = NonNullable<RenderIr["cuts"]>[number]["move"];
type TransitionKind = NonNullable<z.infer<typeof renderIrSchemaEffects>["transition"]>["kind"];

/** The document fields and text tracks that draw an effect. A new field needs a card here, or its name beside "underlay", which only places a ground. */
type NativeEffect = Exclude<keyof RenderIr, keyof z.infer<typeof renderIrSchemaV3> | "underlay" | "transition">
  | Exclude<keyof z.infer<typeof textNodeSchemaV4>, keyof z.infer<typeof textNodeSchema>>;

/** One card per effect the renderer draws. */
export const NATIVE_EFFECT_CARDS = {
  cuts: {
    id: "transitions/cuts", name: "Camera cuts",
    does: "Moves the whole shot, including titles and footage, through a cut with motion blur.",
    goodFor: "reveals, a change of place, a cut on a beat", notFor: "a line the viewer is still reading",
    use: "In design.json, add cuts in order. Set at to the first incoming frame or shot cue, radiusFrames to 1-240 and move to a choice below. Switch artwork at the cue.",
    reach: "film", direction: "canvas", limits: "2D canvas only. Leave space for the move on both sides. Pull-out starts at the cue.",
  },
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

// Give each move a copyable design entry checked against the same type as the renderer.
function cut(move: Move, name: string, does: string, goodFor: string, choices: string): ToolCard {
  return {
    id: `transitions/${move.kind}`, name, does, goodFor, notFor: "reading shots",
    reach: "film", direction: "canvas", partOf: "transitions/cuts",
    use: `Add ${JSON.stringify({ at: 90, radiusFrames: 8, move })} to cuts in design.json. ${choices}`,
  };
}

/** One card per transition the renderer draws. */
export const TRANSITION_CARDS = {
  flip: cut({ kind: "flip", axis: "y", direction: "cw" }, "3D flip", "Turns the picture over to reveal its reverse.", "two faces of an idea", "Use axis x or y and direction cw or ccw."),
  roll: cut({ kind: "roll", degrees: 180, direction: "ccw" }, "Roll", "Spins through the cut.", "a reversal or a tumble", "Use 180 or 360 degrees, cw or ccw."),
  "pull-out": cut({ kind: "pull-out", target: [0.5, 0.5], zoom: 16 }, "Pull out", "Opens a detail into the full picture.", "scale reveals", "Zoom above 1 through 100. Target is a fraction of frame width and height."),
  "whip-pan": cut({ kind: "whip-pan", direction: "right" }, "Whip pan", "Sweeps from one shot to the next.", "following action", "Pan left, right, up or down."),
  "fly-through": cut({ kind: "fly-through", target: [0.4, 0.6] }, "Fly through", "Dives into a detail and emerges in the next shot.", "entering a new world", "Target is the outgoing point in frame fractions."),
  "lens-open": cut({ kind: "lens-open", target: [0.5, 0.5] }, "Open the lens", "Closes to black and opens on a new view.", "a covered lens", "Target is the reveal centre in frame fractions."),
  "object-wipe": cut({ kind: "object-wipe", direction: "left" }, "Filmstrip wipe", "Carries a strip of both shots across the join.", "a montage", "Move left or right."),
  "match-cut": cut({ kind: "match-cut", from: [0.3, 0.5], to: [0.7, 0.5] }, "Match cut", "Brings two details to the same place at the cut.", "matching shapes", "Give the outgoing and incoming subjects in frame fractions."),
  "light-leak": cut({ kind: "light-leak", direction: "right" }, "Light leak", "Washes the edit in warm light.", "sunlight or a memory", "Move left, right, up or down."),
  fade: {
    id: "transitions/fade", name: "Fade through a colour",
    does: "Covers or uncovers the picture with one colour.",
    goodFor: "time passing, sleep, death, a new chapter", notFor: "every shot change",
    use: "Set effects.transition in design.json to kind fade with direction in or out, startFrame, durationFrames and color. One per film. Set coverTitles to true to include the titles and footage.", reach: "film", direction: "canvas",
  },
  wipe: {
    id: "transitions/wipe", name: "Wipe",
    does: "Pushes the next colour across the frame.",
    goodFor: "playful chapters, retro or comic films", notFor: "serious or tender moments",
    use: "Set effects.transition in design.json to kind wipe with direction in or out, startFrame, durationFrames and color. One per film. Set coverTitles to true to include the titles and footage.", reach: "film", direction: "canvas",
  },
} satisfies Record<TransitionKind | Move["kind"], ToolCard>;
