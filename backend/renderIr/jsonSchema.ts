/**
 * File Description: Produces the JSON Schemas (draft 2020-12) of every Render IR version (`/1` through `/13`) from the zod schemas in schema.ts, and knows where the committed copies live. The committed copies are what the Rust loader embeds, so the two languages validate documents against one schema per version.
 * Inputs and outputs: the zod schemas -> JSON Schema objects and their canonical serialized text.
 * Used by: scripts/render_ir_schema.ts, backend/renderIr/renderIr.test.ts.
 */

import path from "node:path";
import { z } from "zod";
import { renderIrSchema, renderIrSchemaV2, renderIrSchemaV3, renderIrSchemaV4, renderIrSchemaV5, renderIrSchemaEffects, renderIrSchemaV7, renderIrSchemaV8, renderIrSchemaV9, renderIrSchemaV10, renderIrSchemaV11, renderIrSchemaV12, renderIrSchemaV13, RENDER_IR_VERSION_EFFECTS, RENDER_IR_VERSION_7, RENDER_IR_VERSION_8, RENDER_IR_VERSION_9, RENDER_IR_VERSION_10, RENDER_IR_VERSION_11, RENDER_IR_VERSION_12, RENDER_IR_VERSION_13 } from "./schema";

/** The committed `/1` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.1.schema.json");
/** The committed `/2` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V2_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.2.schema.json");

/** The committed `/3` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V3_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.3.schema.json");

/** Builds the JSON Schema of the `/1` Render IR from the zod source of truth. */
export function renderIrJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchema, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return {
    ...schema,
    $id: "urn:aideos:schema:render:1",
    title: "aideos.render/1 (Render IR)",
  };
}

/** Builds the JSON Schema of the `/2` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV2(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV2, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return {
    ...schema,
    $id: "urn:aideos:schema:render:2",
    title: "aideos.render/2 (Render IR)",
  };
}

/** The canonical text of the `/1` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaText(): string {
  return `${JSON.stringify(renderIrJsonSchema(), null, 2)}\n`;
}

/** The canonical text of the `/2` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV2Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV2(), null, 2)}\n`;
}

/** Builds the JSON Schema of the `/3` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV3(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV3, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return {
    ...schema,
    $id: "urn:aideos:schema:render:3",
    title: "aideos.render/3 (Render IR)",
  };
}

/** The canonical text of the `/3` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV3Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV3(), null, 2)}\n`;
}

/** The committed /4 schema file, shared with the Rust loader. */
export const RENDER_IR_SCHEMA_V4_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.4.schema.json");

/** Builds the JSON Schema of the opt-in effects document. */
export function renderIrJsonSchemaV4(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV4, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:4", title: "aideos.render/4 (Render IR)" };
}

/** Serializes the /4 schema in the canonical format. */
export function renderIrJsonSchemaV4Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV4(), null, 2)}\n`;
}

/** The committed `/5` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V5_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.5.schema.json");

/** Builds the JSON Schema of the `/5` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV5(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV5, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return {
    ...schema,
    $id: "urn:aideos:schema:render:5",
    title: "aideos.render/5 (Render IR)",
  };
}

/** The canonical text of the `/5` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV5Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV5(), null, 2)}\n`;
}

/** The committed `/6` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_EFFECTS_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.6.schema.json");

/** Builds the JSON Schema of the `/6` Render IR from the zod source of truth. */
export function renderIrJsonSchemaEffects(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaEffects, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:6", title: `${RENDER_IR_VERSION_EFFECTS} (Render IR)` };
}

/** The canonical text of the `/6` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaEffectsText(): string {
  return `${JSON.stringify(renderIrJsonSchemaEffects(), null, 2)}\n`;
}

/** The committed `/7` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V7_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.7.schema.json");

/** Builds the JSON Schema of the `/7` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV7(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV7, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:7", title: `${RENDER_IR_VERSION_7} (Render IR)` };
}

/** The canonical text of the `/7` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV7Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV7(), null, 2)}\n`;
}

/** The committed `/8` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V8_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.8.schema.json");

/** Builds the JSON Schema of the `/8` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV8(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV8, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:8", title: `${RENDER_IR_VERSION_8} (Render IR)` };
}

/** The canonical text of the `/8` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV8Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV8(), null, 2)}\n`;
}

/** The committed `/9` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V9_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.9.schema.json");

/** Builds the JSON Schema of the `/9` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV9(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV9, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:9", title: `${RENDER_IR_VERSION_9} (Render IR)` };
}

/** The canonical text of the `/9` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV9Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV9(), null, 2)}\n`;
}

/** The committed `/10` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V10_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.10.schema.json");

/** Builds the JSON Schema of the `/10` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV10(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV10, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:10", title: `${RENDER_IR_VERSION_10} (Render IR)` };
}

/** The canonical text of the `/10` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV10Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV10(), null, 2)}\n`;
}

/** The committed `/11` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V11_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.11.schema.json");

/** Builds the JSON Schema of the `/11` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV11(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV11, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:11", title: `${RENDER_IR_VERSION_11} (Render IR)` };
}

/** The canonical text of the `/11` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV11Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV11(), null, 2)}\n`;
}

/** The committed `/12` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V12_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.12.schema.json");

/** Builds the JSON Schema of the `/12` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV12(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV12, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:12", title: `${RENDER_IR_VERSION_12} (Render IR)` };
}

/** The canonical text of the `/12` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV12Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV12(), null, 2)}\n`;
}

/** The committed `/13` schema file, shared with the Rust crate. */
export const RENDER_IR_SCHEMA_V13_PATH = path.resolve(__dirname, "../../native/aideos-render-ir/schema/aideos.render.13.schema.json");

/** Builds the JSON Schema of the `/13` Render IR from the zod source of truth. */
export function renderIrJsonSchemaV13(): Record<string, unknown> {
  const schema = z.toJSONSchema(renderIrSchemaV13, { target: "draft-2020-12", io: "input", unrepresentable: "throw" }) as Record<string, unknown>;
  return { ...schema, $id: "urn:aideos:schema:render:13", title: `${RENDER_IR_VERSION_13} (Render IR)` };
}

/** The canonical text of the `/13` schema file: two-space JSON with a trailing newline. */
export function renderIrJsonSchemaV13Text(): string {
  return `${JSON.stringify(renderIrJsonSchemaV13(), null, 2)}\n`;
}
