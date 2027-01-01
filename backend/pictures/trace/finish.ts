/**
 * File Description: Linear light bloom, filmic highlight rolloff, vignette and repeatable grain.
 * Inputs and outputs: Denoised float RGBA to an sRGB PNG with straight alpha.
 * Used by: render.ts.
 */
import sharp from "sharp";
import type { Camera } from "./scene";

// Blur at quarter resolution. Keep highlights up to 14 times diffuse white before the tone curve.
async function bloom(pixels: Float32Array, width: number, height: number, exposure: number) {
  const w = Math.ceil(width / 4), h = Math.ceil(height / 4);
  const small = new Float32Array(w * h * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const to = ((y >> 2) * w + (x >> 2)) * 3;
    for (let c = 0; c < 3; c++) small[to + c] += Math.min(14, pixels[(y * width + x) * 4 + c] * exposure) / 16;
  }
  const light = Buffer.from(small.map(x => Math.round(x * 255 / 14)));
  const result = new Float32Array(width * height * 3);
  for (const [radius, weight] of [[2, 0.5], [7, 0.3], [22, 0.2]]) {
    const low = await sharp(light, { raw: { width: w, height: h, channels: 3 } })
      .blur(radius * width / 1080 + 0.3).raw().toBuffer();
    const spread = await sharp(low, { raw: { width: w, height: h, channels: 3 } })
      .resize(width, height, { fit: "fill" }).raw().toBuffer();
    for (let i = 0; i < result.length; i++) result[i] += spread[i] * weight * 14 / 255;
  }
  return result;
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const luminance = (rgb: number[]) => 0.3 * rgb[0] + 0.6 * rgb[1] + 0.1 * rgb[2];

export async function finish(raw: Buffer, camera: Camera) {
  const { width, height, alpha, exposure, grain, glow } = camera;
  if (raw.length !== width * height * 16) throw new Error("Metal returned an incomplete picture.");
  const pixels = new Float32Array(raw.buffer, raw.byteOffset, width * height * 4);
  const haze = glow && !alpha ? await bloom(pixels, width, height, exposure) : null;
  const rgba = Buffer.alloc(width * height * 4);
  let seed = 3;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const color = [0, 0, 0];
  let visible = false;
  for (let i = 0; i < width * height; i++) {
    const a = clamp(pixels[i * 4 + 3]);
    const radius = ((i % width) / width - 0.5) ** 2 + (Math.floor(i / width) / height - 0.5) ** 2;
    for (let c = 0; c < 3; c++) {
      const direct = pixels[i * 4 + c] * exposure;
      const light = haze ? direct * (1 - glow) + haze[i * 3 + c] * glow : direct / Math.max(a, 0.001);
      color[c] = Math.max(0, light * (1 - 0.44 * radius) * 0.72);
    }
    const y = luminance(color), blend = 0.5 * clamp((y - 1.2) * 0.24);
    for (let c = 0; c < 3; c++) {
      const x = color[c] + (y - color[c]) * blend;
      color[c] = clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14));
    }
    const grey = luminance(color), noise = (random() + random() + random() - 1.5) * 2 * grain;
    for (let c = 0; c < 3; c++) {
      const value = clamp(grey + (color[c] - grey) * 1.06) ** (1 / 2.2);
      rgba[i * 4 + c] = Math.round(255 * clamp(value + noise * (1 - 0.5 * value)));
    }
    rgba[i * 4 + 3] = Math.round(a * 255);
    if (a > 0.02) visible = true;
  }
  if (!visible) throw new Error("This layer is empty. Check the camera and material range.");
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}
