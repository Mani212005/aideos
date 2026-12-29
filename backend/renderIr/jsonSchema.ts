/**
 * File Description: Produces the JSON Schemas (draft 2020-12) of every Render IR version (`/1` through `/13`) from the zod schemas in schema.ts, and knows where the committed copies live. The committed copies are what the Rust loader embeds, so the two languages validate documents against one schema per version.
 * Inputs and outputs: the zod schemas -> JSON Schema objects and their canonical serialized text.
 * Used by: scripts/render_ir_schema.ts, backend/renderIr/renderIr.test.ts.
 */

import path from "node:path";
import { z } from "zod";
import { RENDER_IR_SCHEMAS } from "./schema";

/** Each embedded schema file and its canonical draft 2020-12 text, in release order. */
export function renderIrSchemaFiles(): Array<[string, string]> {
  return RENDER_IR_SCHEMAS.map((document) => {
    const name = document.shape.schema.value;
    const version = name.slice("aideos.render/".length);
    const file = path.resolve(__dirname, `../../native/aideos-render-ir/schema/aideos.render.${version}.schema.json`);
    const json = z.toJSONSchema(document, { target: "draft-2020-12", io: "input", unrepresentable: "throw" });
    const schema = { ...json, $id: `urn:aideos:schema:render:${version}`, title: `${name} (Render IR)` };
    return [file, JSON.stringify(schema, null, 2) + "\n"];
  });
}
