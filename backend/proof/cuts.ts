/**
 * File Description: Generate disjoint camera cut windows, varying one input per window.
 * Inputs and outputs: Typed moves and their alternatives -> two cut lists and the frames to compare.
 * Used by: backend/proof/pictures.ts.
 */
import type { Film } from "../../src/dl/schema";
import { cutSchema } from "../../src/dl/cameraCuts";

type Cut = NonNullable<Film["cuts"]>[number];
type Move = Cut["move"];
const moves = {
  roll: { kind: "roll", degrees: 180, direction: "cw" },
  flip: { kind: "flip", axis: "x", direction: "cw" },
  "whip-pan": { kind: "whip-pan", direction: "left" },
  "fly-through": { kind: "fly-through", target: [0.35, 0.45] },
  "pull-out": { kind: "pull-out", target: [0.35, 0.45], zoom: 2 },
  "object-wipe": { kind: "object-wipe", direction: "left" },
  "match-cut": { kind: "match-cut", from: [0.35, 0.45], to: [0.65, 0.55] },
  "light-leak": { kind: "light-leak", direction: "left" },
  "lens-open": { kind: "lens-open", target: [0.35, 0.45] },
} satisfies { [K in Move["kind"]]: Extract<Move, { kind: K }> };

export const windows: Array<{ before?: Cut; after: Cut; key: string; frame: number }> = [];
for (const branch of cutSchema.shape.move.options) {
  const kind = branch.shape.kind.value;
  const move = moves[kind];
  const prefix = `cuts[].move[kind="${kind}"]`;
  const add = (key: string, alternative?: Move, offset = 0) => {
    const at = 30 + 4 * windows.length;
    const cut = { at, radiusFrames: 2, move };
    windows.push({ before: alternative ? cut : undefined, after: { ...cut, move: alternative ?? move }, key: prefix + "." + key, frame: at + offset });
  };
  add(`kind="${kind}"`);
  for (const [name, schema] of Object.entries(branch.shape)) {
    if (name === "kind") continue;
    const value = Reflect.get(move, name);
    const choices = "options" in schema ? schema.options : Array.isArray(value) ? [[0.7, 0.3]] : [4];
    for (const choice of choices) {
      const next = typeof choice === "object" && "value" in choice ? choice.value : choice;
      if (next === value) continue;
      const other = cutSchema.shape.move.parse({ ...move, [name]: next });
      add(name, other, name === "from" || kind === "fly-through" ? -1 : 1);
    }
  }
}

for (const key of ["at", "radiusFrames"] as const) {
  const at = 32 + 4 * windows.length + (key === "radiusFrames" ? 3 : 0);
  const before = { at, radiusFrames: 2, move: moves.roll };
  const after = key === "at" ? { ...before, at: at + 1 } : { ...before, radiusFrames: 3 };
  windows.push({ key: `cuts[].${key}`, before, after, frame: at - 1 });
}
