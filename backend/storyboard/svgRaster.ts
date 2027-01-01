/**
 * File Description: Checks maker-drawn storyboard SVGs for safety, real film aspect ratio, readable text inside the frame, and non-empty visual content, then rasterizes them locally into deterministic PNG stills with sharp.
 * Inputs and outputs: SVG text and format ("long" | "reel") -> validated dimensions, rasterized PNG bytes, and SHA-256 digest (or a plain refusal naming every quality issue).
 * Used by: backend/storyboard/storyboardStore.ts, backend/storyboard/storyboard.test.ts.
 */

import { createRequire } from "node:module";
import path from "node:path";
import { REPO_ROOT } from "../paths";
import { parseSvgDocument, type SvgNode } from "../../src/dl/scene/svgDocument";
import { STORYBOARD_DIMENSIONS, type StoryboardFormat } from "../../src/storyboard/storyboardTypes";
import {
  apply,
  IDENTITY,
  leafBounds,
  multiply,
  NON_DRAWING_TAGS,
  paintsNothing,
  parseTransform,
  styleValue,
  type Affine,
  type Box,
} from "../designCheck/svgBounds";
import { sha256Hex } from "../sha256";

/** Largest single storyboard SVG source an agent may submit (250 KB). */
const MAX_SVG_BYTES = 250 * 1024;
/** Allowed aspect-ratio deviation from 16:9 or 9:16. */
const ASPECT_TOLERANCE = 0.05;
/** Safe edge margin in target frame pixels that text must stay inside. */
const TEXT_EDGE_MARGIN_PX = 8;
/** Minimum readable text size in target frame pixels. */
const MIN_FONT_SIZE_PX = 16;
/** Maximum total words allowed across text elements in one storyboard picture (blocks walls of text). */
const MAX_WORDS_PER_FRAME = 35;
/** Maximum total characters allowed across text elements in one storyboard picture. */
const MAX_CHARS_PER_FRAME = 220;
/** Minimum share of frame area covered by foreground artwork bounding box. */
const MIN_FOREGROUND_AREA_SHARE = 0.04;
/** Minimum share of rasterized pixels that must visually differ from the background colour. */
const MIN_RASTER_VARIANCE_SHARE = 0.015;

const FORBIDDEN_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "audio",
  "video",
  "image",
  "animate",
  "animatetransform",
  "animatemotion",
  "set",
]);

const PLACEHOLDER_TEXT_RE = /\b(?:placeholder|tbd|todo|lorem ipsum|insert image|image here|coming soon|draw here)\b/i;
const EXTERNAL_URL_RE = /(?:https?:|javascript:|data:)/i;

interface SharpInstance {
  resize: (width: number, height: number, options?: { fit?: string; background?: { r: number; g: number; b: number; alpha: number } }) => SharpInstance;
  flatten: (options?: { background: string }) => SharpInstance;
  png: () => SharpInstance;
  ensureAlpha: () => SharpInstance;
  raw: () => SharpInstance;
  toBuffer: () => Promise<Buffer>;
}

type SharpFn = (input: Buffer, options?: { density?: number }) => SharpInstance;

let cachedSharp: SharpFn | null = null;
function loadSharp(): SharpFn {
  if (!cachedSharp) {
    const req = createRequire(path.join(REPO_ROOT, "package.json"));
    const modName = "sharp";
    cachedSharp = req(modName) as SharpFn;
  }
  return cachedSharp;
}

/** Raised when a storyboard SVG fails safety, layout, or visual quality checks. */
export class StoryboardSvgRefusal extends Error {
  readonly reasons: string[];

  constructor(reasons: string[]) {
    super(`Storyboard picture refused: ${reasons.join(" ")}`);
    this.name = "StoryboardSvgRefusal";
    this.reasons = reasons;
  }
}

function parseViewBox(raw: string | null): { x: number; y: number; w: number; h: number } | null {
  if (!raw) return null;
  const nums = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return null;
  const [x, y, w, h] = nums;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

function transformBox(box: Box, m: Affine): Box {
  const corners: Array<[number, number]> = [
    apply(m, box.x0, box.y0),
    apply(m, box.x1, box.y0),
    apply(m, box.x0, box.y1),
    apply(m, box.x1, box.y1),
  ];
  return {
    x0: Math.min(...corners.map((p) => p[0])),
    y0: Math.min(...corners.map((p) => p[1])),
    x1: Math.max(...corners.map((p) => p[0])),
    y1: Math.max(...corners.map((p) => p[1])),
  };
}

function textContent(node: SvgNode): string {
  return [node.text ?? "", ...node.children.map(textContent)].join(" ").replace(/\s+/g, " ").trim();
}

function isFullCanvasBackdrop(node: SvgNode, mapped: Box, targetW: number, targetH: number): boolean {
  if (node.tag !== "rect") return false;
  const area = Math.max(0, mapped.x1 - mapped.x0) * Math.max(0, mapped.y1 - mapped.y0);
  return area >= targetW * targetH * 0.88;
}

/** Validates a storyboard SVG against safety, aspect-ratio, non-empty, and text-bounds rules. */
export function validateStoryboardSvg(svgText: string, format: StoryboardFormat): { width: number; height: number } {
  const reasons: string[] = [];
  if (typeof svgText !== "string" || !svgText.trim()) {
    throw new StoryboardSvgRefusal(["SVG source is empty."]);
  }
  if (Buffer.byteLength(svgText, "utf8") > MAX_SVG_BYTES) {
    throw new StoryboardSvgRefusal([`SVG is larger than ${Math.round(MAX_SVG_BYTES / 1024)} KB.`]);
  }

  let doc: ReturnType<typeof parseSvgDocument>;
  try {
    doc = parseSvgDocument(svgText);
  } catch (err) {
    throw new StoryboardSvgRefusal([err instanceof Error ? err.message : "SVG could not be parsed."]);
  }

  const target = STORYBOARD_DIMENSIONS[format];
  const vb = parseViewBox(doc.viewBox);
  if (!vb) {
    throw new StoryboardSvgRefusal([`SVG must set viewBox="0 0 ${target.width} ${target.height}".`]);
  }

  const expectedRatio = target.width / target.height;
  const actualRatio = vb.w / vb.h;
  if (Math.abs(actualRatio - expectedRatio) / expectedRatio > ASPECT_TOLERANCE) {
    const shapeWord = format === "reel" ? "tall 9:16" : "wide 16:9";
    reasons.push(`viewBox aspect ratio does not match the ${shapeWord} film (use viewBox="0 0 ${target.width} ${target.height}").`);
  }

  const sx = target.width / vb.w;
  const sy = target.height / vb.h;
  const toTarget = (box: Box): Box => ({
    x0: (box.x0 - vb.x) * sx,
    y0: (box.y0 - vb.y) * sy,
    x1: (box.x1 - vb.x) * sx,
    y1: (box.y1 - vb.y) * sy,
  });

  let foregroundCount = 0;
  let fgMinX = Infinity;
  let fgMinY = Infinity;
  let fgMaxX = -Infinity;
  let fgMaxY = -Infinity;
  let totalWords = 0;
  let totalChars = 0;

  const walk = (nodes: readonly SvgNode[], parentMatrix: Affine) => {
    for (const node of nodes) {
      const tagLower = node.tag.toLowerCase();
      if (FORBIDDEN_TAGS.has(tagLower)) {
        reasons.push(`<${node.tag}> is not allowed in a storyboard drawing.`);
        continue;
      }
      if (tagLower === "style") {
        const css = node.text ?? "";
        if (/@keyframes|animation\s*:|url\s*\(\s*['"]?https?:/i.test(css)) {
          reasons.push("CSS animations and external URLs are not allowed in a storyboard drawing.");
        }
        continue;
      }
      for (const [attr, val] of Object.entries(node.attrs)) {
        const lowerAttr = attr.toLowerCase();
        if (lowerAttr.startsWith("on")) {
          reasons.push(`Event handler "${attr}" is not allowed.`);
        }
        if ((lowerAttr === "href" || lowerAttr === "xlink:href" || lowerAttr === "src") && EXTERNAL_URL_RE.test(val)) {
          reasons.push(`External link in "${attr}" is not allowed.`);
        }
        if (lowerAttr === "style" && EXTERNAL_URL_RE.test(val)) {
          reasons.push("External URLs in inline styles are not allowed.");
        }
      }
      if (NON_DRAWING_TAGS.has(node.tag)) continue;

      const localMatrix = multiply(parentMatrix, parseTransform(node.attrs.transform));
      const rawBounds = leafBounds(node);
      if (rawBounds && !paintsNothing(node)) {
        const mapped = toTarget(transformBox(rawBounds, localMatrix));
        if (node.tag === "text") {
          const text = textContent(node);
          if (text) {
            if (PLACEHOLDER_TEXT_RE.test(text)) {
              reasons.push(`Placeholder text "${text.slice(0, 40)}" is not allowed; draw the real visual idea.`);
            }
            const rawFontSize = Number.parseFloat(styleValue(node, "font-size") ?? "16") || 16;
            const scaleY = Math.hypot(localMatrix.c, localMatrix.d) * sy;
            const effectiveFont = rawFontSize * scaleY;
            if (effectiveFont < MIN_FONT_SIZE_PX) {
              reasons.push(`Text "${text.slice(0, 30)}" is too small (${Math.round(effectiveFont)}px); make labels big and readable.`);
            }
            if (
              mapped.x0 < TEXT_EDGE_MARGIN_PX ||
              mapped.x1 > target.width - TEXT_EDGE_MARGIN_PX ||
              mapped.y0 < TEXT_EDGE_MARGIN_PX ||
              mapped.y1 > target.height - TEXT_EDGE_MARGIN_PX
            ) {
              reasons.push(`Text "${text.slice(0, 36)}" runs out of the frame; shorten it or move it inside the safe area.`);
            }
            totalWords += text.split(/\s+/).filter(Boolean).length;
            totalChars += text.length;
          }
        }
        if (!isFullCanvasBackdrop(node, mapped, target.width, target.height)) {
          const cx0 = Math.max(0, Math.min(target.width, mapped.x0));
          const cy0 = Math.max(0, Math.min(target.height, mapped.y0));
          const cx1 = Math.max(0, Math.min(target.width, mapped.x1));
          const cy1 = Math.max(0, Math.min(target.height, mapped.y1));
          if (cx1 > cx0 && cy1 > cy0) {
            foregroundCount += 1;
            fgMinX = Math.min(fgMinX, cx0);
            fgMinY = Math.min(fgMinY, cy0);
            fgMaxX = Math.max(fgMaxX, cx1);
            fgMaxY = Math.max(fgMaxY, cy1);
          }
        }
      }

      if (node.children.length > 0 && node.tag !== "text") {
        walk(node.children, localMatrix);
      }
    }
  };

  walk(doc.children, IDENTITY);

  if (totalWords > MAX_WORDS_PER_FRAME || totalChars > MAX_CHARS_PER_FRAME) {
    reasons.push(`Too much text (${totalWords} words); use short big labels, not a wall of text.`);
  }

  const fgArea = fgMaxX > fgMinX && fgMaxY > fgMinY ? (fgMaxX - fgMinX) * (fgMaxY - fgMinY) : 0;
  const fgShare = fgArea / (target.width * target.height);
  if (foregroundCount < 2 || fgShare < MIN_FOREGROUND_AREA_SHARE) {
    reasons.push("Picture is empty or nearly empty; draw a clear visual scene that fills the frame.");
  }

  if (reasons.length > 0) {
    throw new StoryboardSvgRefusal([...new Set(reasons)].slice(0, 6));
  }
  return target;
}

// Measures the share of pixels that differ visibly from the top-left background colour.
async function rasterForegroundShare(png: Buffer): Promise<number> {
  const sharp = loadSharp();
  const sampleW = 160;
  const sampleH = 90;
  const raw = await sharp(png).resize(sampleW, sampleH, { fit: "fill" }).ensureAlpha().raw().toBuffer();
  const total = sampleW * sampleH;
  const bgR = raw[0] ?? 251;
  const bgG = raw[1] ?? 247;
  const bgB = raw[2] ?? 241;
  let varied = 0;
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const diff = Math.abs(raw[idx] - bgR) + Math.abs(raw[idx + 1] - bgG) + Math.abs(raw[idx + 2] - bgB);
    if (diff > 28) varied += 1;
  }
  return varied / total;
}

/** Validates and rasterizes a storyboard SVG into a PNG still at the film's real shape. */
export async function renderStoryboardSvg(
  svgText: string,
  format: StoryboardFormat,
): Promise<{ png: Buffer; width: number; height: number; sha256: string }> {
  const { width, height } = validateStoryboardSvg(svgText, format);
  const sharp = loadSharp();
  let png: Buffer;
  try {
    png = await sharp(Buffer.from(svgText, "utf8"))
      .resize(width, height, { fit: "contain", background: { r: 251, g: 247, b: 241, alpha: 1 } })
      .flatten({ background: "#fbf7f1" })
      .png()
      .toBuffer();
  } catch (err) {
    throw new StoryboardSvgRefusal([
      `SVG could not be rendered to a still: ${err instanceof Error ? err.message : String(err)}`,
    ]);
  }
  const share = await rasterForegroundShare(png);
  if (share < MIN_RASTER_VARIANCE_SHARE) {
    throw new StoryboardSvgRefusal([
      "Rendered picture is blank or nearly flat; use visible contrast against the background.",
    ]);
  }
  return { png, width, height, sha256: sha256Hex(png) };
}
