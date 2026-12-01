/**
 * File Description: Lowers shot-bound exhibit designs to ordinary scene pictures and cue-timed fades.
 * Inputs and outputs: design, narration cues and package evidence -> resolved pictures and a design the scene compiler already accepts.
 * Used by: the design and reel builders.
 */

import { resolveExhibit } from "../pictures/exhibits";
import type { Cues } from "../sceneKit/timing";
import type { RasterSource } from "../../src/dl/scene/types";
import type { DesignSpec, LegacyDesignSpec, SpecClip } from "./spec";

/** Creates the opacity tracks that show a picture for exactly one shot, fading in and out. */
function visibilityClips(asset: string, start: number, end: number, fade: number): SpecClip[] {
  const property = "opacity";
  return [
    { id: `${asset}-in`, asset, targets: [asset], property, from: 0, to: 1, start, end: start + fade },
    { id: `${asset}-out`, asset, targets: [asset], property, from: 1, to: 0, start: end - fade, end },
  ];
}

/** Lowers every kept exhibit to the assets and clips already checked by the normal design pipeline. */
export function prepareExhibitDesign(pkg: string, slug: string, spec: DesignSpec, cues: Cues, fps: number): { spec: DesignSpec; sources: Record<string, RasterSource> } {
  if (!spec.exhibits?.length) return { spec, sources: {} };
  const assets: LegacyDesignSpec["assets"] = [];
  const clips: SpecClip[] = [];
  const sources: Record<string, RasterSource> = Object.create(null) as Record<string, RasterSource>;
  const assetIds = new Set(["background", ...spec.assets.map(({ id }) => id)]);
  const pictureIds = new Set(spec.pictures?.items.map(({ id }) => id));
  for (const exhibit of spec.exhibits) {
    const { id, shot, position, scale, layer } = exhibit;
    try {
      if (assetIds.has(id) || pictureIds.has(id)) throw new Error("id conflicts with another design asset");
      assetIds.add(id);
      if (cues.collapsed?.has(shot)) continue;
      const start = cues.from(shot);
      const end = cues.to(shot) - 1;
      const fade = Math.max(1, Math.round(fps * 0.15));
      if (end - start < 2 * fade) throw new Error("choose a shot long enough for the picture to fade in and out");
      const { raster } = resolveExhibit(pkg, slug, id, exhibit.sha256);
      sources[id] = { ...raster, exhibit: { id } };
      assets.push({ id, picture: id, position, scale, layer, rotation: 0, opacity: 1 });
      clips.push(...visibilityClips(id, start, end, fade));
    } catch (error) {
      throw new Error(`Exhibit "${id}" in shot "${shot}": ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { spec: { ...spec, assets: [...spec.assets, ...assets], clips: [...spec.clips, ...clips] } as DesignSpec, sources };
}
