/**
 * File Description: The chrome of an anchored stage panel in the Render IR emitter (native Phase 2, P2.4): at one frame of its shot, the panel Film.tsx's `Stage` lays out (src/dl/stagePanel.ts) is painted in Blink's pixel-snapped border box: its CSS drop shadow (`0 16px 40px rgba(0, 0, 0, 0.35)`, blurred, offset and cut out of the rounded box as Chrome paints an outer `box-shadow`) as a generated SVG asset, its surface fill and its 1 px hairline border as rects, and its content is clipped (`overflow: hidden`) to the snapped padding box by a `/12` group clip. A scene film's panel also puts its text scrim (a gradient band across the middle of the padding box) behind the type.
 * Inputs and outputs: the panel's unsnapped border box, the theme, the card radius and the format -> the panel's chrome nodes, the shadow's generated asset and file, the clip box and the scrim node.
 * Used by: backend/renderIr/emit.ts (the anchored panels of the text cards).
 */

import type { BackgroundTheme } from "../../src/dl/tokens";
import { PANEL_SHADOW, type PanelRect } from "../../src/dl/stagePanel";
import { collectSvgElementIds, parseSvgDocument } from "../../src/dl/scene/svgDocument";
import { outerShadowFilter } from "./emitNodeGraph";
import { snappedPanelRect } from "./emitFootage";
import { cssColor, hexAlpha, rgbHex } from "./irValues";
import type { Asset, Node } from "./schema";

/** A format's key in a per-format placement. */
type FormatKey = "long" | "reel";

/** A panel's generated drop-shadow artwork: its svg asset, the file it is written to and the node that places it. */
export interface PanelShadow {
  asset: Asset;
  file: { path: string; text: string };
  node: Node;
}

/** Formats a number for SVG without float noise. */
function n(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

/**
 * The panel's drop shadow as its own SVG asset over the shadow's extent (the snapped box grown by four blur deviations and the
 * offset), placed at that extent's corner in frame pixels: a rounded rect of the box's shape whose outer-shadow filter
 * (emitNodeGraph.ts `outerShadowFilter`, the one the node-graph cards' CSS shadows use) leaves only the shadow outside the box.
 */
export function panelShadow(id: string, box: PanelRect, radius: number): PanelShadow {
  const { dx, dy, blur, color } = PANEL_SHADOW;
  const pad = 2 * blur + 2 + Math.max(Math.abs(dx), Math.abs(dy));
  const x0 = Math.floor(box.x - pad), y0 = Math.floor(box.y - pad);
  const w = Math.ceil(box.w + 2 * pad), h = Math.ceil(box.h + 2 * pad);
  const local = { x: box.x - x0, y: box.y - y0, w: box.w, h: box.h };
  const filterId = `${id}-f`;
  const text = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs>${outerShadowFilter(filterId, local, dx, dy, blur, color)}</defs>`
    + `<g id="${id}-shadow"><rect x="${n(local.x)}" y="${n(local.y)}" width="${n(local.w)}" height="${n(local.h)}" rx="${n(radius)}" ry="${n(radius)}" fill="#000000" filter="url(#${filterId})"/></g></svg>`;
  const assetId = `svg-${id}`;
  const path = `visuals/${id}.svg`;
  return {
    asset: { kind: "svg", id: assetId, path, elementIds: collectSvgElementIds(parseSvgDocument(text)) },
    file: { path, text },
    node: { kind: "svg", id, asset: assetId, x: x0, y: y0, scale: 1, rotation: 0, layer: 0, tracks: [], elementTracks: [] },
  };
}

/** The panel's surface fill and its 1 px hairline border on their own band (CSS paints the background under the border), rounded by the card radius, in the snapped box. */
export function panelFace(id: string, box: PanelRect, radius: number, theme: BackgroundTheme, format: FormatKey): Node[] {
  return [
    { kind: "rect", id: `${id}-fill`, fill: rgbHex(theme.surface), radius, tracks: [], placement: { [format]: { x: box.x, y: box.y, w: box.w, h: box.h } } },
    { kind: "rect", id: `${id}-border`, radius: radius - 0.5, tracks: [], stroke: { color: cssColor(theme.hairline), width: 1 }, placement: { [format]: { x: box.x + 0.5, y: box.y + 0.5, w: box.w - 1, h: box.h - 1 } } },
  ];
}

/** Blink's pixel-snapped border box of a panel laid out at an unsnapped box: what its shadow, fill and border are painted in. */
export function panelBorderBox(rect: PanelRect): PanelRect {
  return snappedPanelRect(rect);
}

/** The box a panel's `overflow: hidden` clips its content to: the snapped border box inside its 1 px border. */
export function panelClipBox(border: PanelRect): PanelRect {
  return { x: border.x + 1, y: border.y + 1, w: Math.max(0, border.w - 2), h: Math.max(0, border.h - 2) };
}

/**
 * The text scrim Film.tsx puts in a scene film's panel behind its blocks: absolutely placed in the padding box (`left: 0`,
 * `right: 0`), 42% of its height, centred on its middle (`top: 50%` then `translateY(-50%)`), the canvas colour fading in to 86%
 * over its top quarter and out over its bottom quarter.
 */
export function panelScrim(id: string, rect: PanelRect, canvas: string, format: FormatKey): Node {
  const pad = { x: rect.x + 1, y: rect.y + 1, w: rect.w - 2, h: rect.h - 2 };
  return {
    kind: "rect", id, radius: 0, tracks: [],
    gradient: { stops: [
      { offset: 0, color: hexAlpha(canvas, 0) }, { offset: 0.26, color: hexAlpha(canvas, 0.86) },
      { offset: 0.74, color: hexAlpha(canvas, 0.86) }, { offset: 1, color: hexAlpha(canvas, 0) },
    ] },
    placement: { [format]: { x: pad.x, y: pad.y + pad.h / 2 - 0.21 * pad.h, w: pad.w, h: 0.42 * pad.h } },
  };
}
