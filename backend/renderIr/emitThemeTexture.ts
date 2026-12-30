/**
 * File Description: The theme texture of the Render IR emitter (native renderer Phase 2, P2.4a): lowers the `blueprint-grid` and `subtle-dots` patterns into one frame-sized SVG asset of explicit shapes, and generates deterministic procedural RGBA PNG paper grain for `paper-fibers` themes (`paper-white`, `parchment`, `charcoal`) so both node-graph films (in the `/7` underlay) and scene films (at the base of the `/11` overlay, above the stage and below cards and chrome) carry real tactile paper texture scaled with the end card's slow push.
 * Inputs and outputs: a background theme, the frame size, the end card's push per frame and the last frame -> the texture's asset, its package file (SVG text or PNG bytes) and its transform group node, or null for a theme without a texture.
 * Used by: backend/renderIr/emit.ts (build).
 */

import type { BackgroundTheme } from "../../src/dl/tokens";
import { encodeRawPng } from "../pictures/png";
import { sha256Hex } from "../sha256";
import { linearKeyframes } from "./irValues";
import type { PackageFile } from "./emitTypes";
import type { Asset, Node } from "./schema";

/** The texture as the emitter places it: its asset, the generated file and the texture group node. */
export interface ThemeTexture {
  asset: Asset;
  file: PackageFile;
  node: Node;
}

/**
 * The colour behind a node-graph canvas: the theme's own canvas colour. Both grid patterns and balanced paper grain keep the
 * base canvas tone intact (no uniform darkening wash), so card backdrops blur against the true theme canvas colour.
 */
export function canvasBehindGraph(_theme: BackgroundTheme, canvasHex: string): string {
  return canvasHex;
}

/** The package path of the generated SVG texture artwork (blueprint-grid and subtle-dots). */
const TEXTURE_PATH = "visuals/theme-texture.svg";

/** The blueprint grid (`bp-small` 20 px tiles inside `bp-large` 100 px tiles), each line the tile-clipped half of its stroke. */
function blueprintGrid(width: number, height: number): string {
  const out: string[] = [];
  const lines = (step: number, thickness: number, alpha: number) => {
    for (let x = 0; x < width; x += step) out.push(`<rect x="${x}" y="0" width="${thickness}" height="${height}" fill="#FFFFFF" fill-opacity="${alpha}"/>`);
    for (let y = 0; y < height; y += step) out.push(`<rect x="0" y="${y}" width="${width}" height="${thickness}" fill="#FFFFFF" fill-opacity="${alpha}"/>`);
  };
  // The small tiles fill the large one first, then the large tile's own edge is drawn over them.
  lines(20, 0.25, 0.18);
  lines(100, 0.5, 0.35);
  return out.join("");
}

/** The dot matrix (`dot-pat` 24 px tiles): one dot of radius 1.2 at each tile's centre, in the theme ink at 30%. */
function subtleDots(width: number, height: number, ink: string): string {
  const out: string[] = [];
  for (let y = 0; y < height; y += 24) for (let x = 0; x < width; x += 24) out.push(`<circle cx="${x + 12}" cy="${y + 12}" r="1.2" fill="${ink}" fill-opacity="0.3"/>`);
  return out.join("");
}

interface PaperPalette {
  seed: number;
  shadowRgb: readonly [number, number, number];
  lightRgb: readonly [number, number, number];
  shadowStrength: number;
  lightStrength: number;
  maxAlpha: number;
  fleckRate: number;
}

/** Per-theme archival paper grain recipes: zero-mean organic fibers and tooth tuned to each stock's luminance. */
const PAPER_PALETTES: Record<string, PaperPalette> = {
  "paper-white": {
    seed: 0x51a7c301,
    shadowRgb: [122, 112, 96],
    lightRgb: [255, 253, 248],
    shadowStrength: 0.16,
    lightStrength: 0.10,
    maxAlpha: 0.20,
    fleckRate: 0.0016,
  },
  parchment: {
    seed: 0x73e9a109,
    shadowRgb: [112, 86, 58],
    lightRgb: [255, 250, 240],
    shadowStrength: 0.20,
    lightStrength: 0.11,
    maxAlpha: 0.24,
    fleckRate: 0.0024,
  },
  charcoal: {
    seed: 0x2c4b9f17,
    shadowRgb: [0, 0, 0],
    lightRgb: [216, 218, 228],
    shadowStrength: 0.18,
    lightStrength: 0.075,
    maxAlpha: 0.15,
    fleckRate: 0.0014,
  },
};

/** Deterministic integer 2D hash returning a float in [0, 1). */
function hash2d(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth cubic interpolation weight. */
function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Smooth bilinear value noise in [-1, 1] at a given cell width and height. */
function valueNoise(x: number, y: number, cellW: number, cellH: number, seed: number): number {
  const gx = x / cellW;
  const gy = y / cellH;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = smooth(gx - x0);
  const fy = smooth(gy - y0);
  const n00 = hash2d(x0, y0, seed);
  const n10 = hash2d(x0 + 1, y0, seed);
  const n01 = hash2d(x0, y0 + 1, seed);
  const n11 = hash2d(x0 + 1, y0 + 1, seed);
  const nx0 = n00 + (n10 - n00) * fx;
  const nx1 = n01 + (n11 - n01) * fx;
  return (nx0 + (nx1 - nx0) * fy) * 2 - 1;
}

/** Deterministic PRNG (mulberry32) for sparse organic paper fibers. */
function prng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CachedPaperGrain {
  bytes: Uint8Array;
  sha256: string;
  width: number;
  height: number;
  path: string;
}

const paperGrainCache = new Map<string, CachedPaperGrain>();

/** Generates (and caches) a deterministic archival paper-grain RGBA PNG for one paper theme and frame size. */
function paperGrainPng(themeId: string, frameWidth: number, frameHeight: number): CachedPaperGrain {
  const texW = Math.max(1, Math.round(frameWidth / 2));
  const texH = Math.max(1, Math.round(frameHeight / 2));
  const key = `${themeId}:${texW}x${texH}`;
  const cached = paperGrainCache.get(key);
  if (cached) return cached;

  const palette = PAPER_PALETTES[themeId] ?? PAPER_PALETTES["paper-white"];
  const fibers = new Float32Array(texW * texH);
  const rand = prng(palette.seed ^ (texW << 16) ^ texH);
  const fiberCount = Math.round((texW * texH) / 2200);
  for (let i = 0; i < fiberCount; i++) {
    const x0 = rand() * texW;
    const y0 = rand() * texH;
    const len = 10 + rand() * 26;
    // Slight bias toward horizontal/vertical laid fibers with natural scatter.
    const angle = (rand() < 0.65 ? (rand() - 0.5) * 0.45 : rand() * Math.PI);
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const sign = rand() < 0.6 ? -1 : 1;
    const weight = sign * (0.25 + rand() * 0.35);
    const steps = Math.ceil(len);
    for (let s = 0; s <= steps; s++) {
      const px = Math.round(x0 + dx * s);
      const py = Math.round(y0 + dy * s);
      if (px < 0 || px >= texW || py < 0 || py >= texH) continue;
      // Taper ends softly so fibers blend organically into the sheet.
      const env = Math.sin((s / steps) * Math.PI);
      fibers[py * texW + px] += weight * env;
    }
  }

  const rgba = new Uint8Array(texW * texH * 4);
  const [sr, sg, sb] = palette.shadowRgb;
  const [lr, lg, lb] = palette.lightRgb;
  for (let y = 0; y < texH; y++) {
    const row = y * texW;
    for (let x = 0; x < texW; x++) {
      const coarse = valueNoise(x, y, 36, 36, palette.seed + 1);
      const laidH = valueNoise(x, y, 9, 2.5, palette.seed + 2);
      const laidV = valueNoise(x, y, 2.5, 10, palette.seed + 3);
      const tooth = hash2d(x, y, palette.seed + 4) * 2 - 1;
      const fleckRoll = hash2d(x, y, palette.seed + 5);
      const fleck = fleckRoll < palette.fleckRate ? -0.75 : fleckRoll > 1 - palette.fleckRate * 0.5 ? 0.55 : 0;
      const h = 0.18 * coarse + 0.28 * laidH + 0.18 * laidV + 0.36 * tooth + fibers[row + x] + fleck;
      const out = (row + x) * 4;
      if (h < 0) {
        const a = Math.min(palette.maxAlpha, -h * palette.shadowStrength);
        rgba[out] = sr;
        rgba[out + 1] = sg;
        rgba[out + 2] = sb;
        rgba[out + 3] = Math.round(a * 255);
      } else {
        const a = Math.min(palette.maxAlpha, h * palette.lightStrength);
        rgba[out] = lr;
        rgba[out + 1] = lg;
        rgba[out + 2] = lb;
        rgba[out + 3] = Math.round(a * 255);
      }
    }
  }

  const png = encodeRawPng(texW, texH, rgba, 4, 6);
  const sha256 = sha256Hex(png);
  const entry: CachedPaperGrain = {
    bytes: new Uint8Array(png.buffer, png.byteOffset, png.byteLength),
    sha256,
    width: texW,
    height: texH,
    path: `pictures/paper-grain-${themeId}-${texW}x${texH}.png`,
  };
  paperGrainCache.set(key, entry);
  return entry;
}

/** Wraps a texture child node in the end card's slow-push group about the frame centre. */
function holdGroup(width: number, height: number, holdScale: (f: number) => number, last: number, child: Node): Node {
  return {
    kind: "group", id: "theme-texture-hold", x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [
      { property: "scale", keyframes: linearKeyframes(holdScale, 0, last) },
      { property: "x", keyframes: linearKeyframes((f) => (width / 2) * (1 - holdScale(f)), 0, last) },
      { property: "y", keyframes: linearKeyframes((f) => (height / 2) * (1 - holdScale(f)), 0, last) },
    ],
    children: [child],
  };
}

/**
 * The lowered texture of a theme, or null when the theme has none (`none`). `holdScale` is the end card's push (scales the
 * texture with the canvas about the frame centre; drift does not reach the texture).
 */
export function themeTexture(theme: BackgroundTheme, width: number, height: number, holdScale: (f: number) => number, last: number): ThemeTexture | null {
  if (theme.gridType === "paper-fibers") {
    const grain = paperGrainPng(theme.id, width, height);
    const asset: Asset = { kind: "image", id: "img-theme-texture", path: grain.path, sha256: grain.sha256, width: grain.width, height: grain.height };
    const node = holdGroup(width, height, holdScale, last, {
      kind: "image", id: "theme-texture", asset: "img-theme-texture",
      x: width / 2, y: height / 2, scale: 1, rotation: 0, layer: 0, width, height, element: "paper-grain",
      tracks: [], elementTracks: [],
    });
    return { asset, file: { path: grain.path, bytes: grain.bytes }, node };
  }
  let body: string;
  let opacity: number;
  if (theme.gridType === "blueprint-grid") {
    body = blueprintGrid(width, height);
    opacity = 0.45;
  } else if (theme.gridType === "subtle-dots") {
    body = subtleDots(width, height, theme.ink);
    opacity = 0.35;
  } else {
    return null;
  }
  const text = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><g id="theme-texture-grid">${body}</g></svg>`;
  const node = holdGroup(width, height, holdScale, last, {
    kind: "svg", id: "theme-texture", asset: "svg-theme-texture", x: 0, y: 0, scale: 1, rotation: 0, layer: 0,
    tracks: [{ property: "opacity", keyframes: [{ frame: 0, value: opacity }] }],
    elementTracks: [],
  });
  return { asset: { kind: "svg", id: "svg-theme-texture", path: TEXTURE_PATH, elementIds: ["theme-texture-grid"] }, file: { path: TEXTURE_PATH, text }, node };
}
