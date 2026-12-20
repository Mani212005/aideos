/**
 * File Description: Plate loader for Lens 04 (painters-desk) supporting PNG/WebP/SVG files, optional masks, and opt-in LensPlateProvider hooks.
 * Inputs and outputs: Plate file paths or provider prompts -> decoded RGBA pixel buffers (PlateImage) ready for 2.5D compositing.
 * Used by: backend/cinema/lenses/painters-desk/runner.ts and backend/cinema/lenses/lenses.test.ts.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { callerWorkingDirectory } from "../../../../paths";
import { spawnSyncBounded } from "../../../../proc";
import { parseHexRgb } from "../../ffmpegPipe";
import type { LensPlateProvider } from "../../types";

/** Decoded RGBA image buffer for one illustrated plate or mask. */
export interface PlateImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

// Probes image dimensions via ffprobe so raw RGBA decoding knows exact width and height.
function probeImageSize(filePath: string): { width: number; height: number } | null {
  const res = spawnSyncBounded("ffprobe", [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height",
    "-of", "json",
    filePath,
  ], { timeout: 10_000, encoding: "utf8" });
  if (res.status !== 0) return null;
  try {
    const parsed = JSON.parse(String(res.stdout ?? "{}")) as { streams?: Array<{ width?: number; height?: number }> };
    const s = parsed.streams?.[0];
    if (s?.width && s?.height) return { width: s.width, height: s.height };
  } catch {
    return null;
  }
  return null;
}

// Decodes a raster image (PNG/WebP/JPG/SVG if supported by ffmpeg) into a scaled RGBA buffer via FFmpeg.
function decodeWithFfmpeg(filePath: string, width: number, height: number): PlateImage | null {
  const expected = width * height * 4;
  const res = spawnSync("ffmpeg", [
    "-v", "error",
    "-i", filePath,
    "-vf", `scale=${width}:${height}:flags=lanczos`,
    "-frames:v", "1",
    "-f", "rawvideo",
    "-pix_fmt", "rgba",
    "pipe:1",
  ], { timeout: 15_000, maxBuffer: expected + 65536 });

  if (res.status !== 0 || !Buffer.isBuffer(res.stdout) || res.stdout.length < expected) {
    return null;
  }
  return {
    width,
    height,
    rgba: new Uint8Array(res.stdout.subarray(0, expected)),
  };
}

// Lightweight pure-TS SVG fallback rasterizer for basic rect/circle/ellipse/polygon plates when FFmpeg lacks librsvg.
function decodeSimpleSvgFallback(filePath: string, targetW: number, targetH: number): PlateImage {
  const svg = fs.readFileSync(filePath, "utf8");
  const vbMatch = /viewBox\s*=\s*"\s*([0-9.-]+)\s+([0-9.-]+)\s+([0-9.-]+)\s+([0-9.-]+)\s*"/i.exec(svg);
  const srcW = vbMatch ? Math.max(1, Number(vbMatch[3])) : targetW;
  const srcH = vbMatch ? Math.max(1, Number(vbMatch[4])) : targetH;
  const sx = targetW / srcW;
  const sy = targetH / srcH;

  const rgba = new Uint8Array(targetW * targetH * 4);

  // Blends a single pixel over the RGBA buffer using standard source-over alpha.
  const blendPixel = (x: number, y: number, r: number, g: number, b: number, a: number): void => {
    if (x < 0 || y < 0 || x >= targetW || y >= targetH || a <= 0) return;
    const idx = (y * targetW + x) * 4;
    const sa = a / 255;
    const da = rgba[idx + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) return;
    rgba[idx] = Math.round((r * sa + rgba[idx] * da * (1 - sa)) / outA);
    rgba[idx + 1] = Math.round((g * sa + rgba[idx + 1] * da * (1 - sa)) / outA);
    rgba[idx + 2] = Math.round((b * sa + rgba[idx + 2] * da * (1 - sa)) / outA);
    rgba[idx + 3] = Math.round(outA * 255);
  };

  // Extracts a numeric attribute from an SVG element tag.
  const attrNum = (tag: string, name: string, def = 0): number => {
    const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]+)"`, "i").exec(tag);
    return m ? Number(m[1]) : def;
  };
  // Extracts a string attribute from an SVG element tag.
  const attrStr = (tag: string, name: string): string | null => {
    const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]+)"`, "i").exec(tag);
    return m ? m[1] : null;
  };

  const tagRe = /<(rect|circle|ellipse)\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(svg)) !== null) {
    const tag = match[0];
    const kind = match[1].toLowerCase();
    const fill = attrStr(tag, "fill");
    if (!fill || fill === "none") continue;
    const [r, g, b] = parseHexRgb(fill, [220, 210, 195]);
    const op = Math.max(0, Math.min(1, attrNum(tag, "opacity", 1) * attrNum(tag, "fill-opacity", 1)));
    const alpha = Math.round(op * 255);

    if (kind === "rect") {
      const x0 = Math.max(0, Math.floor(attrNum(tag, "x", 0) * sx));
      const y0 = Math.max(0, Math.floor(attrNum(tag, "y", 0) * sy));
      const x1 = Math.min(targetW, Math.ceil((attrNum(tag, "x", 0) + attrNum(tag, "width", srcW)) * sx));
      const y1 = Math.min(targetH, Math.ceil((attrNum(tag, "y", 0) + attrNum(tag, "height", srcH)) * sy));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) blendPixel(x, y, r, g, b, alpha);
      }
    } else {
      const cx = attrNum(tag, "cx", srcW * 0.5) * sx;
      const cy = attrNum(tag, "cy", srcH * 0.5) * sy;
      const rx = (kind === "circle" ? attrNum(tag, "r", 50) : attrNum(tag, "rx", 50)) * sx;
      const ry = (kind === "circle" ? attrNum(tag, "r", 50) : attrNum(tag, "ry", 50)) * sy;
      const x0 = Math.max(0, Math.floor(cx - rx));
      const x1 = Math.min(targetW - 1, Math.ceil(cx + rx));
      const y0 = Math.max(0, Math.floor(cy - ry));
      const y1 = Math.min(targetH - 1, Math.ceil(cy + ry));
      for (let y = y0; y <= y1; y++) {
        const dy = (y - cy) / Math.max(1, ry);
        for (let x = x0; x <= x1; x++) {
          const dx = (x - cx) / Math.max(1, rx);
          if (dx * dx + dy * dy <= 1.0) blendPixel(x, y, r, g, b, alpha);
        }
      }
    }
  }

  return { width: targetW, height: targetH, rgba };
}

// Loads a local PNG/WebP/JPG/SVG plate file into a decoded RGBA buffer sized for 2.5D compositing.
export function loadPlateImage(filePath: string, targetWidth: number, targetHeight: number): PlateImage {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Painter's Desk plate file not found: ${filePath}`);
  }
  const probed = probeImageSize(filePath);
  const w = targetWidth > 0 ? targetWidth : (probed?.width ?? 1080);
  const h = targetHeight > 0 ? targetHeight : (probed?.height ?? 1920);
  const decoded = decodeWithFfmpeg(filePath, w, h);
  if (decoded) return decoded;

  if (filePath.toLowerCase().endsWith(".svg")) {
    return decodeSimpleSvgFallback(filePath, w, h);
  }
  throw new Error(`Failed to decode Painter's Desk plate image: ${filePath}`);
}

// Resolves a plate source path either from agent-handover local files (default) or an optional opt-in LensPlateProvider.
export async function resolvePlatePath(opts: {
  plateId: string;
  filePath?: string;
  prompt?: string;
  assetBaseDir?: string;
  width: number;
  height: number;
  workDir: string;
  plateProvider?: LensPlateProvider;
}): Promise<string> {
  if (opts.filePath) {
    const resolved = path.isAbsolute(opts.filePath)
      ? opts.filePath
      : path.resolve(opts.assetBaseDir ?? callerWorkingDirectory(), opts.filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Agent-supplied plate "${opts.plateId}" not found at ${resolved}`);
    }
    return resolved;
  }
  if (opts.plateProvider) {
    return opts.plateProvider.resolvePlate({
      plateId: opts.plateId,
      prompt: opts.prompt,
      width: opts.width,
      height: opts.height,
      workDir: opts.workDir,
    });
  }
  throw new Error(
    `Plate "${opts.plateId}" has no local path and no opt-in plateProvider was supplied. Supply local PNG/WebP/SVG plates (agent-handover default) or pass plateProvider.`,
  );
}

// Encodes an in-memory RGBA buffer to a PNG file on disk via FFmpeg (useful for procedural plate authoring and tests).
export function writeRgbaToPng(image: PlateImage, outputPng: string): void {
  fs.mkdirSync(path.dirname(path.resolve(outputPng)), { recursive: true });
  const res = spawnSyncBounded("ffmpeg", [
    "-y",
    "-loglevel", "error",
    "-f", "rawvideo",
    "-pix_fmt", "rgba",
    "-s", `${image.width}x${image.height}`,
    "-i", "pipe:0",
    "-frames:v", "1",
    outputPng,
  ], { input: Buffer.from(image.rgba), timeout: 15_000, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`Failed to write PNG ${outputPng}: ${String(res.stderr ?? "").trim()}`);
  }
}
