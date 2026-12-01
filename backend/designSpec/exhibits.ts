/**
 * File Description: Lowers shot-bound exhibit designs to ordinary scene pictures and cue-timed fades and zooms to a region.
 * Inputs and outputs: design, narration cues and package evidence -> resolved pictures and a design the scene compiler already accepts.
 * Used by: the design and reel builders.
 */

import { resolveExhibit } from "../pictures/exhibits";
import type { Cues } from "../sceneKit/timing";
import type { RasterSource } from "../../src/dl/scene/types";
import { resolveCue } from "./cues";
import type { DesignSpec, LegacyDesignSpec, SpecClip, SpecExhibit } from "./spec";

/** Creates the opacity tracks that show a picture for exactly one shot, fading in and out. */
function visibilityClips(asset: string, start: number, end: number, fade: number): SpecClip[] {
  const property = "opacity";
  return [
    { id: `${asset}-in`, asset, targets: [asset], property, from: 0, to: 1, start, end: start + fade },
    { id: `${asset}-out`, asset, targets: [asset], property, from: 1, to: 0, start: end - fade, end },
  ];
}

/** Moves the focus region's centre to the picture's position while zooming about the picture's own centre (scale and translate are in the original's pixels). */
function focusClips(asset: string, focus: NonNullable<SpecExhibit["focus"]>, raster: RasterSource, start: number, end: number): SpecClip[] {
  const { region, zoom } = focus;
  const centerX = region.x + region.width / 2 - raster.width / 2;
  const centerY = region.y + region.height / 2 - raster.height / 2;
  const motion = { asset, targets: [asset], start, end };
  return [
    { ...motion, id: `${asset}-zoom`, property: "scale", from: 1, to: zoom, origin: [0, 0] },
    { ...motion, id: `${asset}-pan-x`, property: "translateX", from: 0, to: -zoom * centerX },
    { ...motion, id: `${asset}-pan-y`, property: "translateY", from: 0, to: -zoom * centerY },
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
    const { id, shot, position, scale, layer, focus } = exhibit;
    try {
      if (assetIds.has(id) || pictureIds.has(id)) throw new Error("id conflicts with another design asset");
      assetIds.add(id);
      if (cues.collapsed?.has(shot)) continue;
      const start = cues.from(shot);
      const end = cues.to(shot) - 1;
      const fade = Math.max(1, Math.round(fps * 0.15));
      if (end - start < 2 * fade) throw new Error("choose a shot long enough for the picture to fade in and out");
      const { raster } = resolveExhibit(pkg, slug, id, exhibit.sha256);
      let focusFrames: [number, number] | undefined;
      if (focus) {
        const { x, y, width, height } = focus.region;
        if (x + width > raster.width || y + height > raster.height) throw new Error(`the focus region lies outside the ${raster.width} x ${raster.height} original`);
        const from = resolveCue(focus.start, cues), to = resolveCue(focus.end, cues);
        if (from < start || to > end || from >= to) throw new Error("focus cues must make a forward move inside the exhibit shot");
        focusFrames = [from, to];
      }
      sources[id] = { ...raster, exhibit: { id } };
      assets.push({ id, picture: id, position, scale, layer, rotation: 0, opacity: 1 });
      clips.push(...visibilityClips(id, start, end, fade));
      if (focus && focusFrames) clips.push(...focusClips(id, focus, raster, ...focusFrames));
    } catch (error) {
      throw new Error(`Exhibit "${id}" in shot "${shot}": ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { spec: { ...spec, assets: [...spec.assets, ...assets], clips: [...spec.clips, ...clips] } as DesignSpec, sources };
}
