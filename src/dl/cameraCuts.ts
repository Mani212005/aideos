/**
 * File Description: Camera movements centred on a cut between two film frames.
 * Inputs and outputs: bounded move options and resolved frame numbers -> non-overlapping cut windows.
 * Used by: design compilation, film parsing and the Render IR.
 */
import { z } from "zod";
import { frame } from "./filmEffects";

const point = z.tuple([z.number().gt(0).lt(1), z.number().gt(0).lt(1)]);
const spin = z.enum(["cw", "ccw"]);
const across = z.enum(["left", "right", "up", "down"]);
export const cutSchema = z.strictObject({
  at: frame,
  radiusFrames: z.number().int().min(1).max(240),
  move: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("roll"), degrees: z.union([z.literal(180), z.literal(360)]), direction: spin }),
    z.strictObject({ kind: z.literal("flip"), axis: z.enum(["x", "y"]), direction: spin }),
    z.strictObject({ kind: z.literal("whip-pan"), direction: across }),
    z.strictObject({ kind: z.literal("fly-through"), target: point }),
    z.strictObject({ kind: z.literal("pull-out"), target: point, zoom: z.number().gt(1).max(100) }),
    z.strictObject({ kind: z.literal("object-wipe"), direction: z.enum(["left", "right"]) }),
    z.strictObject({ kind: z.literal("match-cut"), from: point, to: point }),
    z.strictObject({ kind: z.literal("light-leak"), direction: across }),
    z.strictObject({ kind: z.literal("lens-open"), target: point }),
  ]),
});

export const cutsSchema = z.array(cutSchema).min(1).max(1500);

/** The cut is the first incoming frame. Both halves must have a picture and at most one active move. */
export function cutProblem(cuts: z.infer<typeof cutsSchema>, duration: number): string | undefined {
  let end = 0;
  for (const [i, cut] of cuts.entries()) {
    const start = cut.move.kind === "pull-out" ? cut.at : cut.at - cut.radiusFrames;
    if (start < end || cut.at + cut.radiusFrames > duration) {
      return `cuts[${i}] must fit inside the film and follow the previous cut without overlap`;
    }
    end = cut.at + cut.radiusFrames;
  }
}
