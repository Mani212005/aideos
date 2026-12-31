/**
 * File Description: Check that the proof inventory keeps distinct branches and reports new choices.
 * Inputs and outputs: Small schemas and observed documents -> exact outstanding paths.
 * Used by: The unit suite.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { inventory, obligations } from "./inventory";

test("a field and its choices need evidence separately on each branch", () => {
  const mode = z.enum(["fixed", "moving"]);
  const schema = z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("a"), mode, removed: z.never().optional() }),
    z.object({ kind: z.literal("b"), mode, added: z.number().optional() }),
  ]));
  const missing = obligations("list", schema);
  for (const key of obligations("list", schema, [
    { kind: "a", mode: "fixed" }, { kind: "a", mode: "moving" }, { kind: "b", mode: "fixed" },
  ])) missing.delete(key);
  assert.deepEqual([...missing].sort(), ['list[][kind="b"].added', 'list[][kind="b"].mode="moving"']);
});

test("a common key in an untagged union does not witness a different branch", () => {
  const schema = z.union([z.object({ file: z.string(), x: z.number() }), z.object({ picture: z.string(), x: z.number() })]);
  assert.deepEqual([...obligations("asset", schema, { picture: "chart", x: 4 })], ["asset[1].picture", "asset[1].x"]);
});

test("a recursive node does not retire when the first layer in the document changes", () => {
  const { engine, retired } = inventory();
  const key = 'ir.nodes[][kind="rect"].fill';
  assert(engine.has(key));
  assert(!retired.has(key));
  assert(![...retired].some(path => /^ir\.(stage|underlay|overlay)\[\]/.test(path)));
  assert(retired.has('ir.nodes[][kind="text"].align="right"'));
});
