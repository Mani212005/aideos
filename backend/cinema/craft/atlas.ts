/**
 * File Description: Swiss poster lettering, printed hardware card, and packed RGBA texture atlas engine with portable font resolution and pure TS fallback.
 * Inputs and outputs: Declarative text/caption/card atlas specifications -> packed atlas.raw RGBA file, atlas.json metadata, and exact AtlasMeta map.
 * Used by: backend/cinema/runner.ts, backend/cinema/scenes/cartridgeSwap.ts, backend/cinema/cinema.test.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../../paths";
import { spawnSyncBounded } from "../../proc";
import type { AtlasMeta, AtlasRect } from "./math3d";

/** Typography role mapped to portable bundled repo fonts or optional macOS system faces. */
export type AtlasFontRole = "display" | "mono" | "caption" | "heavy";

/** Resolved font face descriptor. */
export interface ResolvedFont {
  path: string;
  index: number;
  tracking: number;
  stroke: number;
}

/** Single text line entry to rasterize into the texture atlas. */
export interface AtlasTextSpec {
  key: string;
  text: string;
  role: AtlasFontRole;
  size?: number;
  tracking?: number;
  stroke?: number;
  maxWidth?: number;
}

/** Drawing operation inside a custom printed hardware card or receipt. */
export type AtlasCardOp =
  | { kind: "rect"; x: number; y: number; w: number; h: number; fill?: string; outline?: string; strokeWidth?: number }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; color: string; width?: number }
  | { kind: "polygon"; points: Array<[number, number]>; fill: string }
  | { kind: "barcode"; x: number; y: number; w: number; h: number; color: string; seed?: number }
  | {
      kind: "text";
      text: string;
      x: number;
      y: number;
      w: number;
      h: number;
      color: string;
      role?: AtlasFontRole;
      tracking?: number;
      stroke?: number;
      align?: number;
    };

/** Printed 2D surface sprite (thermal receipt, cartridge faceplate, stamp, or nameplate). */
export interface AtlasCardSpec {
  key: string;
  width: number;
  height: number;
  background?: string;
  ops: AtlasCardOp[];
}

/** Complete specification for building a Cinema texture atlas. */
export interface AtlasBuildSpec {
  atlasWidth?: number;
  atlasHeight?: number;
  texts: AtlasTextSpec[];
  cards: AtlasCardSpec[];
}

/** Result of building a texture atlas on disk and in memory. */
export interface BuiltAtlas {
  meta: AtlasMeta;
  rawPath: string;
  metaPath: string;
  backend: "pillow" | "software";
}

// Resolves portable font files using bundled repo fonts first and guarded macOS faces when present.
export function resolveAtlasFonts(): Record<AtlasFontRole, ResolvedFont> {
  const geistPath = path.join(REPO_ROOT, "native/fonts/Geist-latin.ttf");
  const monoPath = path.join(REPO_ROOT, "native/fonts/JetBrainsMono-latin.ttf");
  const macHelvetica = "/System/Library/Fonts/HelveticaNeue.ttc";

  const hasMacHelvetica = process.platform === "darwin" && fs.existsSync(macHelvetica);
  const displayPath = hasMacHelvetica ? macHelvetica : geistPath;
  const captionPath = hasMacHelvetica ? macHelvetica : geistPath;

  if (!fs.existsSync(geistPath)) {
    throw new Error(`Bundled font missing at ${geistPath}`);
  }
  if (!fs.existsSync(monoPath)) {
    throw new Error(`Bundled monospace font missing at ${monoPath}`);
  }

  return {
    display: {
      path: displayPath,
      index: hasMacHelvetica ? 9 : 0,
      tracking: -0.022,
      stroke: hasMacHelvetica ? 0 : 2,
    },
    heavy: {
      path: displayPath,
      index: hasMacHelvetica ? 9 : 0,
      tracking: -0.026,
      stroke: hasMacHelvetica ? 0 : 3,
    },
    caption: {
      path: captionPath,
      index: hasMacHelvetica ? 1 : 0,
      tracking: -0.004,
      stroke: 0,
    },
    mono: {
      path: monoPath,
      index: 0,
      tracking: 0.016,
      stroke: 1,
    },
  };
}

// Parses a #rrggbb hex string into [r, g, b, a] bytes.
function parseHexRgba(hex: string | undefined): [number, number, number, number] {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return [255, 255, 255, 255];
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
    255,
  ];
}

// Fills an axis-aligned rectangle into a flat RGBA buffer.
function fillRect(
  buf: Uint8Array,
  bufW: number,
  bufH: number,
  x: number,
  y: number,
  w: number,
  h: number,
  rgba: [number, number, number, number],
): void {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(bufW, Math.ceil(x + w));
  const y1 = Math.min(bufH, Math.ceil(y + h));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const idx = (py * bufW + px) * 4;
      buf[idx] = rgba[0];
      buf[idx + 1] = rgba[1];
      buf[idx + 2] = rgba[2];
      buf[idx + 3] = rgba[3];
    }
  }
}

// Minimal 5x7 pixel bitmap font for clean deterministic pure-TS fallback when Pillow is unavailable.
const BITMAP_5X7: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10011", "10101", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ",": ["00000", "00000", "00000", "00000", "00100", "00100", "01000"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "%": ["11001", "11010", "00100", "00100", "01011", "10011", "00000"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

// Draws bitmap text into an RGBA buffer for the zero-dependency software atlas fallback.
function drawSoftwareText(
  buf: Uint8Array,
  bufW: number,
  bufH: number,
  text: string,
  x: number,
  y: number,
  targetW: number,
  targetH: number,
  rgba: [number, number, number, number],
  align = 0,
): void {
  const upper = text.toUpperCase();
  const cols = Math.max(1, upper.length * 6 - 1);
  const scale = Math.max(1, Math.min(targetW / cols, targetH / 7));
  const drawnW = cols * scale;
  const drawnH = 7 * scale;
  const startX = x + (targetW - drawnW) * align;
  const startY = y + (targetH - drawnH) * 0.5;

  for (let idx = 0; idx < upper.length; idx++) {
    const ch = upper[idx];
    const glyph = BITMAP_5X7[ch] ?? BITMAP_5X7[" "];
    const gx = startX + idx * 6 * scale;
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (glyph[r][c] === "1") {
          fillRect(buf, bufW, bufH, gx + c * scale, startY + r * scale, Math.ceil(scale), Math.ceil(scale), rgba);
        }
      }
    }
  }
}

// Pure TypeScript software fallback that generates a valid packed RGBA atlas without Python or Pillow.
function buildAtlasSoftware(spec: AtlasBuildSpec, rawPath: string, metaPath: string): BuiltAtlas {
  const atlasW = spec.atlasWidth ?? 4096;
  const atlasH = spec.atlasHeight ?? 4096;
  const sheet = new Uint8Array(atlasW * atlasH * 4);
  const entries: Record<string, AtlasRect> = {};

  interface Sprite {
    key: string;
    w: number;
    h: number;
    rgba: Uint8Array;
  }

  const sprites: Sprite[] = [];

  for (const t of spec.texts) {
    const h = Math.min(260, Math.max(24, Math.round((t.size ?? 120) * 0.65)));
    const charW = Math.max(8, Math.round(h * 0.62));
    const rawW = Math.max(16, t.text.length * charW);
    const w = t.maxWidth ? Math.min(t.maxWidth, rawW) : rawW;
    const rgba = new Uint8Array(w * h * 4);
    drawSoftwareText(rgba, w, h, t.text, 0, 0, w, h, [255, 255, 255, 255], 0);
    sprites.push({ key: t.key, w, h, rgba });
  }

  for (const card of spec.cards) {
    const rgba = new Uint8Array(card.width * card.height * 4);
    if (card.background) {
      fillRect(rgba, card.width, card.height, 0, 0, card.width, card.height, parseHexRgba(card.background));
    }
    for (const op of card.ops) {
      if (op.kind === "rect") {
        if (op.fill) fillRect(rgba, card.width, card.height, op.x, op.y, op.w, op.h, parseHexRgba(op.fill));
        if (op.outline) {
          const sw = op.strokeWidth ?? 4;
          const col = parseHexRgba(op.outline);
          fillRect(rgba, card.width, card.height, op.x, op.y, op.w, sw, col);
          fillRect(rgba, card.width, card.height, op.x, op.y + op.h - sw, op.w, sw, col);
          fillRect(rgba, card.width, card.height, op.x, op.y, sw, op.h, col);
          fillRect(rgba, card.width, card.height, op.x + op.w - sw, op.y, sw, op.h, col);
        }
      } else if (op.kind === "line") {
        const lw = op.width ?? 4;
        fillRect(
          rgba,
          card.width,
          card.height,
          Math.min(op.x1, op.x2),
          Math.min(op.y1, op.y2),
          Math.max(lw, Math.abs(op.x2 - op.x1)),
          Math.max(lw, Math.abs(op.y2 - op.y1)),
          parseHexRgba(op.color),
        );
      } else if (op.kind === "barcode") {
        const col = parseHexRgba(op.color);
        let cx = op.x;
        let step = 0;
        while (cx < op.x + op.w) {
          const bw = ((step * 7 + (op.seed ?? 33)) % 9) + 3;
          fillRect(rgba, card.width, card.height, cx, op.y, Math.min(bw, op.x + op.w - cx), op.h, col);
          cx += bw + 5;
          step += 1;
        }
      } else if (op.kind === "text") {
        drawSoftwareText(
          rgba,
          card.width,
          card.height,
          op.text,
          op.x,
          op.y,
          op.w,
          op.h,
          parseHexRgba(op.color),
          op.align ?? 0,
        );
      }
    }
    sprites.push({ key: card.key, w: card.width, h: card.height, rgba });
  }

  sprites.sort((a, b) => b.h - a.h || a.key.localeCompare(b.key));
  let x = 4;
  let y = 4;
  let rowH = 0;

  for (const s of sprites) {
    if (x + s.w + 4 > atlasW) {
      x = 4;
      y += rowH + 6;
      rowH = 0;
    }
    if (y + s.h + 4 > atlasH) {
      throw new Error(`Software atlas overflow (${atlasW}x${atlasH}) while packing "${s.key}".`);
    }
    for (let row = 0; row < s.h; row++) {
      const srcOff = row * s.w * 4;
      const dstOff = ((y + row) * atlasW + x) * 4;
      sheet.set(s.rgba.subarray(srcOff, srcOff + s.w * 4), dstOff);
    }
    entries[s.key] = { x, y, w: s.w, h: s.h };
    rowH = Math.max(rowH, s.h);
    x += s.w + 6;
  }

  fs.writeFileSync(rawPath, sheet);
  const meta: AtlasMeta = { width: atlasW, height: atlasH, entries };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");
  return { meta, rawPath, metaPath, backend: "software" };
}

// Builds a packed RGBA texture atlas using Pillow typography when available, with automatic pure-TS fallback.
export function buildCinemaAtlas(
  spec: AtlasBuildSpec,
  outDir: string,
  options?: { preferSoftware?: boolean },
): BuiltAtlas {
  const atlasWidth = spec.atlasWidth ?? 4096;
  const atlasHeight = spec.atlasHeight ?? 4096;
  fs.mkdirSync(outDir, { recursive: true });
  const rawPath = path.join(outDir, "atlas.raw");
  const metaPath = path.join(outDir, "atlas.json");

  if (!options?.preferSoftware) {
    const scriptPath = path.join(REPO_ROOT, "backend/cinema/craft/atlas_rasterizer.py");
    const fonts = resolveAtlasFonts();
    const tmpSpec = path.join(os.tmpdir(), `aideos-atlas-${process.pid}-${Date.now()}.json`);
    try {
      fs.writeFileSync(
        tmpSpec,
        JSON.stringify({
          atlasWidth,
          atlasHeight,
          rawPath,
          metaPath,
          fonts,
          texts: spec.texts,
          cards: spec.cards,
        }),
        "utf8",
      );
      const res = spawnSyncBounded("python3", [scriptPath, tmpSpec], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      if (res.status === 0 && fs.existsSync(metaPath) && fs.existsSync(rawPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as AtlasMeta;
        return { meta, rawPath, metaPath, backend: "pillow" };
      }
      const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
      const stderr = (res.stderr ?? "").trim();
      const missingPython = errCode === "ENOENT";
      const missingPillow = /ModuleNotFoundError: No module named ['"]PIL['"]|ImportError:.*(?:PIL|Pillow)/.test(stderr);
      if (missingPython || missingPillow) {
        const reason = missingPython ? "python3 is not installed" : "Python Pillow (PIL) is not installed";
        console.warn(`[cinema] ${reason}; falling back to software bitmap lettering.`);
      } else {
        const detail = res.error?.message || stderr || (res.stdout ?? "").trim() || res.signal || "no output files written";
        const exit = res.status === null ? "" : ` (exit ${res.status})`;
        throw new Error(`Cinema atlas rasterizer failed${exit}: ${detail}`);
      }
    } finally {
      if (fs.existsSync(tmpSpec)) {
        fs.unlinkSync(tmpSpec);
      }
    }
  }

  return buildAtlasSoftware({ ...spec, atlasWidth, atlasHeight }, rawPath, metaPath);
}
