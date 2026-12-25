/**
 * File Description: Draws a code-drawn SVG ground into pixels so the ground rule can measure its texture the same way
 * as a plate's. It fills the shapes a native-safe ground is made of (rect, circle, ellipse, polygon, polyline, path and
 * line, with group transforms, fill, stroke, opacity and fill-opacity) over the canvas colour, one sample per pixel at the
 * ground's on-screen size, with the nonzero fill rule. Curves are drawn through their control points and gradients or
 * patterns are not drawn, so a ground is never measured as busier than it is.
 * Inputs and outputs: SVG text, the ground's local box, pixels per local unit and the canvas colour -> an opaque RGBA image.
 * Used by: backend/designCheck/pictures.ts (checkGround).
 */

import { parseSvgDocument, type SvgNode } from "../../src/dl/scene/svgDocument";
import type { RgbaImage } from "../pictures/png";
import { apply, IDENTITY, multiply, NON_DRAWING_TAGS, numbers, parseTransform, styleValue, type Affine, type Box } from "./svgBounds";

/** The largest image side drawn, so a huge ground cannot exhaust memory (larger grounds are drawn at a lower resolution). */
const MAX_SIDE = 4096;

/** One filled shape in pixel coordinates: its closed outlines, colour and opacity. */
interface Shape {
  rings: Array<Array<[number, number]>>;
  rgb: [number, number, number];
  alpha: number;
}

// Reads a numeric attribute, or a fallback.
function num(node: SvgNode, name: string, fallback = 0): number {
  const v = Number.parseFloat(node.attrs[name] ?? "");
  return Number.isFinite(v) ? v : fallback;
}

// Reads a solid colour as 0 to 255 channels; unknown paints, and gradients and patterns unless asked for, give null (not drawn).
function solid(paint: string, toRgb: (css: string) => [number, number, number] | null, gradients: boolean): [number, number, number] | null {
  if (!paint || paint === "none" || paint === "transparent" || (paint.startsWith("url(") && !gradients)) return null;
  return toRgb(paint);
}

// Splits a path into closed outlines (one per subpath), drawing curves through their control points.
function pathRings(d: string): Array<Array<[number, number]>> {
  const rings: Array<Array<[number, number]>> = [];
  let ring: Array<[number, number]> = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  const close = () => {
    if (ring.length > 2) rings.push(ring);
    ring = [];
  };
  for (const seg of d.matchAll(/([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g)) {
    const up = seg[1].toUpperCase();
    const rel = seg[1] !== up;
    if (up === "Z") {
      x = sx;
      y = sy;
      close();
      continue;
    }
    const n = numbers(seg[2]);
    const arity = { M: 2, L: 2, T: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7 }[up] ?? 2;
    for (let i = 0; i + arity <= n.length; i += arity) {
      const a = n.slice(i, i + arity);
      const ox = rel ? x : 0, oy = rel ? y : 0;
      if (up === "M" && i === 0) {
        close();
        x = a[0] + ox;
        y = a[1] + oy;
        sx = x;
        sy = y;
      } else if (up === "H") x = a[0] + ox;
      else if (up === "V") y = a[0] + oy;
      else if (up === "C") {
        ring.push([a[0] + ox, a[1] + oy], [a[2] + ox, a[3] + oy]);
        x = a[4] + ox;
        y = a[5] + oy;
      } else if (up === "S" || up === "Q") {
        ring.push([a[0] + ox, a[1] + oy]);
        x = a[2] + ox;
        y = a[3] + oy;
      } else if (up === "A") {
        x = a[5] + ox;
        y = a[6] + oy;
      } else {
        x = a[0] + ox;
        y = a[1] + oy;
      }
      if (ring.length === 0 || ring[ring.length - 1][0] !== x || ring[ring.length - 1][1] !== y) ring.push([x, y]);
    }
  }
  close();
  return rings;
}

// The open polyline points of a stroked shape, for drawing its stroke as quads.
function strokeLines(node: SvgNode): Array<Array<[number, number]>> {
  if (node.tag === "line") return [[[num(node, "x1"), num(node, "y1")], [num(node, "x2"), num(node, "y2")]]];
  if (node.tag === "polyline" || node.tag === "polygon") {
    const n = numbers(node.attrs.points ?? "");
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]]);
    return [node.tag === "polygon" && pts.length ? [...pts, pts[0]] : pts];
  }
  if (node.tag === "path") return pathRings(node.attrs.d ?? "").map((r) => [...r, r[0]]);
  if (node.tag === "rect") {
    const x = num(node, "x"), y = num(node, "y"), w = num(node, "width"), h = num(node, "height");
    return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]];
  }
  return [];
}

// The filled outlines of a shape in its own units.
function fillRings(node: SvgNode): Array<Array<[number, number]>> {
  switch (node.tag) {
    case "rect": {
      const x = num(node, "x"), y = num(node, "y"), w = num(node, "width"), h = num(node, "height");
      return w > 0 && h > 0 ? [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]] : [];
    }
    case "circle":
    case "ellipse": {
      const cx = num(node, "cx"), cy = num(node, "cy");
      const rx = node.tag === "circle" ? num(node, "r") : num(node, "rx"), ry = node.tag === "circle" ? num(node, "r") : num(node, "ry");
      if (rx <= 0 || ry <= 0) return [];
      const steps = 24;
      return [Array.from({ length: steps }, (_, i) => [cx + rx * Math.cos((2 * Math.PI * i) / steps), cy + ry * Math.sin((2 * Math.PI * i) / steps)] as [number, number])];
    }
    case "polygon":
    case "polyline":
      return strokeLines(node).filter((r) => r.length > 2);
    case "path":
      return pathRings(node.attrs.d ?? "");
    default:
      return [];
  }
}

// Fills shapes over a canvas with the nonzero rule, one sample at each pixel centre.
function fill(image: RgbaImage, shape: Shape): void {
  const edges: Array<{ x0: number; y0: number; x1: number; y1: number; dir: number }> = [];
  for (const ring of shape.rings) {
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
      if (ay === by) continue;
      edges.push(ay < by ? { x0: ax, y0: ay, x1: bx, y1: by, dir: 1 } : { x0: bx, y0: by, x1: ax, y1: ay, dir: -1 });
    }
  }
  if (!edges.length) return;
  edges.sort((p, q) => p.y0 - q.y0);
  const top = Math.max(0, Math.floor(edges[0].y0));
  const bottom = Math.min(image.height - 1, Math.ceil(Math.max(...edges.map((e) => e.y1))));
  let next = 0;
  let active: typeof edges = [];
  for (let py = top; py <= bottom; py++) {
    const yc = py + 0.5;
    while (next < edges.length && edges[next].y0 <= yc) active.push(edges[next++]);
    active = active.filter((e) => e.y1 > yc);
    const hits = active.filter((e) => e.y0 <= yc).map((e) => ({ x: e.x0 + ((yc - e.y0) * (e.x1 - e.x0)) / (e.y1 - e.y0), dir: e.dir })).sort((p, q) => p.x - q.x);
    let winding = 0;
    for (let k = 0; k < hits.length - 1; k++) {
      winding += hits[k].dir;
      if (winding === 0) continue;
      const from = Math.max(0, Math.ceil(hits[k].x - 0.5)), to = Math.min(image.width - 1, Math.floor(hits[k + 1].x - 0.5));
      for (let px = from; px <= to; px++) {
        const i = (py * image.width + px) * 4;
        for (let c = 0; c < 3; c++) image.rgba[i + c] = Math.round(image.rgba[i + c] * (1 - shape.alpha) + shape.rgb[c] * shape.alpha);
      }
    }
  }
}

/**
 * Draws an SVG ground's `box` (its local units) at `pxPerUnit` pixels per unit over the canvas colour. `toRgb` reads a CSS
 * colour; it is passed in so this module needs no colour library of its own. With `gradients` it is asked for gradients and patterns too, by their `url(...)`.
 */
export function rasterizeSvgGround(svgText: string, box: Box, pxPerUnit: number, canvas: [number, number, number], toRgb: (css: string) => [number, number, number] | null, gradients = false): RgbaImage {
  const scale = Math.min(pxPerUnit, MAX_SIDE / Math.max(box.x1 - box.x0, box.y1 - box.y0));
  const width = Math.max(1, Math.round((box.x1 - box.x0) * scale)), height = Math.max(1, Math.round((box.y1 - box.y0) * scale));
  const image: RgbaImage = { width, height, rgba: new Uint8Array(width * height * 4) };
  for (let p = 0; p < width * height; p++) image.rgba.set([...canvas, 255], p * 4);
  const toPx: Affine = multiply({ a: scale, b: 0, c: 0, d: scale, e: -box.x0 * scale, f: -box.y0 * scale }, IDENTITY);
  const doc = parseSvgDocument(svgText);
  const visit = (node: SvgNode, m: Affine, paint: { fill: string; stroke: string; strokeWidth: number; opacity: number; fillOpacity: number }) => {
    if (NON_DRAWING_TAGS.has(node.tag) || node.attrs.display === "none" || node.attrs.visibility === "hidden") return;
    const here = multiply(m, parseTransform(node.attrs.transform));
    const own = {
      fill: (styleValue(node, "fill") ?? paint.fill).trim().toLowerCase(),
      stroke: (styleValue(node, "stroke") ?? paint.stroke).trim().toLowerCase(),
      strokeWidth: Number.parseFloat(styleValue(node, "stroke-width") ?? "") || paint.strokeWidth,
      opacity: paint.opacity * (Number.parseFloat(node.attrs.opacity ?? "") >= 0 ? Number.parseFloat(node.attrs.opacity) : 1),
      fillOpacity: Number.parseFloat(styleValue(node, "fill-opacity") ?? "") >= 0 ? Number.parseFloat(styleValue(node, "fill-opacity")!) : paint.fillOpacity,
    };
    if (node.children.length && (node.tag === "g" || node.tag === "svg")) {
      for (const child of node.children) visit(child, here, own);
      return;
    }
    const map = (ring: Array<[number, number]>) => ring.map(([x, y]) => apply(here, x, y));
    const fillRgb = solid(own.fill, toRgb, gradients);
    if (fillRgb && node.tag !== "line") fill(image, { rings: fillRings(node).map(map), rgb: fillRgb, alpha: Math.min(1, own.opacity * own.fillOpacity) });
    const strokeRgb = solid(own.stroke, toRgb, gradients);
    if (strokeRgb && own.strokeWidth > 0) {
      const half = own.strokeWidth / 2;
      for (const line of strokeLines(node)) {
        for (let i = 0; i + 1 < line.length; i++) {
          const [ax, ay] = line[i], [bx, by] = line[i + 1];
          const len = Math.hypot(bx - ax, by - ay);
          if (!len) continue;
          const nx = (-(by - ay) / len) * half, ny = ((bx - ax) / len) * half;
          fill(image, { rings: [map([[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]])], rgb: strokeRgb, alpha: Math.min(1, own.opacity) });
        }
      }
    }
  };
  for (const child of doc.children) visit(child, toPx, { fill: "#000000", stroke: "none", strokeWidth: 1, opacity: 1, fillOpacity: 1 });
  return image;
}
