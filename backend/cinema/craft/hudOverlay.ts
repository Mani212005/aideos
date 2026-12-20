/**
 * File Description: Platform HUD exclusion zone checker (YouTube Shorts / Reels) and contact-sheet / HUD proof-sheet compositor.
 * Inputs and outputs: Caption/focal rectangles and rendered RGBA frames -> programmatic collision report plus contact-sheet.jpg and hud-sheet.jpg.
 * Used by: backend/cinema/runner.ts, backend/cinema/evidence.ts, backend/cinema/cli.ts, backend/cinema/cinema.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSyncBounded } from "../../proc";
import type { ScreenRect } from "./math3d";

/** Normalized exclusion zone on a portrait YouTube Shorts / Reels frame. */
export interface HudExclusionZone {
  id: "top" | "rightRail" | "bottomChrome";
  label: string;
  /** Normalized bounds in [0, 1] relative to frame width and height. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  colorRgb: [number, number, number];
}

/** Standard YouTube Shorts / Instagram Reels exclusion zones. */
export const PORTRAIT_HUD_ZONES: readonly HudExclusionZone[] = [
  {
    id: "top",
    label: "TOP HUD 0-8%",
    x0: 0,
    y0: 0,
    x1: 1,
    y1: 0.08,
    colorRgb: [235, 64, 52],
  },
  {
    id: "rightRail",
    label: "ACTION RAIL 87-100%",
    x0: 0.87,
    y0: 0.4,
    x1: 1,
    y1: 0.8,
    colorRgb: [245, 166, 35],
  },
  {
    id: "bottomChrome",
    label: "BOTTOM CHROME 62-100%",
    x0: 0,
    y0: 0.62,
    x1: 1,
    y1: 1,
    colorRgb: [235, 64, 52],
  },
];

// Uses playback controls instead of the Shorts action rail for widescreen masters.
function hudZones(width: number, height: number): readonly HudExclusionZone[] {
  return width <= height ? PORTRAIT_HUD_ZONES : [
    PORTRAIT_HUD_ZONES[0],
    { ...PORTRAIT_HUD_ZONES[2], y0: 0.92, label: "PLAYER CONTROLS 92-100%" },
  ];
}

/** Single collision measurement between a caption or focal rect and one HUD zone. */
export interface HudOverlapDetail {
  targetKind: "caption" | "focal";
  targetId: string;
  zoneId: HudExclusionZone["id"];
  overlapPixels: number;
  overlapRatio: number;
  rect: ScreenRect;
}

/** Programmatic HUD safety summary written into cinema-evidence.json. */
export interface HudCheckSummary {
  passed: boolean;
  frameWidth: number;
  frameHeight: number;
  captionCount: number;
  captionCollisions: number;
  focalCollisions: number;
  zones: Array<{ id: HudExclusionZone["id"]; label: string; rect: ScreenRect }>;
  details: HudOverlapDetail[];
}

// Converts a normalized HUD exclusion zone into pixel coordinates for a given frame size.
export function zoneToPixelRect(zone: HudExclusionZone, width: number, height: number): ScreenRect {
  const x = Math.round(zone.x0 * width);
  const y = Math.round(zone.y0 * height);
  const x2 = Math.round(zone.x1 * width);
  const y2 = Math.round(zone.y1 * height);
  return { x, y, width: x2 - x, height: y2 - y };
}

// Computes pixel intersection area between two screen rectangles.
export function rectIntersectionArea(a: ScreenRect, b: ScreenRect): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

// Evaluates every caption and focal subject rectangle against the portrait platform HUD exclusion zones.
export function evaluateHudSafety(
  width: number,
  height: number,
  captions: ReadonlyArray<{ id: string; rect: ScreenRect }>,
  focals: ReadonlyArray<{ id: string; rect: ScreenRect }> = [],
): HudCheckSummary {
  const zoneRects = hudZones(width, height).map((z) => ({
    zone: z,
    rect: zoneToPixelRect(z, width, height),
  }));

  const details: HudOverlapDetail[] = [];
  let captionCollisions = 0;
  let focalCollisions = 0;

  for (const cap of captions) {
    const area = Math.max(1, cap.rect.width * cap.rect.height);
    let collided = false;
    for (const zr of zoneRects) {
      const inter = rectIntersectionArea(cap.rect, zr.rect);
      if (inter > 0) {
        collided = true;
        details.push({
          targetKind: "caption",
          targetId: cap.id,
          zoneId: zr.zone.id,
          overlapPixels: inter,
          overlapRatio: Number((inter / area).toFixed(4)),
          rect: cap.rect,
        });
      }
    }
    if (collided) captionCollisions += 1;
  }

  for (const focal of focals) {
    const area = Math.max(1, focal.rect.width * focal.rect.height);
    let collided = false;
    for (const zr of zoneRects) {
      const inter = rectIntersectionArea(focal.rect, zr.rect);
      if (inter > 0) {
        collided = true;
        details.push({
          targetKind: "focal",
          targetId: focal.id,
          zoneId: zr.zone.id,
          overlapPixels: inter,
          overlapRatio: Number((inter / area).toFixed(4)),
          rect: focal.rect,
        });
      }
    }
    if (collided) focalCollisions += 1;
  }

  return {
    passed: captionCollisions === 0 && focalCollisions === 0,
    frameWidth: width,
    frameHeight: height,
    captionCount: captions.length,
    captionCollisions,
    focalCollisions,
    zones: zoneRects.map((zr) => ({ id: zr.zone.id, label: zr.zone.label, rect: zr.rect })),
    details,
  };
}

// Alpha-blends a filled rectangle into an RGBA frame buffer.
function blendRect(
  rgba: Buffer,
  w: number,
  h: number,
  rect: ScreenRect,
  rgb: [number, number, number],
  alpha: number,
): void {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(w, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(h, Math.ceil(rect.y + rect.height));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const idx = (py * w + px) * 4;
      rgba[idx] = Math.round(rgba[idx] * (1 - alpha) + rgb[0] * alpha);
      rgba[idx + 1] = Math.round(rgba[idx + 1] * (1 - alpha) + rgb[1] * alpha);
      rgba[idx + 2] = Math.round(rgba[idx + 2] * (1 - alpha) + rgb[2] * alpha);
    }
  }
}

// Draws a crisp outline box into an RGBA frame buffer.
function strokeRect(
  rgba: Buffer,
  w: number,
  h: number,
  rect: ScreenRect,
  rgb: [number, number, number],
  thickness = 4,
): void {
  blendRect(rgba, w, h, { x: rect.x, y: rect.y, width: rect.width, height: thickness }, rgb, 0.95);
  blendRect(rgba, w, h, { x: rect.x, y: rect.y + rect.height - thickness, width: rect.width, height: thickness }, rgb, 0.95);
  blendRect(rgba, w, h, { x: rect.x, y: rect.y, width: thickness, height: rect.height }, rgb, 0.95);
  blendRect(rgba, w, h, { x: rect.x + rect.width - thickness, y: rect.y, width: thickness, height: rect.height }, rgb, 0.95);
}

// Draws diagonal hatch lines over an exclusion zone so HUD chrome regions read clearly at thumbnail scale.
function hatchRect(
  rgba: Buffer,
  w: number,
  h: number,
  rect: ScreenRect,
  rgb: [number, number, number],
  step = 24,
): void {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(w, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(h, Math.ceil(rect.y + rect.height));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      if ((px + py) % step < 2) {
        const idx = (py * w + px) * 4;
        rgba[idx] = Math.round(rgba[idx] * 0.55 + rgb[0] * 0.45);
        rgba[idx + 1] = Math.round(rgba[idx + 1] * 0.55 + rgb[1] * 0.45);
        rgba[idx + 2] = Math.round(rgba[idx + 2] * 0.55 + rgb[2] * 0.45);
      }
    }
  }
}

// Composites portrait platform HUD exclusion zones and optional caption/focal boxes onto a copy of an RGBA frame.
export function overlayHudZonesOnFrame(
  sourceRgba: Buffer,
  width: number,
  height: number,
  options?: { captionRect?: ScreenRect | null; focalRect?: ScreenRect | null },
): Buffer {
  const out = Buffer.from(sourceRgba);

  for (const zone of hudZones(width, height)) {
    const pxRect = zoneToPixelRect(zone, width, height);
    blendRect(out, width, height, pxRect, zone.colorRgb, 0.24);
    hatchRect(out, width, height, pxRect, zone.colorRgb, 28);
    strokeRect(out, width, height, pxRect, zone.colorRgb, 5);
  }

  // Draw mock platform action-rail icon circles so the reviewer immediately recognizes YouTube Shorts / Reels controls.
  const railCenterX = Math.round(width * 0.935);
  if (width <= height) for (const fracY of [0.46, 0.55, 0.64, 0.73]) {
    const cy = Math.round(height * fracY);
    const r = Math.round(width * 0.032);
    blendRect(out, width, height, { x: railCenterX - r, y: cy - r, width: r * 2, height: r * 2 }, [255, 255, 255], 0.45);
  }

  if (options?.focalRect) {
    const focalCollides = hudZones(width, height).some(
      (z) => rectIntersectionArea(options.focalRect!, zoneToPixelRect(z, width, height)) > 0,
    );
    strokeRect(out, width, height, options.focalRect, focalCollides ? [255, 50, 50] : [80, 210, 255], 5);
  }

  if (options?.captionRect) {
    const capCollides = hudZones(width, height).some(
      (z) => rectIntersectionArea(options.captionRect!, zoneToPixelRect(z, width, height)) > 0,
    );
    strokeRect(out, width, height, options.captionRect, capCollides ? [255, 40, 40] : [45, 235, 110], 6);
  }

  return out;
}

/** One panel to assemble into a contact sheet JPEG. */
export interface SheetPanel {
  rgba: Buffer;
  width: number;
  height: number;
  label?: string;
}

// Downscales an RGBA frame cleanly using box-area averaging to a target thumbnail size.
function downscaleRgba(src: Buffer, srcW: number, srcH: number, dstW: number, dstH: number): Buffer {
  const dst = Buffer.allocUnsafe(dstW * dstH * 4);
  const sx = srcW / dstW;
  const sy = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.min(srcH, Math.max(y0 + 1, Math.floor((y + 1) * sy)));
    for (let x = 0; x < dstW; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.min(srcW, Math.max(x0 + 1, Math.floor((x + 1) * sx)));
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const idx = (py * srcW + px) * 4;
          r += src[idx];
          g += src[idx + 1];
          b += src[idx + 2];
          count += 1;
        }
      }
      const outIdx = (y * dstW + x) * 4;
      dst[outIdx] = Math.round(r / count);
      dst[outIdx + 1] = Math.round(g / count);
      dst[outIdx + 2] = Math.round(b / count);
      dst[outIdx + 3] = 255;
    }
  }
  return dst;
}

// Assembles a horizontal/grid contact sheet JPEG from RGBA panels using ffmpeg.
export function writeContactSheetJpeg(
  panels: readonly SheetPanel[],
  outJpegPath: string,
  options?: { columns?: number; panelWidth?: number; gap?: number },
): void {
  if (panels.length === 0) {
    throw new Error("writeContactSheetJpeg requires at least one panel.");
  }
  const cols = Math.min(panels.length, options?.columns ?? 5);
  const rows = Math.ceil(panels.length / cols);
  const panelW = options?.panelWidth ?? 360;
  const panelH = Math.round((panelW * panels[0].height) / panels[0].width);
  const gap = options?.gap ?? 16;

  const sheetW = cols * panelW + (cols + 1) * gap;
  const sheetH = rows * panelH + (rows + 1) * gap;
  const canvas = Buffer.alloc(sheetW * sheetH * 4);

  // Dark studio matte backdrop (#111216).
  for (let i = 0; i < sheetW * sheetH; i++) {
    canvas[i * 4] = 17;
    canvas[i * 4 + 1] = 18;
    canvas[i * 4 + 2] = 22;
    canvas[i * 4 + 3] = 255;
  }

  for (let idx = 0; idx < panels.length; idx++) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const ox = gap + col * (panelW + gap);
    const oy = gap + row * (panelH + gap);
    const thumb = downscaleRgba(panels[idx].rgba, panels[idx].width, panels[idx].height, panelW, panelH);
    for (let y = 0; y < panelH; y++) {
      const srcOff = y * panelW * 4;
      const dstOff = ((oy + y) * sheetW + ox) * 4;
      thumb.copy(canvas, dstOff, srcOff, srcOff + panelW * 4);
    }
  }

  fs.mkdirSync(path.dirname(outJpegPath), { recursive: true });
  const res = spawnSyncBounded(
    "ffmpeg",
    [
      "-y",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      `${sheetW}x${sheetH}`,
      "-i",
      "pipe:0",
      "-q:v",
      "3",
      outJpegPath,
    ],
    { input: canvas },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed to encode contact sheet ${outJpegPath}: ${res.stderr?.toString("utf8")}`);
  }
}
