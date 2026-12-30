/**
 * File Description: Isolate picture placement tracks and element clips in separate screen regions.
 * Inputs and outputs: One pinned test picture -> a grid with one animated property per copy.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { SVG_EASINGS } from "../../src/dl/scene/animationProperties";
import type { EnvironmentAsset } from "../../src/dl/scene/types";
import { REPO_ROOT } from "../paths";
import { IMAGE_ELEMENT_PROPERTIES, type RenderIr } from "../renderIr/schema";

const src = "backend/testSupport/fixtures/pictures/text-signal.png";
const sha256 = createHash("sha256").update(fs.readFileSync(path.join(REPO_ROOT, src))).digest("hex");
const placement = ["x", "y", "rotation", "scale", "opacity"] as const;
const cells = [
  ...IMAGE_ELEMENT_PROPERTIES.map(property => ({ property, easing: "linear" as const, key: `property="${property}"` })),
  ...SVG_EASINGS.map(easing => ({ property: "translateX" as const, easing, key: `easing="${easing}"` })),
];
export const rasterCells = [...cells.map(c => "animation.clips[]." + c.key), ...placement.map(p => "tracks[].trackId=" + p)]
  .map((key, i) => ({ key, id: "tile-" + i, x: 40 + i % 4 * 80, y: 18 + Math.floor(i / 4) * 36 }));

export function raster(film: Film, on: boolean) {
  film.scene!.props = rasterCells.map(({ x, y, id }, i): EnvironmentAsset => {
    const asset: EnvironmentAsset = {
      assetId: id, raster: { src, sha256, width: 240, height: 80 },
      position: { x: x * 6, y: 960 + (y - 90) * 6 }, scale: 1, rotation: 0, opacity: 0.92,
    };
    const cell = cells[i];
    if (cell) {
      const { property, easing } = cell;
      const from = property === "opacity" || property.startsWith("scale") ? 1 : 0;
      const to = from ? 0.2 : property === "rotate" ? 32 : 86;
      if (on || i >= IMAGE_ELEMENT_PROPERTIES.length) {
        asset.animation = { timelineId: id, clips: [{
          clipId: id, targets: [id], property, from, to, startFrame: 0, durationFrames: 80,
          easing: on ? easing : easing === "linear" ? "hold" : "linear",
          ...(property.startsWith("scale") || property === "rotate" ? { origin: { x: 20, y: 5 } } : {}),
        }] };
      }
    } else if (on) {
      const trackId = placement[i - cells.length];
      const value = trackId === "x" || trackId === "y" ? asset.position[trackId] : asset[trackId];
      const end = trackId === "opacity" || trackId === "scale" ? 0.2 : value + (trackId === "rotation" ? 35 : 80);
      asset.tracks = [{ trackId, keyframes: [{ frame: 0, value }, { frame: 56, value: end }] }];
    }
    return asset;
  });
}

export function checkRaster(ir: RenderIr, on: boolean) {
  for (const [i, { id, key }] of rasterCells.entries()) {
    const image = ir.stage.find(n => n.id === "asset-" + id);
    assert(image?.kind === "image", key);
    const cell = cells[i];
    if (!cell) {
      assert.deepEqual(image.tracks.map(t => t.property), on ? [placement[i - cells.length]] : [], key);
    } else {
      const expected = cell.property === "scale" ? ["scaleX", "scaleY"] : [cell.property];
      assert.deepEqual(image.elementTracks.map(t => t.property), on || i >= IMAGE_ELEMENT_PROPERTIES.length ? expected : [], key);
      if (on) assert.equal(image.elementTracks[0].keyframes[0].ease, cell.easing, key);
    }
  }
}
