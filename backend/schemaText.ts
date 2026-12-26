/**
 * File Description: Prints a data format for an agent straight from its Zod schema, in the short notation of TypeScript types.
 * The briefs use it in place of a sample file, because agents copy the look of a sample.
 * Inputs and outputs: Zod schema -> one line per field, with the field's description when the schema has one.
 * Used by: backend/lookPlan/brief.ts, backend/designSpec/brief.ts, backend/pipeline/cinema.ts.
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

interface Field { name: string; type: string; note?: string; node: Json }

// Lists the fields of an object that an author should fill in: neither impossible ones nor those kept only to read old files.
function fields(node: Json): Field[] {
  const required = new Set((node.required ?? []) as string[]);
  return Object.entries((node.properties ?? {}) as Record<string, Json>)
    .filter(([, child]) => !("not" in child) && !child.deprecated)
    .map(([key, child]) => ({
      name: `${key}${required.has(key) ? "" : "?"}`,
      type: typeText(child),
      node: child,
      ...(typeof child.description === "string" ? { note: child.description } : {}),
    }));
}

// Writes fields one per line. A long object, or one whose own fields carry descriptions, opens into its own lines.
function lines(node: Json, indent: string): string[] {
  return fields(node).flatMap(({ name, type, note, node: child }) => {
    const comment = note ? `  // ${note}` : "";
    const list = child.type === "array";
    const inner = (list ? child.items : child) as Json | undefined;
    const opens = inner?.properties && (type.length > 160 || fields(inner).some((field) => field.note));
    if (!opens) return [`${indent}${name}: ${type}${comment}`];
    return [`${indent}${name}: {${comment}`, ...lines(inner, `${indent}  `), `${indent}}${list ? "[]" : ""}`];
  });
}

/** The fields of an object schema, one per line. */
export function schemaText(schema: z.ZodType): string {
  return lines(z.toJSONSchema(schema, { io: "input", unrepresentable: "any", reused: "inline" }) as Json, "").join("\n");
}
