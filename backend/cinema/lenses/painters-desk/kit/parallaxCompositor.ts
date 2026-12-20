/**
 * File Description: Pure-TS 2.5D multi-plane parallax compositor for Lens 04 (painters-desk) with rack focus, paper-cut shadows, brush/ink reveals, and held-frame cadence.
 * Inputs and outputs: Loaded PlateImage layers + camera & reveal tracks -> composited per-frame RGBA buffers.
 * Used by: backend/cinema/lenses/painters-desk/runner.ts.
 */

import { mix, smoothstep } from "../../../craft/math3d";
import { heldFrameIndex, parseHexRgb } from "../../ffmpegPipe";
import type { HeldFrameCadence } from "../../types";
import type { PlateImage } from "./plateLoader";

/** Blend modes supported for multi-plane illustrated compositing. */
export type PlateBlendMode = "normal" | "multiply" | "screen";

/** Painterly reveal wipe configuration for a plate. */
export interface PlateRevealConfig {
  kind: "brush-left" | "brush-right" | "ink-bloom" | "fade";
  startSec: number;
  durationSec: number;
}

/** Paper-cut drop shadow configuration projected beneath a plate. */
export interface PlateShadowConfig {
  offsetX: number;
  offsetY: number;
  alpha: number;
  color: string;
}

/** Runtime-loaded plate layer ready for per-frame 2.5D parallax compositing. */
export interface LoadedParallaxPlate {
  id: string;
  frames: PlateImage[];
  mask?: PlateImage;
  z: number;
  opacity: number;
  blendMode: PlateBlendMode;
  cadence: HeldFrameCadence;
  boilPx: number;
  shadow?: PlateShadowConfig;
  reveal?: PlateRevealConfig;
}

/** Smooth 30fps 2.5D camera trajectory across the shot duration. */
export interface ParallaxCameraTrack {
  zoomStart: number;
  zoomEnd: number;
  panXStart: number;
  panXEnd: number;
  panYStart: number;
  panYEnd: number;
  tiltDegStart: number;
  tiltDegEnd: number;
  driftAmp: number;
  parallaxStrength: number;
  focusZStart: number;
  focusZEnd: number;
  blurStrength: number;
}

// Applies a fast separable box blur to an RGBA buffer for rack-focus depth-of-field simulation.
export function boxBlurRgba(src: PlateImage, radius: number): PlateImage {
  const r = Math.min(18, Math.max(0, Math.round(radius)));
  if (r <= 0) return src;
  const { width: w, height: h, rgba } = src;
  const tmp = new Uint8Array(rgba.length);
  const out = new Uint8Array(rgba.length);
  const span = r * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let k = -r; k <= r; k++) {
        const cx = x + k < 0 ? 0 : x + k >= w ? w - 1 : x + k;
        const idx = (row + cx) * 4;
        sr += rgba[idx];
        sg += rgba[idx + 1];
        sb += rgba[idx + 2];
        sa += rgba[idx + 3];
      }
      const dst = (row + x) * 4;
      tmp[dst] = (sr / span) | 0;
      tmp[dst + 1] = (sg / span) | 0;
      tmp[dst + 2] = (sb / span) | 0;
      tmp[dst + 3] = (sa / span) | 0;
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let k = -r; k <= r; k++) {
        const cy = y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k;
        const idx = (cy * w + x) * 4;
        sr += tmp[idx];
        sg += tmp[idx + 1];
        sb += tmp[idx + 2];
        sa += tmp[idx + 3];
      }
      const dst = (y * w + x) * 4;
      out[dst] = (sr / span) | 0;
      out[dst + 1] = (sg / span) | 0;
      out[dst + 2] = (sb / span) | 0;
      out[dst + 3] = (sa / span) | 0;
    }
  }
  return { width: w, height: h, rgba: out };
}

// Computes an organic brush/ink reveal mask alpha in [0, 1] for normalized coordinates (nx, ny).
function computeRevealAlpha(reveal: PlateRevealConfig | undefined, timeSec: number, nx: number, ny: number): number {
  if (!reveal) return 1;
  const progress = smoothstep((timeSec - reveal.startSec) / Math.max(0.05, reveal.durationSec));
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  if (reveal.kind === "fade") return progress;

  // Deterministic organic brush-edge wobble.
  const wobble = 0.045 * Math.sin(ny * 23.0 + 1.3) + 0.025 * Math.cos(nx * 31.0 - ny * 17.0);
  if (reveal.kind === "brush-left") {
    const edge = progress * 1.18 - 0.09 + wobble;
    return smoothstep((edge - nx) / 0.08);
  }
  if (reveal.kind === "brush-right") {
    const edge = 1.0 - (progress * 1.18 - 0.09) + wobble;
    return smoothstep((nx - edge) / 0.08);
  }
  // ink-bloom: radial watercolor bloom from center with organic feathered rim
  const dist = Math.hypot((nx - 0.5) * 1.1, (ny - 0.5) * 1.1);
  const radius = progress * 0.92 + wobble;
  return smoothstep((radius - dist) / 0.1);
}

// Bilinearly samples RGBA from a PlateImage at fractional coordinates (fx, fy), returning null outside bounds.
function sampleBilinear(
  img: PlateImage,
  fx: number,
  fy: number,
  out: [number, number, number, number],
): boolean {
  const w = img.width;
  const h = img.height;
  if (fx < 0 || fy < 0 || fx >= w - 1 || fy >= h - 1) return false;
  const x0 = fx | 0;
  const y0 = fy | 0;
  const tx = fx - x0;
  const ty = fy - y0;
  const itx = 1 - tx;
  const ity = 1 - ty;
  const w00 = itx * ity;
  const w10 = tx * ity;
  const w01 = itx * ty;
  const w11 = tx * ty;

  const d = img.rgba;
  const i00 = (y0 * w + x0) * 4;
  const i10 = i00 + 4;
  const i01 = i00 + w * 4;
  const i11 = i01 + 4;

  out[0] = d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11;
  out[1] = d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11;
  out[2] = d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11;
  out[3] = d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11;
  return true;
}

// Composites a single frame of multi-plane 2.5D parallax plates with shadows, rack focus, and brush reveals.
export function compositeParallaxFrame(opts: {
  width: number;
  height: number;
  frameIndex: number;
  frameCount: number;
  fps: number;
  backgroundHex: string;
  camera: ParallaxCameraTrack;
  plates: readonly LoadedParallaxPlate[];
  blurCache: Map<string, PlateImage>;
  outRgba: Uint8Array;
}): void {
  const { width, height, frameIndex, frameCount, fps, camera, plates, blurCache, outRgba } = opts;
  const timeSec = frameIndex / fps;
  const progress = frameCount > 1 ? frameIndex / (frameCount - 1) : 0;
  const ease = smoothstep(progress);

  // Fill backdrop with paper/ground base color.
  const [bgR, bgG, bgB] = parseHexRgb(opts.backgroundHex, [245, 239, 226]);
  for (let i = 0; i < outRgba.length; i += 4) {
    outRgba[i] = bgR;
    outRgba[i + 1] = bgG;
    outRgba[i + 2] = bgB;
    outRgba[i + 3] = 255;
  }

  // Smooth 30fps camera parameters (never quantized by held-frame cadence).
  const camZoom = mix(camera.zoomStart, camera.zoomEnd, ease);
  const driftX = camera.driftAmp * Math.sin(timeSec * 1.4);
  const driftY = camera.driftAmp * 0.65 * Math.cos(timeSec * 1.1);
  const camPanX = mix(camera.panXStart, camera.panXEnd, ease) + driftX;
  const camPanY = mix(camera.panYStart, camera.panYEnd, ease) + driftY;
  const tiltRad = (mix(camera.tiltDegStart, camera.tiltDegEnd, ease) * Math.PI) / 180;
  const cosT = Math.cos(tiltRad);
  const sinT = Math.sin(tiltRad);
  const focusZ = mix(camera.focusZStart, camera.focusZEnd, ease);

  // Sort back-to-front by z depth.
  const ordered = [...plates].sort((a, b) => a.z - b.z);
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const sample: [number, number, number, number] = [0, 0, 0, 0];
  const maskSample: [number, number, number, number] = [0, 0, 0, 0];

  for (const plate of ordered) {
    if (plate.opacity <= 0.002 || plate.frames.length === 0) continue;

    // Held-frame cadence applies only to animated artwork frames & subtle boil jitter.
    const heldStep = heldFrameIndex(frameIndex, plate.cadence);
    const frameSlot = heldStep % plate.frames.length;
    const rawPlate = plate.frames[frameSlot];

    // Quantized rack-focus depth blur cached by (plateId, frameSlot, blurRadius).
    const blurRadius = Math.round(Math.abs(plate.z - focusZ) * camera.blurStrength);
    let img = rawPlate;
    if (blurRadius > 0) {
      const cacheKey = `${plate.id}:${frameSlot}:b${blurRadius}`;
      const cached = blurCache.get(cacheKey);
      if (cached) {
        img = cached;
      } else {
        img = boxBlurRgba(rawPlate, blurRadius);
        blurCache.set(cacheKey, img);
      }
    }

    // Parallax factor scales pan and zoom by plate depth.
    const depthFactor = 1 / Math.max(0.25, 1 - plate.z * camera.parallaxStrength);
    const layerZoom = Math.max(0.2, 1 + (camZoom - 1) * depthFactor);
    const invZoom = 1 / layerZoom;
    const boilX = plate.boilPx > 0 ? Math.sin(heldStep * 12.9898 + plate.z * 7.1) * plate.boilPx : 0;
    const boilY = plate.boilPx > 0 ? Math.cos(heldStep * 78.233 + plate.z * 3.7) * plate.boilPx : 0;
    const shiftX = camPanX * depthFactor + boilX;
    const shiftY = camPanY * depthFactor + boilY;

    const shadowRgb = plate.shadow ? parseHexRgb(plate.shadow.color, [24, 18, 16]) : null;
    const shadowAlpha = plate.shadow ? Math.max(0, Math.min(1, plate.shadow.alpha)) : 0;
    const shadowOx = plate.shadow ? plate.shadow.offsetX : 0;
    const shadowOy = plate.shadow ? plate.shadow.offsetY : 0;

    const scaleX = img.width / width;
    const scaleY = img.height / height;

    for (let y = 0; y < height; y++) {
      const ny = y / height;
      const dy = y - halfH;
      for (let x = 0; x < width; x++) {
        const nx = x / width;
        const revA = computeRevealAlpha(plate.reveal, timeSec, nx, ny);
        if (revA <= 0.002) continue;

        const dx = x - halfW;
        const rx = (dx * cosT + dy * sinT) * invZoom + halfW - shiftX;
        const ry = (-dx * sinT + dy * cosT) * invZoom + halfH - shiftY;

        const dstIdx = (y * width + x) * 4;

        // Optional paper-cut drop shadow sampled at offset position before the plate itself.
        if (shadowRgb && shadowAlpha > 0.002) {
          const sx = (rx - shadowOx) * scaleX;
          const sy = (ry - shadowOy) * scaleY;
          if (sampleBilinear(img, sx, sy, sample) && sample[3] > 2) {
            const sa = (sample[3] / 255) * shadowAlpha * plate.opacity * revA;
            const inv = 1 - sa;
            outRgba[dstIdx] = (shadowRgb[0] * sa + outRgba[dstIdx] * inv) | 0;
            outRgba[dstIdx + 1] = (shadowRgb[1] * sa + outRgba[dstIdx + 1] * inv) | 0;
            outRgba[dstIdx + 2] = (shadowRgb[2] * sa + outRgba[dstIdx + 2] * inv) | 0;
          }
        }

        const px = rx * scaleX;
        const py = ry * scaleY;
        if (!sampleBilinear(img, px, py, sample)) continue;

        let alpha = (sample[3] / 255) * plate.opacity * revA;
        if (plate.mask && sampleBilinear(plate.mask, px, py, maskSample)) {
          alpha *= maskSample[3] / 255;
        }
        if (alpha <= 0.002) continue;

        const dr = outRgba[dstIdx];
        const dg = outRgba[dstIdx + 1];
        const db = outRgba[dstIdx + 2];
        let sr = sample[0];
        let sg = sample[1];
        let sb = sample[2];

        if (plate.blendMode === "multiply") {
          sr = (sr * dr) / 255;
          sg = (sg * dg) / 255;
          sb = (sb * db) / 255;
        } else if (plate.blendMode === "screen") {
          sr = 255 - ((255 - sr) * (255 - dr)) / 255;
          sg = 255 - ((255 - sg) * (255 - dg)) / 255;
          sb = 255 - ((255 - sb) * (255 - db)) / 255;
        }

        const inv = 1 - alpha;
        outRgba[dstIdx] = Math.min(255, Math.max(0, (sr * alpha + dr * inv) | 0));
        outRgba[dstIdx + 1] = Math.min(255, Math.max(0, (sg * alpha + dg * inv) | 0));
        outRgba[dstIdx + 2] = Math.min(255, Math.max(0, (sb * alpha + db * inv) | 0));
      }
    }
  }
}
