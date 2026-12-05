/**
 * File Description: Validates that a scene exhibit is the pinned original named by its source record, and measures how long its source credit stays readable.
 * Inputs and outputs: film slug, exhibit asset, scene and projected frames -> provenance and credit findings for each requested format.
 * Used by: the design check's picture rules.
 */

import fs from "node:fs";
import { getFrameMargins, INSET_FORMAT_FRAMES, type Format } from "../../src/dl/fullScreenHeroLayout";
import type { CompiledScene } from "../../src/dl/scene/compile";
import type { EnvironmentAsset, RasterSource, Scene } from "../../src/dl/scene/types";
import { elementOpacity } from "../../src/dl/scene/visibility";
import { EXHIBIT_CREDIT_FONT_PX, EXHIBIT_CREDIT_SECONDS, exhibitArtworkFile, exhibitCreditSvg } from "../designSpec/exhibits";
import { resolveExhibit } from "../pictures/exhibits";
import { resolvePackageDir, resolveRepoAssetPath } from "../videoPackageLoader";
import { projectedSvgParts, sceneToFrame } from "./insetRegion";
import type { DesignFinding } from "./types";

/** Checks that the exhibit is a prop above the ground, matches its stored original and source record, and carries the credit drawn from that record. */
export function checkExhibitSource(slug: string, asset: EnvironmentAsset & { raster: RasterSource }, scene: Scene): DesignFinding[] {
  const exhibit = asset.raster.exhibit;
  if (!exhibit) return [];
  try {
    if (asset.assetId === scene.background?.assetId) throw new Error("an exhibit must be a prop above the persistent ground");
    const { record, raster } = resolveExhibit(resolvePackageDir(slug), slug, exhibit.id, asset.raster.sha256);
    if (asset.raster.src !== raster.src || asset.raster.width !== raster.width || asset.raster.height !== raster.height) {
      throw new Error("raster path or dimensions differ from the stored original");
    }
    const credit = scene.props.find((prop) => prop.assetId === exhibit.creditAssetId);
    const svg = exhibitCreditSvg(record.source.owner);
    const creditPath = `videos/${slug}/${exhibitArtworkFile(svg)}`;
    if (credit?.svgSource !== creditPath || fs.readFileSync(resolveRepoAssetPath(creditPath), "utf8") !== svg) {
      throw new Error("source credit artwork is missing or has changed, so rebuild the exhibit design");
    }
    return [];
  } catch (error) {
    return [{ rule: "provenance", severity: "error", where: asset.assetId, message: `Exhibit: ${error instanceof Error ? error.message : String(error)}` }];
  }
}

/** Measures the longest run of frames in which the picture is fully shown and its credit text is large enough and inside the frame's safe margins. */
export function checkExhibitCredits(scene: Scene, compiled: CompiledScene, formats: readonly Format[], minTextPx: number): DesignFinding[] {
  const findings: DesignFinding[] = [];
  for (const asset of scene.props) {
    const exhibit = asset.raster?.exhibit;
    if (!exhibit) continue;
    for (const format of formats) {
      const { width, height } = INSET_FORMAT_FRAMES[format];
      const margins = getFrameMargins(format, width);
      let run = 0;
      let longest = 0;
      for (const frame of compiled.frames) {
        const picture = frame.entities.find((entity) => entity.entityId === asset.assetId);
        const credit = frame.entities.find((entity) => entity.entityId === exhibit.creditAssetId);
        const opacity = picture ? picture.transform.opacity * elementOpacity(picture.elementStates?.[asset.assetId], 1) : 0;
        let readable = false;
        if (opacity >= 0.9 && credit?.svgSource) {
          const toPixels = sceneToFrame(frame, scene, width, height);
          const motion = credit.elementStates?.credit;
          const pixels = EXHIBIT_CREDIT_FONT_PX * credit.transform.scale * Math.hypot(toPixels.a, toPixels.b) *
            Math.min(Math.abs(motion?.scaleX ?? 1), Math.abs(motion?.scaleY ?? 1));
          const label = projectedSvgParts(credit, toPixels, undefined, { minOpacity: 0.89 }).find((part) => part.name === "credit-text");
          if (label && pixels >= minTextPx) {
            const { x0, x1, y0, y1 } = label.bounds;
            readable = x0 >= margins.left && x1 <= width - margins.right && y0 >= margins.top && y1 <= height - margins.bottom;
          }
        }
        run = readable ? run + 1 : 0;
        longest = Math.max(run, longest);
      }
      if (longest < EXHIBIT_CREDIT_SECONDS * scene.fps) {
        findings.push({
          rule: "exhibit-credit", severity: "error", where: asset.assetId,
          message: `The source credit is readable with the picture for ${(longest / scene.fps).toFixed(2)}s in the ${format} cut. Keep it inside the frame's safe margins at ${minTextPx}px or larger for at least ${EXHIBIT_CREDIT_SECONDS}s.`,
        });
      }
    }
  }
  return findings;
}
