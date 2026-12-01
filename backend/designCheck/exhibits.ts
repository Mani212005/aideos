/**
 * File Description: Validates that a scene exhibit is the pinned original named by its source record.
 * Inputs and outputs: film slug, exhibit asset and scene -> provenance findings.
 * Used by: the design check's picture rules.
 */

import type { EnvironmentAsset, RasterSource, Scene } from "../../src/dl/scene/types";
import { resolveExhibit } from "../pictures/exhibits";
import { resolvePackageDir } from "../videoPackageLoader";
import type { DesignFinding } from "./types";

/** Checks that the exhibit is a prop above the ground and still matches its stored original and source record. */
export function checkExhibitSource(slug: string, asset: EnvironmentAsset & { raster: RasterSource }, scene: Scene): DesignFinding[] {
  const exhibit = asset.raster.exhibit;
  if (!exhibit) return [];
  try {
    if (asset.assetId === scene.background?.assetId) throw new Error("an exhibit must be a prop above the persistent ground");
    const { raster } = resolveExhibit(resolvePackageDir(slug), slug, exhibit.id, asset.raster.sha256);
    if (asset.raster.src !== raster.src || asset.raster.width !== raster.width || asset.raster.height !== raster.height) {
      throw new Error("raster path or dimensions differ from the stored original");
    }
    return [];
  } catch (error) {
    return [{ rule: "provenance", severity: "error", where: asset.assetId, message: `Exhibit: ${error instanceof Error ? error.message : String(error)}` }];
  }
}
