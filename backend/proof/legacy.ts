/**
 * File Description: Read a saved two-colour frame under every retired render document header.
 * Inputs and outputs: Old render documents -> exact native RGB pixels and covered version literals.
 * Used by: backend/journeys/formatReaders.journey.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { assertDiskHeadroom } from "../journeys/harness";
import { renderNativeFrame } from "../journeys/nativeFrames";
import { execFileSyncBounded } from "../proc";
import { RENDER_IR_SCHEMAS } from "../renderIr/schema";
import { parseRenderIr } from "../renderIr/validate";

const saved = {
  film: { id: "halves", fps: 30, durationFrames: 1 },
  scene: { width: 64, height: 36 },
  formats: { long: { width: 64, height: 36 } },
  background: "#000000", assets: [], stage: [], audio: [],
  overlay: [{
    kind: "rect", id: "top", fill: "#FFFFFF", radius: 0, tracks: [],
    placement: { long: { x: 0, y: 0, w: 64, h: 18 } },
  }],
};

export function checkLegacy(dir: string) {
  const witnessed = new Set<string>();
  const irPath = path.join(dir, "legacy.json");
  const out = path.join(dir, "legacy.png");
  const half = 64 * 18 * 3;
  const expected = Buffer.concat([Buffer.alloc(half, 255), Buffer.alloc(half)]);
  for (const version of RENDER_IR_SCHEMAS.slice(0, -1)) {
    const schema = version.shape.schema.value;
    const doc = { ...saved, schema, ...("underlay" in version.shape ? { underlay: [] } : {}) };
    fs.writeFileSync(irPath, JSON.stringify(doc));
    const loaded = parseRenderIr(fs.readFileSync(irPath, "utf8"));
    assert(loaded.ok, JSON.stringify(loaded));
    assertDiskHeadroom([dir]);
    renderNativeFrame({ irPath, packageDir: dir }, "long", 0, out);
    const bytes = execFileSyncBounded("ffmpeg", [
      "-v", "error", "-i", out, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], { encoding: "buffer" });
    fs.rmSync(out);
    assert(bytes.equals(expected), schema);
    witnessed.add(`ir.schema=${JSON.stringify(schema)}`);
  }
  return witnessed;
}
