/**
 * File Description: Deterministic pure TypeScript software renderer for the packed Cinema frame format and texture atlas, with opt-in soft cast shadows from the key lamp, lighter cut edges and box-filter supersampling.
 * Inputs and outputs: PackedFrame binary packet, RGBA atlas buffer, and target dimensions -> RGBA8 pixel Buffer.
 * Used by: backend/cinema/craft/metalStage.ts (non-macOS CI fallback or explicit software backend).
 */

import type { PackedFrame } from "./math3d";

/** Atlas pixel buffer and dimensions for software sampling. */
export interface SoftwareAtlas {
  width: number;
  height: number;
  rgba: Uint8Array;
}

// Clamps a float to [0, 1].
function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// Deterministic grain hash matching the Metal shader noise function.
function filmNoise(x: number, y: number): number {
  const dot = x * 0.06711056 + y * 0.00583715;
  const f1 = dot - Math.floor(dot);
  const v = 52.982 * f1;
  return v - Math.floor(v);
}

// Samples the RGBA atlas with clamped bilinear filtering at pixel coordinates (u, v).
function sampleAtlas(atlas: SoftwareAtlas, uPx: number, vPx: number): [number, number, number, number] {
  const x0 = Math.max(0, Math.min(atlas.width - 1, Math.floor(uPx)));
  const y0 = Math.max(0, Math.min(atlas.height - 1, Math.floor(vPx)));
  const x1 = Math.min(atlas.width - 1, x0 + 1);
  const y1 = Math.min(atlas.height - 1, y0 + 1);
  const fx = clamp01(uPx - x0);
  const fy = clamp01(vPx - y0);

  const i00 = (y0 * atlas.width + x0) * 4;
  const i10 = (y0 * atlas.width + x1) * 4;
  const i01 = (y1 * atlas.width + x0) * 4;
  const i11 = (y1 * atlas.width + x1) * 4;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const r = (atlas.rgba[i00] * w00 + atlas.rgba[i10] * w10 + atlas.rgba[i01] * w01 + atlas.rgba[i11] * w11) / 255;
  const g = (atlas.rgba[i00 + 1] * w00 + atlas.rgba[i10 + 1] * w10 + atlas.rgba[i01 + 1] * w01 + atlas.rgba[i11 + 1] * w11) / 255;
  const b = (atlas.rgba[i00 + 2] * w00 + atlas.rgba[i10 + 2] * w10 + atlas.rgba[i01 + 2] * w01 + atlas.rgba[i11 + 2] * w11) / 255;
  const a = (atlas.rgba[i00 + 3] * w00 + atlas.rgba[i10 + 3] * w10 + atlas.rgba[i01 + 3] * w01 + atlas.rgba[i11 + 3] * w11) / 255;
  return [r, g, b, a];
}

// Projects a world-space point into output pixel coordinates and camera depth d.
function projectPoint(
  wx: number,
  wy: number,
  wz: number,
  params: Float32Array,
  outW: number,
  outH: number,
): [number, number, number] {
  const dist = params[0];
  const focal = params[1];
  const offX = params[2];
  const offY = params[3];
  const refW = Math.max(1, params[18]);
  const refH = Math.max(1, params[19]);
  const aspect = refW / refH;

  const d = Math.max(0.05, dist - wz);
  const ndcX = (wx * focal + offX * d) / d;
  const ndcY = (-(wy * focal + offY * d) * aspect) / d;
  const sx = (ndcX * 0.5 + 0.5) * outW;
  const sy = (0.5 - ndcY * 0.5) * outH;
  return [sx, sy, d];
}

/** Reused span bounds for rowSpan, so the inner raster loops allocate nothing per row. */
const SPAN = { lo: 0, hi: 0 };

// Narrows SPAN to the x range on row rowY where edge (x0, y0) -> (x1, y1) has the third vertex's sign; false when the row misses it.
function clipEdge(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, rowY: number): boolean {
  const side = Math.sign((x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0));
  if (side === 0) return false;
  // e(x) = (x1 - x0) * (rowY - y0) - (y1 - y0) * (x - x0), signed toward the third vertex.
  const slope = -(y1 - y0) * side;
  const at0 = ((x1 - x0) * (rowY - y0) + (y1 - y0) * x0) * side;
  if (slope > 0) SPAN.lo = Math.max(SPAN.lo, -at0 / slope);
  else if (slope < 0) SPAN.hi = Math.min(SPAN.hi, -at0 / slope);
  else if (at0 < 0) return false;
  return true;
}

// Sets SPAN to the pixel columns on row centre rowY that can lie inside the triangle (one pixel of slack each side); false when none can.
function rowSpan(
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  rowY: number, minX: number, maxX: number,
): boolean {
  SPAN.lo = minX + 0.5;
  SPAN.hi = maxX + 0.5;
  if (!clipEdge(ax, ay, bx, by, cx, cy, rowY) || !clipEdge(bx, by, cx, cy, ax, ay, rowY) || !clipEdge(cx, cy, ax, ay, bx, by, rowY)) return false;
  const first = Math.max(minX, Math.floor(SPAN.lo - 0.5) - 1);
  const last = Math.min(maxX, Math.ceil(SPAN.hi - 0.5) + 1);
  SPAN.lo = first;
  SPAN.hi = last;
  return first <= last;
}

// Rasterizes a single triangle with perspective depth buffering and optional front-face atlas sampling.
function rasterTriangle(
  outRgb: Float32Array,
  zBuf: Float32Array,
  outW: number,
  rowStart: number,
  rowEnd: number,
  v0: [number, number, number, number, number],
  v1: [number, number, number, number, number],
  v2: [number, number, number, number, number],
  baseR: number,
  baseG: number,
  baseB: number,
  shadeFactor: number,
  specAdd: number,
  atlas: SoftwareAtlas,
  uvx: number,
  uvy: number,
  uvw: number,
  uvh: number,
  hasTex: boolean,
  lighting: FaceLighting | null = null,
  deferredFace: Int32Array | null = null,
): void {
  const minX = Math.max(0, Math.floor(Math.min(v0[0], v1[0], v2[0])));
  const maxX = Math.min(outW - 1, Math.ceil(Math.max(v0[0], v1[0], v2[0])));
  const minY = Math.max(rowStart, Math.floor(Math.min(v0[1], v1[1], v2[1])));
  const maxY = Math.min(rowEnd - 1, Math.ceil(Math.max(v0[1], v1[1], v2[1])));
  if (maxX < minX || maxY < minY) return;

  const area = (v1[0] - v0[0]) * (v2[1] - v0[1]) - (v2[0] - v0[0]) * (v1[1] - v0[1]);
  if (Math.abs(area) < 1e-4) return;
  const invArea = 1 / area;

  for (let py = minY; py <= maxY; py++) {
    const cy = py + 0.5;
    if (!rowSpan(v0[0], v0[1], v1[0], v1[1], v2[0], v2[1], cy, minX, maxX)) continue;
    const last = SPAN.hi;
    for (let px = SPAN.lo; px <= last; px++) {
      const cx = px + 0.5;
      const w0 = ((v1[0] - cx) * (v2[1] - cy) - (v2[0] - cx) * (v1[1] - cy)) * invArea;
      const w1 = ((v2[0] - cx) * (v0[1] - cy) - (v0[0] - cx) * (v2[1] - cy)) * invArea;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;

      const depth = w0 * v0[2] + w1 * v1[2] + w2 * v2[2];
      const idx = (py - rowStart) * outW + px;
      if (depth >= zBuf[idx]) continue;
      zBuf[idx] = depth;

      let r = baseR;
      let g = baseG;
      let b = baseB;
      if (hasTex) {
        const lu = w0 * v0[3] + w1 * v1[3] + w2 * v2[3];
        const lv = w0 * v0[4] + w1 * v1[4] + w2 * v2[4];
        const [tr, tg, tb, ta] = sampleAtlas(atlas, uvx + lu * uvw, uvy + lv * uvh);
        r = r + (tr - r) * ta;
        g = g + (tg - g) * ta;
        b = b + (tb - b) * ta;
      }

      const o = idx * 3;
      if (lighting) {
        // Defer the shadow: keep the unclamped lit colour, what the lamp adds, and the pixel's true camera depth.
        const gb = lighting.gbuf;
        gb.depth[idx] = 1 / (w0 / v0[2] + w1 / v1[2] + w2 / v2[2]);
        gb.face[idx] = lighting.faceId;
        gb.lamp[o] = r * lighting.direct + specAdd;
        gb.lamp[o + 1] = g * lighting.direct + specAdd;
        gb.lamp[o + 2] = b * lighting.direct + specAdd;
        outRgb[o] = r * shadeFactor + specAdd;
        outRgb[o + 1] = g * shadeFactor + specAdd;
        outRgb[o + 2] = b * shadeFactor + specAdd;
        continue;
      }
      if (deferredFace) deferredFace[idx] = -1;
      outRgb[o] = clamp01(r * shadeFactor + specAdd);
      outRgb[o + 1] = clamp01(g * shadeFactor + specAdd);
      outRgb[o + 2] = clamp01(b * shadeFactor + specAdd);
    }
  }
}

/** World-space light direction toward the studio key lamp, shared by face shading and the shadow map. */
const KEY_LIGHT: readonly [number, number, number] = (() => {
  const len = Math.hypot(-0.55, -0.84, 0.83);
  return [-0.55 / len, -0.84 / len, 0.83 / len] as const;
})();

/** Longest side of the light-space depth map in texels. */
const SHADOW_MAP_TEXELS = 2048;

/** Farthest occluder distance (world units) that the blocker search reaches for. */
const SHADOW_SEARCH_DISTANCE = 1.2;

/** Fixed Poisson disk on the unit circle used for the blocker search and the percentage-closer filter. */
const POISSON_TAPS: ReadonlyArray<readonly [number, number]> = [
  [-0.613, 0.617], [0.17, -0.04], [-0.299, -0.792], [0.645, 0.493], [-0.651, -0.072], [0.421, -0.737],
  [-0.072, 0.902], [0.89, -0.183], [-0.932, 0.344], [0.035, -0.437], [0.377, 0.154], [-0.363, 0.278],
  [0.676, -0.548], [-0.196, -0.239], [0.208, 0.598], [-0.746, -0.552],
];

/** The blocker search uses every other Poisson tap. */
const BLOCKER_TAPS = 8;

/** Precomputed disk rotations, picked per pixel so the filter shows fine grain instead of banding. */
const TAP_TURNS: ReadonlyArray<readonly [number, number]> = Array.from({ length: 32 }, (_, i) => [Math.cos(i * Math.PI / 16), Math.sin(i * Math.PI / 16)] as const);

/** Light-space depth map that answers how much of the key lamp a world point can see. */
interface ShadowMap {
  /** Light-space axes: u and v span the map, f points toward the lamp. */
  u: readonly [number, number, number];
  v: readonly [number, number, number];
  f: readonly [number, number, number];
  minS: number;
  minT: number;
  /** Texels per world unit. */
  scale: number;
  width: number;
  height: number;
  /** Highest point toward the lamp per texel; -Infinity where nothing is drawn. */
  top: Float32Array;
  /** 0 turns shadows off; 1 removes all direct light inside a full shadow. */
  strength: number;
  /** Tangent of the lamp's apparent half-size: penumbra width per unit of occluder distance. */
  lampSize: number;
}

/** Per-pixel record kept while boxes rasterize, so each visible pixel looks up the shadow map once. */
interface ShadowGBuffer {
  /** True (perspective-correct) camera depth of the visible surface. */
  depth: Float32Array;
  /** Index into the face normal table, or -1 where the pixel needs no shadow. */
  face: Int32Array;
  /** Colour the key lamp adds at the pixel (unclamped RGB). */
  lamp: Float32Array;
  /** Outward unit normal per shadowed face, flattened. */
  normals: number[];
}

/** Per-face inputs for deferring a lit face's shadow. */
interface FaceLighting {
  gbuf: ShadowGBuffer;
  faceId: number;
  direct: number;
}

// Reads the stored height toward the lamp at light-space coordinates (s, t), or -Infinity outside the map.
function shadowTop(map: ShadowMap, s: number, t: number): number {
  const x = Math.floor((s - map.minS) * map.scale);
  const y = Math.floor((t - map.minT) * map.scale);
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return -Infinity;
  return map.top[y * map.width + x];
}

// Estimates the lit fraction of the key lamp at a world point with a blocker search and a penumbra-sized percentage-closer filter.
function shadowVisibility(
  map: ShadowMap,
  wx: number,
  wy: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
  px: number,
  py: number,
): number {
  const texel = 1 / map.scale;
  // Normal offset keeps a face from shadowing itself at grazing angles.
  const ox = wx + nx * texel * 1.5;
  const oy = wy + ny * texel * 1.5;
  const oz = wz + nz * texel * 1.5;
  const s = ox * map.u[0] + oy * map.u[1] + oz * map.u[2];
  const t = ox * map.v[0] + oy * map.v[1] + oz * map.v[2];
  const h = ox * map.f[0] + oy * map.f[1] + oz * map.f[2];
  const bias = texel * 1.5 + 0.0015;
  // Rotate the disk per pixel so the filter shows fine grain instead of banding.
  const turn = TAP_TURNS[Math.floor(filmNoise(px * 1.7, py * 1.3) * TAP_TURNS.length) % TAP_TURNS.length];
  const ca = turn[0];
  const sa = turn[1];

  const searchRadius = Math.max(texel * 1.5, map.lampSize * SHADOW_SEARCH_DISTANCE);
  let blockers = 0;
  let blockerSum = 0;
  for (let k = 0; k < BLOCKER_TAPS; k++) {
    const [dx, dy] = POISSON_TAPS[k * 2];
    const top = shadowTop(map, s + (dx * ca - dy * sa) * searchRadius, t + (dx * sa + dy * ca) * searchRadius);
    if (top > h + bias) {
      blockers++;
      blockerSum += top;
    }
  }
  if (blockers === 0) return 1;

  const penumbra = Math.min(searchRadius, Math.max(texel, map.lampSize * (blockerSum / blockers - h)));
  let lit = 0;
  for (const [dx, dy] of POISSON_TAPS) {
    const top = shadowTop(map, s + (dx * ca - dy * sa) * penumbra, t + (dx * sa + dy * ca) * penumbra);
    if (!(top > h + bias)) lit++;
  }
  return lit / POISSON_TAPS.length;
}

// Rasterizes one light-space triangle into the depth map, keeping the point nearest the lamp per texel.
function rasterShadowTriangle(map: ShadowMap, a: Float64Array, ia: number, ib: number, ic: number): void {
  const ax = (a[ia] - map.minS) * map.scale;
  const ay = (a[ia + 1] - map.minT) * map.scale;
  const bx = (a[ib] - map.minS) * map.scale;
  const by = (a[ib + 1] - map.minT) * map.scale;
  const cx = (a[ic] - map.minS) * map.scale;
  const cy = (a[ic + 1] - map.minT) * map.scale;
  const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (Math.abs(area) < 1e-9) return;
  const invArea = 1 / area;
  const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const maxX = Math.min(map.width - 1, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const maxY = Math.min(map.height - 1, Math.ceil(Math.max(ay, by, cy)));
  for (let y = minY; y <= maxY; y++) {
    const sy = y + 0.5;
    if (!rowSpan(ax, ay, bx, by, cx, cy, sy, minX, maxX)) continue;
    const last = SPAN.hi;
    for (let x = SPAN.lo; x <= last; x++) {
      const sx = x + 0.5;
      const w0 = ((bx - sx) * (cy - sy) - (cx - sx) * (by - sy)) * invArea;
      const w1 = ((cx - sx) * (ay - sy) - (ax - sx) * (cy - sy)) * invArea;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const h = w0 * a[ia + 2] + w1 * a[ib + 2] + w2 * a[ic + 2];
      const idx = y * map.width + x;
      if (h > map.top[idx]) map.top[idx] = h;
    }
  }
}

/** Corner signs of a unit box, in the order the face table below indexes them. */
const BOX_CORNERS: ReadonlyArray<readonly [number, number, number]> = [
  [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
  [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
];

/** The six quads of a box as corner indices. */
const BOX_QUADS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [3, 2, 6, 7], [0, 3, 7, 4], [1, 2, 6, 5],
];

// Builds the key lamp's depth map over every box in the frame, or returns null when shadows are off.
function buildShadowMap(floats: Float32Array, boxCount: number, strength: number, lampSize: number): ShadowMap | null {
  if (!(strength > 0) || boxCount === 0) return null;
  const f = KEY_LIGHT;
  // Any axis not parallel to the lamp gives an orthonormal map basis.
  const ref: readonly [number, number, number] = Math.abs(f[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const ux = ref[1] * f[2] - ref[2] * f[1];
  const uy = ref[2] * f[0] - ref[0] * f[2];
  const uz = ref[0] * f[1] - ref[1] * f[0];
  const ul = Math.hypot(ux, uy, uz);
  const u: readonly [number, number, number] = [ux / ul, uy / ul, uz / ul];
  const v: readonly [number, number, number] = [f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]];

  const corners = new Float64Array(boxCount * 24);
  let minS = Infinity;
  let maxS = -Infinity;
  let minT = Infinity;
  let maxT = -Infinity;
  for (let i = 0; i < boxCount; i++) {
    const base = 24 + i * 24;
    for (let c = 0; c < 8; c++) {
      const [a, b, d] = BOX_CORNERS[c];
      const wx = floats[base] + a * floats[base + 4] + b * floats[base + 8] + d * floats[base + 12];
      const wy = floats[base + 1] + a * floats[base + 5] + b * floats[base + 9] + d * floats[base + 13];
      const wz = floats[base + 2] + a * floats[base + 6] + b * floats[base + 10] + d * floats[base + 14];
      const s = wx * u[0] + wy * u[1] + wz * u[2];
      const t = wx * v[0] + wy * v[1] + wz * v[2];
      const o = i * 24 + c * 3;
      corners[o] = s;
      corners[o + 1] = t;
      corners[o + 2] = wx * f[0] + wy * f[1] + wz * f[2];
      if (s < minS) minS = s;
      if (s > maxS) maxS = s;
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
    }
  }
  const span = Math.max(maxS - minS, maxT - minT, 1e-6);
  const scale = (SHADOW_MAP_TEXELS - 2) / span;
  const width = Math.max(1, Math.ceil((maxS - minS) * scale) + 2);
  const height = Math.max(1, Math.ceil((maxT - minT) * scale) + 2);
  const map: ShadowMap = {
    u, v, f, minS, minT, scale, width, height,
    top: new Float32Array(width * height).fill(-Infinity),
    strength: Math.min(1, strength),
    lampSize: Math.max(0, lampSize),
  };
  for (let i = 0; i < boxCount; i++) {
    for (const [a, b, c, d] of BOX_QUADS) {
      const o = i * 24;
      rasterShadowTriangle(map, corners, o + a * 3, o + b * 3, o + c * 3);
      rasterShadowTriangle(map, corners, o + a * 3, o + c * 3, o + d * 3);
    }
  }
  return map;
}

// Averages each ss x ss block of a supersampled RGBA frame into one output pixel.
export function downsampleRgba(src: Buffer, srcW: number, srcH: number, ss: number): Buffer {
  if (!Number.isInteger(ss) || ss < 1) throw new Error(`Supersample factor must be a positive integer, got ${ss}.`);
  if (ss === 1) return src;
  const outW = Math.floor(srcW / ss);
  const outH = Math.floor(srcH / ss);
  if (src.length < srcW * srcH * 4 || outW < 1 || outH < 1) {
    throw new Error(`Cannot downsample a ${srcW}x${srcH} frame by ${ss}.`);
  }
  const out = Buffer.allocUnsafe(outW * outH * 4);
  const inv = 1 / (ss * ss);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < ss; dy++) {
        let i = ((y * ss + dy) * srcW + x * ss) * 4;
        for (let dx = 0; dx < ss; dx++, i += 4) {
          r += src[i];
          g += src[i + 1];
          b += src[i + 2];
          a += src[i + 3];
        }
      }
      const o = (y * outW + x) * 4;
      out[o] = Math.round(r * inv);
      out[o + 1] = Math.round(g * inv);
      out[o + 2] = Math.round(b * inv);
      out[o + 3] = Math.round(a * inv);
    }
  }
  return out;
}

/**
 * The key-lamp depth map of the most recently rendered frame, so the strips of one frame (rendered back to back) share it.
 * Only one map is kept: callers hold every packed frame for a whole film, so a per-frame cache would keep a 16 MB map alive for each frame.
 */
let shadowMapFrame: Buffer | null = null;
let shadowMapLast: ShadowMap | null = null;

// Renders one packed Cinema frame deterministically in pure TypeScript; with a row range it renders only rows [rowStart, rowEnd) of the full frame, byte for byte.
export function renderFrameSoftware(
  frame: PackedFrame,
  atlas: SoftwareAtlas,
  outW: number,
  outH: number,
  rowStart = 0,
  rowEnd = outH,
): Buffer {
  if (!Number.isInteger(rowStart) || !Number.isInteger(rowEnd) || rowStart < 0 || rowEnd > outH || rowStart >= rowEnd) {
    throw new Error(`Invalid row range ${rowStart}..${rowEnd} for a ${outH}-row frame.`);
  }
  const buf = frame.buffer;
  const boxCount = buf.readInt32LE(0);
  const overlayCount = buf.readInt32LE(4);
  const floats = new Float32Array(
    buf.buffer,
    buf.byteOffset + 8,
    24 + (boxCount + overlayCount) * 24,
  );
  const params = floats.subarray(0, 24);
  const refW = Math.max(1, params[18]);
  const refH = Math.max(1, params[19]);
  const invAspect = refH / refW;

  const stripH = rowEnd - rowStart;
  const pixelCount = outW * stripH;
  const rgb = new Float32Array(pixelCount * 3);
  const zBuf = new Float32Array(pixelCount);
  zBuf.fill(1e9);

  // 1. Studio gradient backdrop with soft top-left glow and subtle vignette.
  const bgTopR = params[4];
  const bgTopG = params[5];
  const bgTopB = params[6];
  const glow = params[7];
  const bgBotR = params[8];
  const bgBotG = params[9];
  const bgBotB = params[10];

  for (let y = rowStart; y < rowEnd; y++) {
    const vNorm = (y + 0.5) / outH;
    const vy = (vNorm - 0.5) * invAspect;
    for (let x = 0; x < outW; x++) {
      const uNorm = (x + 0.5) / outW;
      const vx = uNorm - 0.5;
      const grad = clamp01(0.49 + vy * 0.62 + vx * 0.34);
      const gx = vx + 0.26;
      const gy = vy + 0.24;
      const gAdd = glow * Math.exp(-3 * (gx * gx + gy * gy));
      const vig = 1 - 0.19 * (vx * vx + vy * vy);
      const o = ((y - rowStart) * outW + x) * 3;
      rgb[o] = clamp01((bgTopR + (bgBotR - bgTopR) * grad + gAdd) * vig);
      rgb[o + 1] = clamp01((bgTopG + (bgBotG - bgTopG) * grad + gAdd) * vig);
      rgb[o + 2] = clamp01((bgTopB + (bgBotB - bgTopB) * grad + gAdd) * vig);
    }
  }

  // 2. Rasterize all 6 faces of each 3D box instance with Z-buffering, directional softbox shading and optional key-lamp shadows.
  const [lx, ly, lz] = KEY_LIGHT;
  if (shadowMapFrame !== buf) {
    shadowMapLast = buildShadowMap(floats, boxCount, params[20], params[21]);
    shadowMapFrame = buf;
  }
  const shadowMap = shadowMapLast;
  const gbuf: ShadowGBuffer | null = shadowMap
    ? { depth: new Float32Array(pixelCount), face: new Int32Array(pixelCount).fill(-1), lamp: new Float32Array(pixelCount * 3), normals: [] }
    : null;

  const faceNormals: ReadonlyArray<readonly [number, number, number]> = [
    [1, 0, 0], [-1, 0, 0],
    [0, 1, 0], [0, -1, 0],
    [0, 0, 1], [0, 0, -1],
  ];

  for (let i = 0; i < boxCount; i++) {
    const base = 24 + i * 24;
    const px = floats[base];
    const py = floats[base + 1];
    const pz = floats[base + 2];
    const edgeLift = clamp01(floats[base + 3]);
    const ax0 = floats[base + 4];
    const ax1 = floats[base + 5];
    const ax2 = floats[base + 6];
    const ay0 = floats[base + 8];
    const ay1 = floats[base + 9];
    const ay2 = floats[base + 10];
    const az0 = floats[base + 12];
    const az1 = floats[base + 13];
    const az2 = floats[base + 14];
    const colR = floats[base + 16];
    const colG = floats[base + 17];
    const colB = floats[base + 18];
    const shine = floats[base + 19];
    const uvx = floats[base + 20];
    const uvy = floats[base + 21];
    const uvw = floats[base + 22];
    const uvh = floats[base + 23];

    for (let side = 0; side < 6; side++) {
      const fn = faceNormals[side];
      // The face normal is perpendicular to the face's two edge axes, so a sheared box shades by its real walls.
      const axes = [[ax0, ax1, ax2], [ay0, ay1, ay2], [az0, az1, az2]];
      const own = axes[Math.floor(side / 2)];
      const ea = axes[(Math.floor(side / 2) + 1) % 3];
      const eb = axes[(Math.floor(side / 2) + 2) % 3];
      let nxRaw = ea[1] * eb[2] - ea[2] * eb[1];
      let nyRaw = ea[2] * eb[0] - ea[0] * eb[2];
      let nzRaw = ea[0] * eb[1] - ea[1] * eb[0];
      const outward = fn[0] + fn[1] + fn[2];
      // A box flattened to zero size along an edge axis has no cross product; fall back to its own axis.
      if (Math.hypot(nxRaw, nyRaw, nzRaw) < 1e-12) {
        nxRaw = own[0] * outward;
        nyRaw = own[1] * outward;
        nzRaw = own[2] * outward;
      }
      if ((nxRaw * own[0] + nyRaw * own[1] + nzRaw * own[2]) * outward < 0) {
        nxRaw = -nxRaw;
        nyRaw = -nyRaw;
        nzRaw = -nzRaw;
      }
      const nLen = Math.hypot(nxRaw, nyRaw, nzRaw) || 1;
      const nx = nxRaw / nLen;
      const ny = nyRaw / nLen;
      const nz = nzRaw / nLen;

      const lit = Math.max(0, nx * lx + ny * ly + nz * lz);
      const direct = 0.72 * lit;
      const shadeFactor = 0.36 + direct + 0.16 * Math.max(0, nz) + Math.max(0, shine - 1);
      const specAdd = Math.pow(Math.max(0, lit), 12) * 0.14 * shine;
      const isFront = side === 4;
      const hasTex = isFront && uvw > 0;
      // Cut edges (the four side walls) show the lighter paper core when the box asks for it.
      const isWall = side < 4;
      const faceR = isWall && edgeLift > 0 ? colR + (1 - colR) * edgeLift : colR;
      const faceG = isWall && edgeLift > 0 ? colG + (1 - colG) * edgeLift : colG;
      const faceB = isWall && edgeLift > 0 ? colB + (1 - colB) * edgeLift : colB;

      // Build 4 corners of this face.
      const k = Math.floor(side / 2);
      const sign = side % 2 === 0 ? 1 : -1;
      const corners: Array<[number, number, number, number, number]> = [];
      const uvCorners: ReadonlyArray<readonly [number, number]> = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ];
      for (const [c1, c2] of uvCorners) {
        const loc: [number, number, number] = [0, 0, 0];
        loc[k] = sign;
        loc[(k + 1) % 3] = c1;
        loc[(k + 2) % 3] = c2;
        const wx = px + loc[0] * ax0 + loc[1] * ay0 + loc[2] * az0;
        const wy = py + loc[0] * ax1 + loc[1] * ay1 + loc[2] * az1;
        const wz = pz + loc[0] * ax2 + loc[1] * ay2 + loc[2] * az2;
        const [sx, sy, sd] = projectPoint(wx, wy, wz, params, outW, outH);
        corners.push([sx, sy, sd, 0.5 + 0.5 * loc[0], 0.5 + 0.5 * loc[1]]);
      }

      // A face turned away from the lamp has no direct light to lose, so it skips the shadow lookups.
      let lighting: FaceLighting | null = null;
      if (gbuf && direct > 0) {
        lighting = { gbuf, faceId: gbuf.normals.length / 3, direct };
        gbuf.normals.push(nx, ny, nz);
      }
      const deferredFace = gbuf ? gbuf.face : null;
      rasterTriangle(rgb, zBuf, outW, rowStart, rowEnd, corners[0], corners[1], corners[2], faceR, faceG, faceB, shadeFactor, specAdd, atlas, uvx, uvy, uvw, uvh, hasTex, lighting, deferredFace);
      rasterTriangle(rgb, zBuf, outW, rowStart, rowEnd, corners[0], corners[2], corners[3], faceR, faceG, faceB, shadeFactor, specAdd, atlas, uvx, uvy, uvw, uvh, hasTex, lighting, deferredFace);
    }
  }

  // 2b. Resolve each visible lit pixel's shadow once, then clamp.
  if (shadowMap && gbuf) {
    const dist = params[0];
    const focal = params[1];
    const offX = params[2];
    const offY = params[3];
    const aspect = refW / refH;
    for (let py = rowStart; py < rowEnd; py++) {
      const ndcY = 1 - ((py + 0.5) / outH) * 2;
      for (let px = 0; px < outW; px++) {
        const idx = (py - rowStart) * outW + px;
        const face = gbuf.face[idx];
        if (face < 0) continue;
        // Invert the projection: screen position plus true camera depth gives the world point.
        const d = gbuf.depth[idx];
        const ndcX = ((px + 0.5) / outW) * 2 - 1;
        const wx = ((ndcX - offX) * d) / focal;
        const wy = ((-ndcY / aspect - offY) * d) / focal;
        const wz = dist - d;
        const n = gbuf.normals;
        const loss = shadowMap.strength * (1 - shadowVisibility(shadowMap, wx, wy, wz, n[face * 3], n[face * 3 + 1], n[face * 3 + 2], px, py));
        const o = idx * 3;
        rgb[o] = clamp01(rgb[o] - gbuf.lamp[o] * loss);
        rgb[o + 1] = clamp01(rgb[o + 1] - gbuf.lamp[o + 1] * loss);
        rgb[o + 2] = clamp01(rgb[o + 2] - gbuf.lamp[o + 2] * loss);
      }
    }
  }

  // 3. Composite crisp 2D screen-space overlays in virtual reference space.
  for (let j = 0; j < overlayCount; j++) {
    const base = 24 + (boxCount + j) * 24;
    const ox = floats[base];
    const oy = floats[base + 1];
    const ow = floats[base + 2];
    const oh = floats[base + 3];
    const r00 = floats[base + 4];
    const r01 = floats[base + 5];
    const r10 = floats[base + 8];
    const r11 = floats[base + 9];
    const colR = floats[base + 16];
    const colG = floats[base + 17];
    const colB = floats[base + 18];
    const alpha = floats[base + 19];
    const uvx = floats[base + 20];
    const uvy = floats[base + 21];
    const uvw = floats[base + 22];
    const uvh = floats[base + 23];

    const halfDiag = Math.hypot(ow, oh) * 0.52;
    const minPx = Math.max(0, Math.floor(((ox - halfDiag) / refW) * outW));
    const maxPx = Math.min(outW - 1, Math.ceil(((ox + halfDiag) / refW) * outW));
    const minPy = Math.max(rowStart, Math.floor(((oy - halfDiag) / refH) * outH));
    const maxPy = Math.min(rowEnd - 1, Math.ceil(((oy + halfDiag) / refH) * outH));

    for (let py = minPy; py <= maxPy; py++) {
      const refY = ((py + 0.5) / outH) * refH;
      const hy = refY - oy;
      for (let px = minPx; px <= maxPx; px++) {
        const refX = ((px + 0.5) / outW) * refW;
        const hx = refX - ox;
        const s = (hx * r00 + hy * r01) / ow + 0.5;
        const t = (hx * r10 + hy * r11) / oh + 0.5;
        if (s < 0 || s >= 1 || t < 0 || t >= 1) continue;

        let sr = 1;
        let sg = 1;
        let sb = 1;
        let sa = 1;
        if (uvw > 0) {
          [sr, sg, sb, sa] = sampleAtlas(atlas, uvx + s * uvw, uvy + t * uvh);
        }
        const mixA = sa * alpha;
        if (mixA <= 0) continue;
        const o = ((py - rowStart) * outW + px) * 3;
        rgb[o] = rgb[o] + (sr * colR - rgb[o]) * mixA;
        rgb[o + 1] = rgb[o + 1] + (sg * colG - rgb[o + 1]) * mixA;
        rgb[o + 2] = rgb[o + 2] + (sb * colB - rgb[o + 2]) * mixA;
      }
    }
  }

  // 4. Cut flash, deterministic subtle grain, and RGBA8 output conversion.
  const cutFlash = params[15];
  const timeSec = params[12];
  const out = Buffer.allocUnsafe(pixelCount * 4);
  for (let y = rowStart; y < rowEnd; y++) {
    for (let x = 0; x < outW; x++) {
      const idx = (y - rowStart) * outW + x;
      const o3 = idx * 3;
      const o4 = idx * 4;
      let r = rgb[o3];
      let g = rgb[o3 + 1];
      let b = rgb[o3 + 2];
      if (cutFlash > 0) {
        r = r + (1.0 - r) * cutFlash;
        g = g + (0.88 - g) * cutFlash;
        b = b + (0.68 - b) * cutFlash;
      }
      const n = (filmNoise(x + timeSec * 253, y + timeSec * 253) - 0.5) * 0.025;
      out[o4] = Math.round(clamp01(r + n) * 255);
      out[o4 + 1] = Math.round(clamp01(g + n) * 255);
      out[o4 + 2] = Math.round(clamp01(b + n) * 255);
      out[o4 + 3] = 255;
    }
  }

  return out;
}
