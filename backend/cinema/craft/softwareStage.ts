/**
 * File Description: Deterministic pure TypeScript software fallback renderer implementing the same packed Cinema frame format and texture atlas as the macOS Metal stage.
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

/** The last atlas sample (r, g, b, a): one reused buffer, because this runs once per textured pixel. */
const sampled = new Float64Array(4);

// Samples the RGBA atlas into `sampled` with clamped bilinear filtering at pixel coordinates (u, v).
function sampleAtlas(atlas: SoftwareAtlas, uPx: number, vPx: number): void {
  const rgba = atlas.rgba;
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

  for (let c = 0; c < 4; c++) {
    sampled[c] = (rgba[i00 + c] * w00 + rgba[i10 + c] * w10 + rgba[i01 + c] * w01 + rgba[i11 + c] * w11) / 255;
  }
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

// Rasterizes a single triangle with perspective depth buffering and optional front-face atlas sampling.
function rasterTriangle(
  outRgb: Float32Array,
  zBuf: Float32Array,
  outW: number,
  outH: number,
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
): void {
  const minX = Math.max(0, Math.floor(Math.min(v0[0], v1[0], v2[0])));
  const maxX = Math.min(outW - 1, Math.ceil(Math.max(v0[0], v1[0], v2[0])));
  const minY = Math.max(0, Math.floor(Math.min(v0[1], v1[1], v2[1])));
  const maxY = Math.min(outH - 1, Math.ceil(Math.max(v0[1], v1[1], v2[1])));
  if (maxX < minX || maxY < minY) return;

  const area = (v1[0] - v0[0]) * (v2[1] - v0[1]) - (v2[0] - v0[0]) * (v1[1] - v0[1]);
  if (Math.abs(area) < 1e-4) return;
  const invArea = 1 / area;

  const [x0, y0, d0, s0, t0] = v0;
  const [x1, y1, d1, s1, t1] = v1;
  const [x2, y2, d2, s2, t2] = v2;

  for (let py = minY; py <= maxY; py++) {
    const cy = py + 0.5;
    const h0 = y0 - cy;
    const h1 = y1 - cy;
    const h2 = y2 - cy;
    // The triangle's own span on this row, one pixel wider on each side; the exact test below still decides every pixel.
    let left = Infinity;
    let right = -Infinity;
    if (h0 * h1 <= 0 && y0 !== y1) {
      const x = x0 + ((x1 - x0) * h0) / (y0 - y1);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    if (h1 * h2 <= 0 && y1 !== y2) {
      const x = x1 + ((x2 - x1) * h1) / (y1 - y2);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    if (h2 * h0 <= 0 && y2 !== y0) {
      const x = x2 + ((x0 - x2) * h2) / (y2 - y0);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    const from = Math.max(minX, Math.floor(left) - 1);
    const to = Math.min(maxX, Math.ceil(right) + 1);
    for (let px = from; px <= to; px++) {
      const cx = px + 0.5;
      const w0 = ((x1 - cx) * h2 - (x2 - cx) * h1) * invArea;
      const w1 = ((x2 - cx) * h0 - (x0 - cx) * h2) * invArea;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;

      const depth = w0 * d0 + w1 * d1 + w2 * d2;
      const idx = py * outW + px;
      if (depth >= zBuf[idx]) continue;
      zBuf[idx] = depth;

      let r = baseR;
      let g = baseG;
      let b = baseB;
      if (hasTex) {
        const lu = w0 * s0 + w1 * s1 + w2 * s2;
        const lv = w0 * t0 + w1 * t1 + w2 * t2;
        sampleAtlas(atlas, uvx + lu * uvw, uvy + lv * uvh);
        const ta = sampled[3];
        r = r + (sampled[0] - r) * ta;
        g = g + (sampled[1] - g) * ta;
        b = b + (sampled[2] - b) * ta;
      }

      const o = idx * 3;
      outRgb[o] = clamp01(r * shadeFactor + specAdd);
      outRgb[o + 1] = clamp01(g * shadeFactor + specAdd);
      outRgb[o + 2] = clamp01(b * shadeFactor + specAdd);
    }
  }
}

/** The last backdrop drawn: most frames of a shot share one, and its two million exponentials cost more than a copy. */
let lastBackdrop: { key: string; rgb: Float32Array } | null = null;

// Draws the studio backdrop, or returns the last one when its size and colours are the same. Callers must not write to it.
function backdrop(params: Float32Array, outW: number, outH: number, invAspect: number): Float32Array {
  const key = [outW, outH, invAspect, ...params.subarray(4, 11)].join(" ");
  if (lastBackdrop?.key === key) return lastBackdrop.rgb;
  const rgb = new Float32Array(outW * outH * 3);
  const bgTopR = params[4];
  const bgTopG = params[5];
  const bgTopB = params[6];
  const glow = params[7];
  const bgBotR = params[8];
  const bgBotG = params[9];
  const bgBotB = params[10];

  for (let y = 0; y < outH; y++) {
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
      const o = (y * outW + x) * 3;
      rgb[o] = clamp01((bgTopR + (bgBotR - bgTopR) * grad + gAdd) * vig);
      rgb[o + 1] = clamp01((bgTopG + (bgBotG - bgTopG) * grad + gAdd) * vig);
      rgb[o + 2] = clamp01((bgTopB + (bgBotB - bgTopB) * grad + gAdd) * vig);
    }
  }
  lastBackdrop = { key, rgb };
  return rgb;
}

// Renders one packed Cinema frame deterministically in pure TypeScript (headless/Linux CI fallback).
export function renderFrameSoftware(
  frame: PackedFrame,
  atlas: SoftwareAtlas,
  outW: number,
  outH: number,
): Buffer {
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

  const pixelCount = outW * outH;
  const rgb = new Float32Array(pixelCount * 3);
  const zBuf = new Float32Array(pixelCount);
  zBuf.fill(1e9);

  // 1. Studio gradient backdrop with soft top-left glow and subtle vignette.
  rgb.set(backdrop(params, outW, outH, invAspect));

  // 2. Rasterize all 6 faces of each 3D box instance with Z-buffering and directional softbox shading.
  const lightX = -0.55;
  const lightY = -0.84;
  const lightZ = 0.83;
  const lightLen = Math.hypot(lightX, lightY, lightZ);
  const lx = lightX / lightLen;
  const ly = lightY / lightLen;
  const lz = lightZ / lightLen;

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
      // Approximate world normal from basis axis direction.
      const nxRaw = fn[0] * ax0 + fn[1] * ay0 + fn[2] * az0;
      const nyRaw = fn[0] * ax1 + fn[1] * ay1 + fn[2] * az1;
      const nzRaw = fn[0] * ax2 + fn[1] * ay2 + fn[2] * az2;
      const nLen = Math.hypot(nxRaw, nyRaw, nzRaw) || 1;
      const nx = nxRaw / nLen;
      const ny = nyRaw / nLen;
      const nz = nzRaw / nLen;

      const lit = Math.max(0, nx * lx + ny * ly + nz * lz);
      const shadeFactor = 0.36 + 0.72 * lit + 0.16 * Math.max(0, nz) + Math.max(0, shine - 1);
      const specAdd = Math.pow(Math.max(0, lit), 12) * 0.14 * shine;
      const isFront = side === 4;
      const hasTex = isFront && uvw > 0;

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

      rasterTriangle(rgb, zBuf, outW, outH, corners[0], corners[1], corners[2], colR, colG, colB, shadeFactor, specAdd, atlas, uvx, uvy, uvw, uvh, hasTex);
      rasterTriangle(rgb, zBuf, outW, outH, corners[0], corners[2], corners[3], colR, colG, colB, shadeFactor, specAdd, atlas, uvx, uvy, uvw, uvh, hasTex);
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
    const minPy = Math.max(0, Math.floor(((oy - halfDiag) / refH) * outH));
    const maxPy = Math.min(outH - 1, Math.ceil(((oy + halfDiag) / refH) * outH));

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
          sampleAtlas(atlas, uvx + s * uvw, uvy + t * uvh);
          sr = sampled[0];
          sg = sampled[1];
          sb = sampled[2];
          sa = sampled[3];
        }
        const mixA = sa * alpha;
        if (mixA <= 0) continue;
        const o = (py * outW + px) * 3;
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
  const grainShift = timeSec * 253;
  // The horizontal part of the grain hash (the Metal shader's noise function) is the same on every row.
  const grainX = new Float64Array(outW);
  for (let x = 0; x < outW; x++) grainX[x] = (x + grainShift) * 0.06711056;
  for (let y = 0; y < outH; y++) {
    const grainY = (y + grainShift) * 0.00583715;
    for (let x = 0; x < outW; x++) {
      const idx = y * outW + x;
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
      const dot = grainX[x] + grainY;
      const v = 52.982 * (dot - Math.floor(dot));
      const n = (v - Math.floor(v) - 0.5) * 0.025;
      out[o4] = (clamp01(r + n) * 255 + 0.5) | 0;
      out[o4 + 1] = (clamp01(g + n) * 255 + 0.5) | 0;
      out[o4 + 2] = (clamp01(b + n) * 255 + 0.5) | 0;
      out[o4 + 3] = 255;
    }
  }

  return out;
}
