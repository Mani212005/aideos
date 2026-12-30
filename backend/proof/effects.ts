/**
 * File Description: Exercise every emitter parameter in a separate region and transitions over a title.
 * Inputs and outputs: Film or design effects -> paired settings, exact IR and named sample regions.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import type { Film } from "../../src/dl/schema";
import type { RenderIr } from "../renderIr/schema";

type Effects = NonNullable<Film["effects"]>;
type Particle = NonNullable<Effects["particles"]>[number];
type Transition = NonNullable<Effects["transition"]>;
const alternatives = {
  seed: 92, count: 1, startFrame: 41, lifetimeFrames: 14, x: 65, y: 55, velocityX: -3,
  velocityY: -3, spread: 0, gravity: -0.27, radius: 7, color: "#00FFD0",
} satisfies Particle;
export const emitters = (Object.keys(alternatives) as (keyof Particle)[]).map((field, i) => {
  const column = i % 4, row = Math.floor(i / 4);
  const before: Particle = {
    x: 220 + column * 480, y: 580 + row * 360,
    count: 12, startFrame: 20, lifetimeFrames: 36, velocityX: 2, velocityY: 0,
    seed: 123, spread: 3, gravity: 0.07, radius: 20, color: "#F80083",
  };
  const value = field === "x" || field === "y" ? before[field] + alternatives[field] : alternatives[field];
  return { column, row, field, before, after: { ...before, [field]: value } };
});

export function particles(film: Film, on: boolean) {
  film.effects = { particles: emitters.map(e => on ? e.after : e.before) };
}

const base: Transition = { kind: "fade", direction: "in", color: "#FF0080", startFrame: 30, durationFrames: 40, coverTitles: false };
const changes = {
  kind: "wipe", direction: "out", color: "#0088FF", startFrame: 10, durationFrames: 12, coverTitles: true,
} satisfies Transition;
export const transitions = (Object.keys(changes) as (keyof Transition)[]).map(field => ({
  field,
  change(film: Film, on: boolean) {
    film.effects = {
      transition: on ? { ...base, [field]: changes[field] } : { ...base },
      titles: [{
        text: "FX", size: 0.18, x: 0.5, y: 0.5, color: "#FFFFFF", fromFrame: 0, toFrame: 80,
        glyphTracks: [{ glyph: 0, property: "opacity", keyframes: [{ frame: 0, value: 1 }] }],
      }],
    };
  },
  check(ir: RenderIr, on: boolean) {
    assert.deepEqual(ir.transition, on ? { ...base, [field]: changes[field] } : base, field);
  },
  choices: field === "kind" || field === "direction" ? [base[field], changes[field]] : [],
}));
