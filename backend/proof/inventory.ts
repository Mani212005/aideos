/**
 * File Description: Lists the input obligations of the public documents and each version of the native render format.
 * Used by: the format proof runner.
 * Inputs and outputs: Public Zod schemas and optional documents -> required or observed paths.
 */
import { z } from "zod";
import { filmSchema } from "../../src/dl/schema";
import { channelProfileSchema } from "../channels/schema";
import { cinemaManifestSchema } from "../cinema/schema";
import { designSpecSchema } from "../designSpec/spec";
import { RENDER_IR_SCHEMAS } from "../renderIr/schema";

type Schema = z.core.JSONSchema.JSONSchema;
const formats = [
  ["film", filmSchema], ["design", designSpecSchema],
  ["channel", channelProfileSchema], ["cinema", cinemaManifestSchema],
] as const;

export function obligations(name: string, schema: z.ZodType, document?: unknown): Set<string> {
  const root = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  const keys = new Set<string>();
  const definitions = new Map<string, string>();
  const observing = document !== undefined;
  // The recursive node definition is shared by all three lists. Its first use
  // moved from stage to underlay in /15. Give it one stable name across versions.
  const stage = root.properties?.stage;
  const items = typeof stage === "object" ? stage.items : undefined;
  const nodeRef = name === "ir" && typeof items === "object" && !Array.isArray(items) ? items.$ref : undefined;

  function visit(node: Schema | boolean | undefined, path: string, sample: unknown) {
    if (!node || typeof node === "boolean") return;
    if (node.$ref) {
      if (!observing && definitions.has(node.$ref)) return;
      if (!definitions.has(node.$ref)) definitions.set(node.$ref, node.$ref === nodeRef ? "ir.nodes[]" : path);
      const target = root.$defs?.[node.$ref.replace(/^#\/\$defs\//, "")];
      if (!target) throw new Error(`${path}: unresolved schema ${node.$ref}`);
      return visit(target, definitions.get(node.$ref)!, sample);
    }
    const fields = sample && typeof sample === "object" ? sample as Record<string, unknown> : {};
    if (observing && node.required?.some(field => !(field in fields))) return;
    if (observing && Object.entries(node.properties ?? {}).some(([field, v]) =>
      typeof v === "object" && "const" in v && fields[field] !== v.const)) return;
    for (const [field, child] of Object.entries(node.properties ?? {})) {
      // z.never().optional() forbids a legacy spelling, even though it appears in properties.
      if (child === false || (typeof child === "object" && child.not && !Object.keys(child.not).length)) continue;
      if (observing && fields[field] === undefined) continue;
      keys.add(`${path}.${field}`);
      visit(child, `${path}.${field}`, fields[field]);
    }
    for (const value of node.enum ?? []) if (!observing || sample === value) keys.add(`${path}=${JSON.stringify(value)}`);
    if ("const" in node && (!observing || sample === node.const)) keys.add(`${path}=${JSON.stringify(node.const)}`);
    for (const branches of [node.oneOf, node.anyOf, node.allOf]) {
      branches?.forEach((branch, i) => {
        const tag = Object.entries(branch.properties ?? {}).find(([, v]) => typeof v === "object" && "const" in v);
        const label = tag && typeof tag[1] === "object" ? `${tag[0]}=${JSON.stringify(tag[1].const)}` : i;
        visit(branch, `${path}[${label}]`, sample);
      });
    }
    const tuple = Array.isArray(node.items) ? node.items : node.prefixItems;
    tuple?.forEach((child, i) => visit(child, `${path}[${i}]`, fields[i]));
    if (node.items && !Array.isArray(node.items)) {
      for (const item of observing ? Array.isArray(sample) ? sample : [] : [undefined]) {
        visit(node.items, path + "[]", item);
      }
    }
    for (const field of observing ? Object.keys(fields) : [""]) {
      visit(node.propertyNames, path + "{key}", field);
      if (!node.properties?.[field]) visit(node.additionalProperties, path + "{}", fields[field]);
      for (const [pattern, child] of Object.entries(node.patternProperties ?? {})) {
        if (!observing || new RegExp(pattern).test(field)) visit(child, `${path}{${pattern}}`, fields[field]);
      }
    }
  }
  visit(root, name, document);
  return keys;
}

export function inventory() {
  const inputs = formats.flatMap(([name, schema]) => [...obligations(name, schema)]);
  const versions = RENDER_IR_SCHEMAS.map(schema => obligations("ir", schema));
  const engine = versions[versions.length - 1];
  const retired = new Set(versions.flatMap(keys => [...keys].filter(key => !engine.has(key))));
  return { inputs, engine, retired };
}
