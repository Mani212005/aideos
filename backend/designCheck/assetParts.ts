/**
 * File Description: Reads the drawn parts of an SVG asset once for every design check that measures them: its text labels (with fill and size), the parts and groups of its callouts (leaders, anchors, marks), each with its box, inherited paint, nearest id and ancestor chain, cached per file version. Also reads a CSS colour as channels.
 * Inputs and outputs: an SVG source path -> its parts and callouts; a CSS colour -> 0 to 255 channels or null.
 * Used by: backend/designCheck/pictures.ts and backend/designCheck/pictureComposition.ts.
 */

import fs from "node:fs";
import { converter } from "culori";
import { parseSvgDocument, type SvgNode } from "../../src/dl/scene/svgDocument";
import { resolveRepoAssetPath } from "../videoPackageLoader";
import { leafBounds, NON_DRAWING_TAGS, num, numbers, parseTransform, pathPoints, styleValue, type Affine, type Box } from "./svgBounds";

/** Reads a CSS colour as 0 to 255 channels, or null. */
export function channels(css: string): [number, number, number] | null {
  const c = converter("rgb")(css);
  if (!c || c.r === undefined) return null;
  return [c.r, c.g, c.b].map((v) => Math.round(Math.max(0, Math.min(1, v ?? 0)) * 255)) as [number, number, number];
}

/** The attribute that marks an SVG group as a callout of one picture; its value is the picture's asset id. */
export const CALLOUT_ATTR = "data-callout";
/** The attribute that marks the element of a callout whose centre is the point it names on the picture. */
export const ANCHOR_ATTR = "data-anchor";

/** One link of an element's ancestor chain: its id (for animated state), authored transform and opacity. */
export type ChainLink = { id?: string; transform: Affine; opacity: number };

/** One drawn part of an SVG asset the composition rules measure. */
export interface Part {
  name: string;
  /** text: a label; leader: a stroked line, polyline or path inside a callout; anchor: the callout's anchor; mark: any other callout ink. */
  kind: "text" | "leader" | "anchor" | "mark";
  /** The callout group's id and the picture it points at, for parts inside a callout. */
  callout?: { name: string; picture: string };
  box: Box;
  /** A leader's geometry in local units (straight segments through these points). */
  points?: Array<[number, number]>;
  /** A text's size in local units (text parts only). */
  fontSize?: number;
  /** A text's fill or a leader's stroke. */
  color?: [number, number, number];
  strokeOnly: boolean;
  chain: ChainLink[];
}

/** One callout group of an asset: its id, the picture it names and whether it marks an anchor. */
export interface CalloutGroup {
  name: string;
  picture: string;
  anchors: number;
}

/** The parts and callouts of an SVG asset document. */
export interface AssetComposition {
  parts: Part[];
  callouts: CalloutGroup[];
}

/** Composition data per SVG file version. */
const COMPOSITION_CACHE = new Map<string, AssetComposition>();

/** A leader's points: a line's two ends, a polyline's points or a path's points. */
function leaderPoints(node: SvgNode): Array<[number, number]> {
  if (node.tag === "line") {
    const n = (k: string) => Number.parseFloat(node.attrs[k] ?? "0") || 0;
    return [[n("x1"), n("y1")], [n("x2"), n("y2")]];
  }
  if (node.tag === "polyline") {
    const n = numbers(node.attrs.points ?? "");
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]]);
    return pts;
  }
  return pathPoints(node.attrs.d ?? "");
}

/** Reads the labels, callout parts and callout groups of an SVG asset, with inherited fill and stroke. */
export function assetComposition(svgSource: string): AssetComposition {
  const file = resolveRepoAssetPath(svgSource);
  if (!fs.existsSync(file)) return { parts: [], callouts: [] };
  const stat = fs.statSync(file);
  const key = `${file}:${stat.mtimeMs}:${stat.size}`;
  const cached = COMPOSITION_CACHE.get(key);
  if (cached) return cached;
  const out: AssetComposition = { parts: [], callouts: [] };
  let doc;
  try {
    doc = parseSvgDocument(fs.readFileSync(file, "utf8"));
  } catch {
    return out; // The scene rule reports artwork that does not parse.
  }
  const visit = (node: SvgNode, chain: ChainLink[], paint: { fill: string; stroke: string }, nearestId: string | undefined, callout: { group: CalloutGroup } | undefined) => {
    if (NON_DRAWING_TAGS.has(node.tag) || node.attrs.display === "none" || node.attrs.visibility === "hidden") return;
    const here = [...chain, { id: node.attrs.id, transform: parseTransform(node.attrs.transform), opacity: num(node, "opacity", 1) }];
    const own = { fill: node.tag === "line" ? "none" : styleValue(node, "fill") ?? paint.fill, stroke: styleValue(node, "stroke") ?? paint.stroke };
    const name = node.attrs.id ?? nearestId;
    let inCallout = callout;
    const pictureId = node.attrs[CALLOUT_ATTR];
    if (pictureId !== undefined) {
      const group: CalloutGroup = { name: name ?? `${node.tag} callout`, picture: pictureId.trim(), anchors: 0 };
      out.callouts.push(group);
      inCallout = { group };
    }
    const box = leafBounds(node);
    const isAnchor = node.attrs[ANCHOR_ATTR] !== undefined && node.attrs[ANCHOR_ATTR] !== "false";
    if (box) {
      const strokeOnly = own.fill === "none" && own.stroke !== "none";
      const base = { name: name ?? node.tag, box, strokeOnly, chain: here, ...(inCallout ? { callout: { name: inCallout.group.name, picture: inCallout.group.picture } } : {}) };
      if (node.tag === "text") {
        const color = own.fill === "none" ? null : channels(own.fill);
        out.parts.push({ ...base, kind: "text", fontSize: Number.parseFloat(styleValue(node, "font-size") ?? "16") || 16, ...(color ? { color } : {}) });
      } else if (inCallout && isAnchor) {
        inCallout.group.anchors++;
        out.parts.push({ ...base, kind: "anchor" });
      } else if (inCallout && ["line", "polyline", "path"].includes(node.tag) && own.stroke !== "none") {
        const color = channels(own.stroke);
        out.parts.push({ ...base, kind: "leader", points: leaderPoints(node), ...(color ? { color } : {}) });
      } else if (inCallout && !(own.fill === "none" && own.stroke === "none")) {
        out.parts.push({ ...base, kind: "mark" });
      }
    }
    if (node.tag === "text") return;
    for (const child of node.children) visit(child, here, own, name, inCallout);
  };
  for (const child of doc.children) visit(child, [], { fill: "#000000", stroke: "none" }, undefined, undefined);
  COMPOSITION_CACHE.set(key, out);
  return out;
}

