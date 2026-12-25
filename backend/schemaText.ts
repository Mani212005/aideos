/**
 * File Description: Prints a data format for an agent straight from its Zod schema, in the short notation of TypeScript types.
 * The briefs use it in place of a sample file, because agents copy the look of a sample.
 * Inputs and outputs: Zod schema -> one line per field, with the field's description when the schema has one.
 * Used by: backend/lookPlan/brief.ts, backend/designSpec/brief.ts.
 */

import { z } from "zod";

type Json = Record<string, unknown>;

// Writes one JSON Schema node as a type on one line.
function typeText(node: Json): string {
  if ("const" in node) return JSON.stringify(node.const);
  if (Array.isArray(node.enum)) return node.enum.map((value) => JSON.stringify(value)).join(" | ");
  const options = (node.anyOf ?? node.oneOf) as Json[] | undefined;
  if (options) return options.map(typeText).join(" | ");
  if (Array.isArray(node.prefixItems)) return `[${(node.prefixItems as Json[]).map(typeText).join(", ")}]`;
  if (node.type === "array") {
    const item = typeText((node.items ?? {}) as Json);
    return item.includes(" | ") ? `(${item})[]` : `${item}[]`;
  }
  if (node.type === "object") {
    if (node.properties) return `{ ${fields(node).map(({ name, type }) => `${name}: ${type}`).join(", ")} }`;
    return `{ [id]: ${typeText((node.additionalProperties ?? {}) as Json)} }`;
  }
  return node.type === "integer" ? "whole number" : typeof node.type === "string" ? node.type : "any";
}

// Lists the fields of an object that an author can really fill in.
function fields(node: Json): Array<{ name: string; type: string; note?: string }> {
  const required = new Set((node.required ?? []) as string[]);
  return Object.entries((node.properties ?? {}) as Record<string, Json>)
    .filter(([, child]) => !("not" in child))
    .map(([key, child]) => ({
      name: `${key}${required.has(key) ? "" : "?"}`,
      type: typeText(child),
      ...(typeof child.description === "string" ? { note: child.description } : {}),
    }));
}

/** The fields of an object schema, one per line. */
export function schemaText(schema: z.ZodType): string {
  const node = z.toJSONSchema(schema, { io: "input", unrepresentable: "any", reused: "inline" }) as Json;
  return fields(node).map(({ name, type, note }) => `${name}: ${type}${note ? `  // ${note}` : ""}`).join("\n");
}
