/**
 * File Description: Holds pictures to the shot they name, and lowers shot-bound exhibit designs to ordinary scene pictures, cue-timed fades, zooms to a region, highlight boxes and the source credit.
 * Inputs and outputs: design, narration cues and package evidence -> resolved pictures and a design the scene compiler already accepts.
 * Used by: the design and reel builders.
 */

import fs from "node:fs";
import path from "node:path";
import { resolveExhibit } from "../pictures/exhibits";
import { el, g, PAL, stroke, text } from "../sceneKit/svg";
import type { Cues } from "../sceneKit/timing";
import type { RasterSource } from "../../src/dl/scene/types";
import { resolveCue } from "./cues";
import { sha256Hex } from "../sha256";
import type { DesignSpec, SpecClip, SpecExhibit } from "./spec";

export const EXHIBIT_CREDIT_SECONDS = 2;
export const EXHIBIT_CREDIT_FONT_PX = 28;
export const EXHIBIT_SVG_NAME = /^exhibit--[0-9a-f]{64}\.svg$/;

/** Draws the credit line "Source: <owner>" on its own backing, sized around the complete name and centred on its origin. */
export function exhibitCreditSvg(owner: string): string {
  const label = `Source: ${owner}`;
  const width = label.length * EXHIBIT_CREDIT_FONT_PX * 0.64 + 32;
  const art = g("credit", 0, 0, [
    el("rect", { x: -width / 2, y: -32, width, height: 48, rx: 7, fill: PAL.surface }),
    text(label, { id: "credit-text", y: 0, size: EXHIBIT_CREDIT_FONT_PX, face: "mono", weight: 500, anchor: "middle", fill: PAL.ink }),
  ].join(""));
  return `<svg xmlns="http://www.w3.org/2000/svg">${art}</svg>\n`;
}

/** Returns the immutable package-relative file name of generated exhibit artwork. */
export function exhibitArtworkFile(svg: string): string {
  return `visuals/exhibit--${sha256Hex(Buffer.from(svg))}.svg`;
}

/** Stores hashed SVG artwork atomically, keeping artwork that earlier builds still refer to. */
function writeExhibitArtwork(pkg: string, svg: string): string {
  const rel = exhibitArtworkFile(svg);
  const file = path.join(pkg, rel);
  const visuals = path.dirname(file);
  fs.mkdirSync(visuals, { recursive: true });
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === svg) return rel;
  const temp = fs.mkdtempSync(path.join(visuals, ".exhibit-"));
  try {
    const staging = path.join(temp, "art.svg");
    fs.writeFileSync(staging, svg);
    fs.renameSync(staging, file);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return rel;
}

/** Draws each box with a dark and a light stroke so it can be seen on either tone of chart; strokes keep their on-screen width at any picture scale and at the focus zoom. */
function highlightSvg(raster: RasterSource, boxes: SpecExhibit["highlights"], magnification: number): string {
  const artwork = boxes.map((box) => {
    const rect = { x: box.x - raster.width / 2, y: box.y - raster.height / 2, width: box.width, height: box.height };
    return el("rect", { ...rect, ...stroke(PAL.canvas, 7 / magnification) }) + el("rect", { ...rect, ...stroke(PAL.ink, 3 / magnification) });
  });
  return `<svg xmlns="http://www.w3.org/2000/svg">${g("highlights", 0, 0, artwork.join(""))}</svg>\n`;
}

/** Creates the opacity tracks that show a picture for exactly one shot, fading in and out. */
function visibilityClips(asset: string, target: string, start: number, end: number, fade: number): SpecClip[] {
  const property = "opacity";
  return [
    { id: `${asset}-in`, asset, targets: [target], property, from: 0, to: 1, start, end: start + fade },
    { id: `${asset}-out`, asset, targets: [target], property, from: 1, to: 0, start: end - fade, end },
  ];
}

/** Moves the focus region's centre to the picture's position while zooming about the picture's own centre (scale and translate are in the original's pixels). */
function focusClips(asset: string, target: string, focus: NonNullable<SpecExhibit["focus"]>, raster: RasterSource, start: number, end: number): SpecClip[] {
  const { region, zoom } = focus;
  const centerX = region.x + region.width / 2 - raster.width / 2;
  const centerY = region.y + region.height / 2 - raster.height / 2;
  const motion = { asset, targets: [target], start, end };
  return [
    { ...motion, id: `${asset}-zoom`, property: "scale", from: 1, to: zoom, origin: [0, 0] },
    { ...motion, id: `${asset}-pan-x`, property: "translateX", from: 0, to: -zoom * centerX },
    { ...motion, id: `${asset}-pan-y`, property: "translateY", from: 0, to: -zoom * centerY },
  ];
}

/** Shows every picture that names its shot from the first frame of that shot to its last; a shot the reel leaves out takes its pictures along. */
function holdToShots(spec: DesignSpec, cues: Cues): DesignSpec {
  const left = new Set<string>();
  const clips: SpecClip[] = [];
  for (const asset of spec.assets) {
    const { id } = asset, shot = "shot" in asset ? asset.shot : undefined;
    if (!shot) continue;
    if (cues.collapsed?.has(shot)) {
      left.add(id);
      continue;
    }
    if (spec.clips.some((clip) => clip.asset === id && clip.property === "opacity")) throw new Error(`Picture "${id}" names its shot "${shot}", which already shows and hides it: take out its opacity clips, or take out "shot"`);
    let start: number, end: number;
    try {
      [start, end] = [cues.from(shot), cues.to(shot)];
    } catch (error) {
      throw new Error(`Picture "${id}" in shot "${shot}": ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    const cut = { asset: id, targets: [id], property: "opacity" as const };
    if (start > 0) clips.push({ ...cut, id: `${id}-in`, from: 0, to: 1, start: start - 1, end: start });
    if (end < cues.durationFrames) clips.push({ ...cut, id: `${id}-out`, from: 1, to: 0, start: end - 1, end });
  }
  if (left.size === 0 && clips.length === 0) return spec;
  return { ...spec, assets: spec.assets.filter(({ id }) => !left.has(id)), clips: [...spec.clips.filter(({ asset }) => !left.has(asset)), ...clips] } as DesignSpec;
}

/** Holds pictures to their shots and lowers every kept exhibit to the assets and clips already checked by the normal design pipeline. */
export function prepareExhibitDesign(pkg: string, slug: string, designed: DesignSpec, cues: Cues, fps: number): { spec: DesignSpec; sources: Record<string, RasterSource> } {
  const spec = holdToShots(designed, cues);
  if (!spec.exhibits?.length) return { spec, sources: {} };
  const assets: DesignSpec["assets"] = [];
  const clips: SpecClip[] = [];
  const sources: Record<string, RasterSource> = Object.create(null) as Record<string, RasterSource>;
  const assetIds = new Set(["background", ...spec.assets.map(({ id }) => id)]);
  const pictureIds = new Set(spec.pictures?.items.map(({ id }) => id));
  for (const exhibit of spec.exhibits) {
    const { id, shot, position, scale, layer, focus, highlights } = exhibit;
    try {
      const highlightsId = `${id}-highlights`;
      const creditId = `${id}-credit`;
      const ids = [id, creditId, ...(highlights.length ? [highlightsId] : [])];
      if (ids.some((candidate) => assetIds.has(candidate)) || pictureIds.has(id)) throw new Error("id conflicts with another design asset");
      ids.forEach((candidate) => assetIds.add(candidate));
      if (cues.collapsed?.has(shot)) continue;
      const start = cues.from(shot);
      const end = cues.to(shot) - 1;
      const fade = Math.max(1, Math.round(fps * 0.15));
      if (end - start - 2 * fade + 1 < EXHIBIT_CREDIT_SECONDS * fps) throw new Error("choose a shot with room for two seconds of full credit plus entry and exit fades");
      const { raster, record } = resolveExhibit(pkg, slug, id, exhibit.sha256);
      const outside = ({ x, y, width, height }: SpecExhibit["highlights"][number]) => x + width > raster.width || y + height > raster.height;
      if (highlights.some(outside)) throw new Error(`a highlight box lies outside the ${raster.width} x ${raster.height} original`);
      let focusFrames: [number, number] | undefined;
      if (focus) {
        if (outside(focus.region)) throw new Error(`the focus region lies outside the ${raster.width} x ${raster.height} original`);
        const from = resolveCue(focus.start, cues), to = resolveCue(focus.end, cues);
        if (from < start || to > end || from >= to) throw new Error("focus cues must make a forward move inside the exhibit shot");
        focusFrames = [from, to];
      }
      sources[id] = { ...raster, exhibit: { id, creditAssetId: creditId } };
      assets.push({ id, picture: id, position, scale, layer, rotation: 0, opacity: 1 });
      clips.push(...visibilityClips(id, id, start, end, fade));
      if (focus && focusFrames) clips.push(...focusClips(id, id, focus, raster, ...focusFrames));
      const creditFile = writeExhibitArtwork(pkg, exhibitCreditSvg(record.source.owner));
      const creditPosition = exhibit.creditPosition ?? [position[0], position[1] + (raster.height * scale) / 2 + 60];
      assets.push({ id: creditId, file: creditFile, position: creditPosition, scale: 1, layer: layer + 2, rotation: 0, opacity: 1 });
      clips.push(...visibilityClips(creditId, "credit", start, end, fade));
      if (highlights.length) {
        const file = writeExhibitArtwork(pkg, highlightSvg(raster, highlights, scale * (focus?.zoom ?? 1)));
        assets.push({ id: highlightsId, file, position, scale, layer: layer + 1, rotation: 0, opacity: 1 });
        clips.push(...visibilityClips(highlightsId, "highlights", start, end, fade));
        if (focus && focusFrames) clips.push(...focusClips(highlightsId, "highlights", focus, raster, ...focusFrames));
      }
    } catch (error) {
      throw new Error(`Exhibit "${id}" in shot "${shot}": ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  return { spec: { ...spec, assets: [...spec.assets, ...assets], clips: [...spec.clips, ...clips] } as DesignSpec, sources };
}
