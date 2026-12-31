/**
 * File Description: Check five structurally listed /14 image controls that neither old reader allowed.
 * Inputs and outputs: A frozen image fixture with one invalid control -> exact diagnostic from each reader.
 * Used by: backend/journeys/formatReaders.journey.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { nativeRendererBinary } from "../nativeRenderer";
import { REPO_ROOT } from "../paths";
import { spawnSyncBounded } from "../proc";
import { RENDER_IR_SCHEMAS } from "../renderIr/schema";
import { parseRenderIr } from "../renderIr/validate";
import { obligations } from "./inventory";

// a5ea971f introduced /14. All 25 commits from there through c543f0c3
// on its ancestry path have the same reader blobs: d230180c (validate.ts:269)
// and 4b535999 (semantic.rs:567-580). The IMAGE_ELEMENT_PROPERTIES list is
// unchanged throughout. The earlier v0.5.0 tag predates /14.
const schema = "aideos.render/14";
const properties = ["drawOn", "x1", "y1", "x2", "y2"] as const;
const pointer = "/stage/0/elementTracks/0/property";

export function checkOldRefusals(root: string, live: ReadonlySet<string>) {
  const old = RENDER_IR_SCHEMAS.slice(0, -1).find(s => s.shape.schema.value === schema);
  assert(old, "Refusal cases require a frozen /14 reader");
  const fixture = path.join(REPO_ROOT, "native/aideos-render-ir/fixtures/valid/image-stage.json");
  const image = { ...JSON.parse(fs.readFileSync(fixture, "utf8")), schema, underlay: [] };
  assert(parseRenderIr(JSON.stringify(image)).ok, "The original /14 image must load");
  const file = path.join(root, "refused-image.json");
  return properties.map(property => {
    const key = `ir.nodes[][kind="image"].elementTracks[].property="${property}"`;
    assert(!live.has(key), "A current writer choice cannot be counted as a retired refusal: " + key);
    image.stage[0].elementTracks = [{ target: "background", property, keyframes: [{ frame: 0, value: 1 }] }];
    assert(obligations("ir", old, image).has(key), key);
    fs.writeFileSync(file, JSON.stringify(image));
    const result = parseRenderIr(fs.readFileSync(file, "utf8"));
    assert(!result.ok && result.error.kind === "invalid_document", key);
    assert.deepEqual(result.error.issues.map(({ code, path }) => ({ code, path })),
      [{ code: "property_not_allowed", path: pointer }], key);
    const native = spawnSyncBounded(nativeRendererBinary(), ["check", file], { encoding: "utf8" });
    assert.equal(native.status, 1, key + " " + native.stderr);
    const lines = native.stderr.trim().split("\n");
    assert.equal(lines.length, 2, native.stderr);
    assert.equal(lines[0], "aideos-render: invalid Render IR (1 issues)");
    assert.equal(lines[1].trim().split(":")[0], `property_not_allowed at "${pointer}"`, key);
    return key;
  });
}
