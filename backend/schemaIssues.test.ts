/**
 * File Description: Regression tests for field-named schema diagnostics at authored union boundaries.
 * Inputs and outputs: malformed design and look data -> exact paths and short expected-value messages.
 * Used by: npm test and the CI unit job.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { fieldIssues } from "../src/dl/schemaIssues";
import { designSpecSchema } from "./designSpec/spec";
import { lookPlanSchema } from "./lookPlan/schema";
// Reads a small committed authoring fixture; no personal package or generated file is used.
function fixture(file: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, "testSupport/fixtures/packages/speculative-decoding-designed/design", file), "utf8"));
}

// Formats the actual schema failure without allowing a successful parse to masquerade as a diagnostic test.
function errors(schema: z.ZodType, raw: unknown) {
  const parsed = schema.safeParse(raw);
  assert.ok(!parsed.success, "expected invalid fixture");
  return fieldIssues(parsed.error, raw);
}

test("design errors name nested values and their expected types", () => {
  const raw = fixture("design.json");
  raw.assets[0].scale = "huge";
  raw.clips[0].property = "spin";
  const issues = errors(designSpecSchema, raw);
  assert.ok(issues.some((i) => i.path === "assets[0].scale" && /expected number/.test(i.message)));
  assert.ok(issues.some((i) => i.path === "clips[0].property" && /translateX.*rotate/.test(i.message)));
  assert.ok(issues.every((i) => i.path !== "(root)" && !/Invalid input/.test(i.message)));
});

test("look errors name nested fields and their allowed values", () => {
  const raw = fixture("look.json");
  raw.film.captions = { position: 12 };
  const issues = errors(lookPlanSchema, raw);
  assert.ok(issues.some((i) => i.path === "film.captions.position" && /"bottom", "off"/.test(i.message)));
});

test("an unsupported file schema lists accepted versions once at the schema field", () => {
  const raw = fixture("design.json");
  raw.schema = "aideos.design/99";
  const issues = errors(designSpecSchema, raw);
  assert.ok(issues.some((i) => i.path === "schema" && /aideos.design\/1/.test(i.message)), JSON.stringify(issues));
});

test("many invalid values cannot make diagnostics choose a different file version", () => {
  const schema = z.union([
    z.object({ schema: z.literal("b"), values: z.array(z.number()) }),
    z.object({ schema: z.literal("a"), values: z.array(z.string()) }),
  ]);
  const issues = errors(schema, { schema: "a", values: Array(1100).fill(1) });
  assert.equal(issues.length, 1100);
  assert.equal(issues[0].path, "values[0]");
  assert.ok(issues.every((i) => /expected string/.test(i.message)));
});
