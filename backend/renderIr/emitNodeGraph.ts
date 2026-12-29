/**
 * File Description: The node-graph canvas of the Render IR emitter (native renderer Phase 2, P2.2b): lowers `CanvasGraph.tsx` into one generated SVG asset in canvas units plus the tracks that animate it, and gives the camera `camAt` solves as IR camera keyframes. Every number is read from the modules the Remotion render reads (`camera.ts` for the timeline, camera, arrivals and edge paths, `motion.ts` for the entrance curve, `tokens.ts` for the accent and muted colours), and each piece of the component is drawn as Chrome draws it: a card is its 145 degree gradient under its border (Chrome draws the `1.5px` border at 1 px, centred on its own band so the rounded corners match), its CSS `box-shadow` list becomes SVG filter shadows (blur radius / 2 as the deviation, outer shadows cut out of the box, inset ones kept inside the padding box), its text is laid out as the flex column lays it out (packed from the top when it overflows, as Chrome does), and the live state, the entrance, the beacon pulse, the breathing glow and the travelling packets are element, colour and dash offset tracks sampled per frame. Remotion's `interpolateColors` rounding is reproduced so a border's colour matches frame for frame. The card's `backdrop-filter` is drawn as Chrome draws it: a copy of what lies behind it (the canvas colour and the edges that pass under it) clipped to its box and mirrored at the box's edges, blurred and cut to the rounded box. While the canvas is dimmed under a panel (opacity below 1) it is the card's backdrop root, so the copy then leaves out the colour under the canvas (P2.4d). A card that overlaps an earlier card blurs it too: each card is drawn by `drawCard` under an id prefix, and the earlier cards it overlaps are drawn into its backdrop copy (un-lifted, each with its own backdrop; the measured shapes are a card over one earlier card under any camera angle and a chain of three on a flat or top-down camera, every other cluster stays on Remotion). A later card lit alone over its resting earlier card is refused (`nodeGraphCanvasReasons`): it measured under the 0.995 bar. Seen through a CSS 3D camera angle (P2.3: `isometric`, `cinematic-tilt`, `low-angle`, `orbit`), the canvas also gets an `aideos.render/10` projection: the angle's perspective and transform functions (`cameraAngleView` of camera.ts) as a 4 x 4 per frame where it changes, with the edges grouped as one composited layer and each card as a layer drawn through its render surface, their bounds laid out as Chrome lays them out (a card's border box grown by its box shadows; the edges' `<svg>` box joined with each painted path's stroke bounds).
 * Inputs and outputs: a node-graph film, its timeline, a format, the text measurer and the frame clock -> the canvas SVG source, its element ids, element and colour tracks, the canvas opacity track, the camera keyframes and, for a camera angle, the projection with its layers.
 * Used by: backend/renderIr/emitStageArt.ts (the canvas of every node-graph film), backend/renderIr/emitSupport.ts (the support reasons).
 */

import { camAt, cameraAngleView, edgePath, nodeArrivals, shotAt, type CameraAngleStep, type TimedShot } from "../../src/dl/camera";
import { contrastRatio, relativeLuminance } from "../../src/dl/endCardLayout";
import { easeExpo, frames, MS } from "../../src/dl/motion";
import { stageCenterY } from "../../src/dl/fullScreenHeroLayout";
import type { Film, Shot } from "../../src/dl/schema";
import { accentAt, type BackgroundTheme } from "../../src/dl/tokens";
import { cssColor, linearKeyframes, snapBox } from "./irValues";
import type { ColorKeyframe, ColorTrack, Keyframe, Projection, ProjectionKeyframe } from "./schema";
import type { LineMetrics, MeasureRun } from "./emitTypes";

/** The theme tokens a node-graph canvas reads for light-theme cards and edges. */
type NodeGraphTheme = Pick<BackgroundTheme, "canvas" | "surface" | "ink" | "muted" | "hairline">;

/** What the canvas lowering needs from the emitter. */
export interface NodeGraphInput {
  film: Film;
  timeline: TimedShot[];
  width: number;
  height: number;
  fps: number;
  /** The film's accent, `#RRGGBB`. */
  accent: string;
  /** The theme's muted colour, `#RRGGBB` (the unlit label's start colour). */
  muted: string;
  /** The colour behind the graph, `#RRGGBB`: the theme's canvas colour under its texture when the texture is uniform (`canvasBehindGraph`), so behind a card's backdrop. */
  canvasColor: string;
  /** The active background theme, used to tell light themes from dark ones and derive readable light-theme colours. */
  theme: NodeGraphTheme;
  /** The story frame a film frame shows (the end card holds the story's last frame). */
  frozen: (f: number) => number;
  /** The whole picture's scale about the frame centre (a held shot's drift, the end card's slow push). */
  frameScale: (f: number) => number;
  /** The last frame of the film. */
  last: number;
  measure: (run: MeasureRun) => number;
  metrics: (font: string, size: number) => LineMetrics;
  /** The IR font id of a family at a weight. */
  fontId: (family: "sans" | "mono", weight: number) => string;
}

/** An element track as the IR carries it. */
interface ElementTrack {
  target: string;
  property: "opacity" | "scale" | "dashOffset";
  origin?: { x: number; y: number };
  keyframes: Keyframe[];
}

/** The lowered canvas: its SVG, element ids, tracks, the canvas opacity and the camera. */
export interface NodeGraphCanvas {
  svg: string;
  elementIds: string[];
  elementTracks: ElementTrack[];
  colorTracks: ColorTrack[];
  /** The canvas's own opacity (it dims under a panel). */
  opacity: Keyframe[];
  camera: { centerX: Keyframe[]; centerY: Keyframe[]; zoom: Keyframe[]; rotation: Keyframe[] };
  /** The CSS 3D camera angle (`/10`), when any shot is seen through one. */
  projection?: Projection;
}

/** A 4 x 4 matrix, column-major as CSS `matrix3d()` lists it. */
type Mat4 = number[];

/** The 4 x 4 identity. */
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** The product a * b of two column-major matrices (b applies to a point first). */
function mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

/** One CSS transform function as a column-major matrix, as the CSS Transforms spec defines it (rotations by the right-hand rule in CSS's y-down space). */
function stepMatrix(step: CameraAngleStep): Mat4 {
  if (step.fn === "translateY") return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, step.px, 0, 1];
  const a = (step.deg * Math.PI) / 180;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  if (step.fn === "rotateX") return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  if (step.fn === "rotateY") return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** A camera angle's transform functions as one matrix, applied left to right as a CSS transform list is. */
export function cameraAngleMatrix(steps: CameraAngleStep[]): Mat4 {
  return steps.reduce((m, step) => mul(m, stepMatrix(step)), IDENTITY);
}

/** How long a node takes to light or dim, as `CanvasGraph`'s `HOLD_MS`. */
const HOLD_MS = 700;
/** Blink draws a CSS border of 1 px or more at a whole number of pixels, rounded down, so the card's `1.5px` border is 1 px. */
const cssBorder = (width: number) => (width >= 1 ? Math.floor(width) : width);
/** The card's border width (as drawn) and padding, as `CanvasGraph`'s node style. */
const BORDER = cssBorder(1.5);
const PAD_X = 18;
const PAD_Y = 12;
const RADIUS = 14;
/** The card's `backdrop-filter: blur(12px)`: a Gaussian of deviation 12. */
const BACKDROP_BLUR = 12;
/** The families and weights Chrome draws the card text in: the chip asks for mono 600, which `tokens.ts` does not load, so the browser draws the nearest heavier face, 700. */
const CHIP = { family: "mono", weight: 700, size: 9, spacingEm: 0.12 } as const;
const LABEL = { family: "sans", weight: 600, size: 18, spacingEm: -0.015, lineHeight: 1.2 } as const;
const SUB = { family: "mono", weight: 500, size: 10.5, spacingEm: 0.08 } as const;

/** An RGBA colour with 0 to 255 channels and a 0 to 1 alpha. */
type Rgba = [number, number, number, number];

/** Parses `#RRGGBB`, `#RRGGBBAA` or `rgba()` into channels. */
function parseColor(css: string): Rgba {
  const hex = cssColor(css);
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [n(1), n(3), n(5), hex.length === 9 ? n(7) / 255 : 1];
}

/** Remotion's `interpolateColors` between two colours at `t` in [0, 1]: each channel mixed, red, green and blue rounded, alpha to 3 decimals. */
function mixColors(t: number, a: string, b: string): string {
  const [x, y] = [parseColor(a), parseColor(b)];
  const k = Math.max(0, Math.min(1, t));
  const c = x.map((v, i) => v + (y[i] - v) * k);
  return `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${Number(c[3].toFixed(3))})`;
}

/** Formats 0 to 255 RGB channels as `#RRGGBB`. */
function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0").toUpperCase();
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** Formats an opaque `#RRGGBB` at an alpha as CSS `rgba(...)`. */
function withAlpha(color: string, alpha: number): string {
  const [r, g, b] = parseColor(color);
  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}

/** Mixes two opaque colours into an opaque `#RRGGBB`. */
function mixRgbHex(t: number, a: string, b: string): string {
  const [x, y] = [parseColor(a), parseColor(b)];
  const k = Math.max(0, Math.min(1, t));
  return rgbToHex(x[0] + (y[0] - x[0]) * k, x[1] + (y[1] - x[1]) * k, x[2] + (y[2] - x[2]) * k);
}

/** Porter-Duff source-over of a CSS colour onto an opaque CSS background, returning opaque `#RRGGBB`. */
function compositeOver(fg: string, bg: string): string {
  const [fr, fgC, fb, fa] = parseColor(fg);
  const [br, bgC, bb] = parseColor(bg);
  return rgbToHex(fr * fa + br * (1 - fa), fgC * fa + bgC * (1 - fa), fb * fa + bb * (1 - fa));
}

/** Whether a theme's canvas is light (relative luminance above 0.5). Dark themes stay untouched and pixel-identical. */
function isLightCanvas(canvas: string): boolean {
  const [r, g, b] = parseColor(canvas);
  return relativeLuminance(r, g, b) > 0.5;
}

/** Minimum contrast ratio of `fg` across every opaque background in `bgs`. */
function minContrast(fg: string, bgs: string[]): number {
  return bgs.reduce((lo, bg) => Math.min(lo, contrastRatio(fg, bg)), Infinity);
}

/**
 * Nudges an opaque foreground colour minimally toward `anchor` (the theme's ink) until its WCAG contrast against every
 * background in `bgs` clears `minRatio`. Preserves the foreground hue when it already clears the bar.
 */
function ensureContrast(fg: string, bgs: string[], anchor: string, minRatio: number): string {
  const start = rgbToHex(...(parseColor(fg).slice(0, 3) as [number, number, number]));
  const end = rgbToHex(...(parseColor(anchor).slice(0, 3) as [number, number, number]));
  if (minContrast(start, bgs) >= minRatio) return start;
  if (minContrast(end, bgs) < minRatio) return end;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (minContrast(mixRgbHex(mid, start, end), bgs) >= minRatio) hi = mid;
    else lo = mid;
  }
  return mixRgbHex(hi, start, end);
}

/** The theme-derived palette for light-theme node graphs: every card text clears WCAG 4.5:1 in dimmed, idle and lit states. */
interface LightGraphPalette {
  edgeBaseRgb: string;
  edgeAccent: string;
  packetLive: string;
  accentBorder: string;
  shadowRest: string;
  shadowLive: string;
  bgDimFrom: string;
  bgDimTo: string;
  bgIdleFrom: string;
  bgIdleTo: string;
  bgLitFrom: string;
  bgLitTo: string;
  borderDim: string;
  borderIdle: string;
  chipFillDim: string;
  chipFillIdle: string;
  chipFillLit: string;
  chipBorderDim: string;
  chipBorderIdle: string;
  chipBorderLit: string;
  chipTextDim: string;
  chipTextIdle: string;
  chipTextLit: string;
  dotDim: string;
  dotIdle: string;
  labelDim: string;
  labelIdle: string;
  labelLit: string;
  subDim: string;
  subIdle: string;
  subLit: string;
}

/** Resolves a readable, theme-derived light-theme palette with WCAG >= 4.5:1 text contrast across dimmed, idle and lit states. */
function lightGraphPalette(theme: NodeGraphTheme, accent: string, canvasColor: string): LightGraphPalette {
  const [ir, ig, ib] = parseColor(theme.ink);
  const edgeBaseRgb = `rgb(${ir}, ${ig}, ${ib})`;
  const canvasBgs = [canvasColor, theme.canvas];
  // Card fills stay near-opaque on paper so dimmed, idle and lit cards read cleanly both over paper grain and over pure canvas.
  const bgDimFrom = withAlpha(mixRgbHex(0.04, theme.canvas, theme.ink), 0.94);
  const bgDimTo = withAlpha(mixRgbHex(0.07, theme.canvas, theme.ink), 0.96);
  const bgIdleFrom = withAlpha(theme.surface, 0.98);
  const bgIdleTo = withAlpha(mixRgbHex(0.03, theme.surface, theme.ink), 0.98);
  const bgLitFrom = withAlpha(mixRgbHex(0.11, theme.surface, accent), 0.98);
  const bgLitTo = withAlpha(mixRgbHex(0.04, theme.surface, accent), 0.98);

  const dimBgs = canvasBgs.flatMap((bg) => [compositeOver(bgDimFrom, bg), compositeOver(bgDimTo, bg)]);
  const idleBgs = canvasBgs.flatMap((bg) => [compositeOver(bgIdleFrom, bg), compositeOver(bgIdleTo, bg)]);
  const litBgs = canvasBgs.flatMap((bg) => [compositeOver(bgLitFrom, bg), compositeOver(bgLitTo, bg)]);

  const accentBorder = ensureContrast(accent, [...canvasBgs, theme.surface], theme.ink, 3.0);
  const edgeAccent = ensureContrast(accent, canvasBgs, theme.ink, 3.2);
  // Active link dashes: deep accent-tinted ink so they stand out clearly against pale paper and the active edge line.
  const packetLive = ensureContrast(mixRgbHex(0.45, accent, theme.ink), canvasBgs, theme.ink, 7.0);

  const chipFillDim = withAlpha(theme.ink, 0.05);
  const chipFillIdle = withAlpha(theme.ink, 0.06);
  const chipFillLit = accentAt(accent, 0.14);
  const chipDimBgs = dimBgs.map((bg) => compositeOver(chipFillDim, bg));
  const chipIdleBgs = idleBgs.map((bg) => compositeOver(chipFillIdle, bg));
  const chipLitBgs = litBgs.map((bg) => compositeOver(chipFillLit, bg));

  return {
    edgeBaseRgb,
    edgeAccent,
    packetLive,
    accentBorder,
    shadowRest: withAlpha(theme.ink, 0.10),
    shadowLive: withAlpha(theme.ink, 0.16),
    bgDimFrom,
    bgDimTo,
    bgIdleFrom,
    bgIdleTo,
    bgLitFrom,
    bgLitTo,
    borderDim: withAlpha(theme.ink, 0.16),
    borderIdle: withAlpha(theme.ink, 0.28),
    chipFillDim,
    chipFillIdle,
    chipFillLit,
    chipBorderDim: withAlpha(theme.ink, 0.12),
    chipBorderIdle: withAlpha(theme.ink, 0.16),
    chipBorderLit: accentAt(accentBorder, 0.36),
    chipTextDim: ensureContrast(theme.muted, chipDimBgs, theme.ink, 4.7),
    chipTextIdle: ensureContrast(theme.muted, chipIdleBgs, theme.ink, 5.0),
    chipTextLit: ensureContrast(accent, chipLitBgs, theme.ink, 5.0),
    dotDim: withAlpha(theme.ink, 0.22),
    dotIdle: withAlpha(theme.ink, 0.34),
    labelDim: ensureContrast(theme.muted, dimBgs, theme.ink, 5.0),
    labelIdle: ensureContrast(theme.ink, idleBgs, theme.ink, 4.7),
    labelLit: ensureContrast(theme.ink, litBgs, theme.ink, 4.7),
    subDim: ensureContrast(theme.muted, dimBgs, theme.ink, 4.7),
    subIdle: ensureContrast(theme.muted, idleBgs, theme.ink, 5.2),
    subLit: ensureContrast(mixRgbHex(0.28, theme.muted, theme.ink), litBgs, theme.ink, 5.6),
  };
}

/** Pre-measured word widths of a text block at its base font size, so scaled wrapping needs no extra measurer queries. */
interface MeasuredWords {
  words: string[];
  widths: number[];
  space: number;
}

/** Measures each word and the space once at base size, matching `wrap`'s exact measurer queries. */
function measureWords(text: string, measure: (s: string) => number): MeasuredWords {
  const words = text.split(/\s+/).filter(Boolean);
  const space = words.length > 1 ? measure(" ") : 0;
  return { words, widths: words.map((w) => measure(w)), space };
}

/** Wraps pre-measured words into lines no wider than `width` at `scale`, returning lines and widest line width. */
function wrapScaled(m: MeasuredWords, width: number, scale: number): { lines: string[]; maxWidth: number } {
  const lines: string[] = [];
  let line = "";
  let lineW = 0;
  let maxWidth = 0;
  const space = m.space * scale;
  m.words.forEach((w, i) => {
    const ww = m.widths[i] * scale;
    if (line && lineW + space + ww > width) {
      lines.push(line);
      maxWidth = Math.max(maxWidth, lineW);
      line = w;
      lineW = ww;
    } else {
      lineW = line ? lineW + space + ww : ww;
      line = line ? `${line} ${w}` : w;
    }
  });
  if (line) {
    lines.push(line);
    maxWidth = Math.max(maxWidth, lineW);
  }
  return { lines, maxWidth };
}

/** Scales line metrics linearly with font scale. */
function scaleMetrics(m: LineMetrics, scale: number): LineMetrics {
  return { baseline: m.baseline * scale, height: m.height * scale, ascent: m.ascent * scale, descent: m.descent * scale };
}

/** Fitted card typography and layout for light-theme cards so title, subtitle and chip stay inside the card box. */
interface FittedCardLayout {
  contentX: number;
  contentW: number;
  tops: number[];
  rowH: number;
  chipSize: number;
  chipPadX: number;
  chipPadY: number;
  chipW: number;
  chipH: number;
  chipM: LineMetrics;
  beaconSize: number;
  labelSize: number;
  labelLine: number;
  labelM: LineMetrics;
  labelLines: string[];
  subSize: number;
  subLine: number;
  subM: LineMetrics;
  subLines: string[];
}

/** Fits chip, label and optional subtitle inside `padBox` by scaling down proportionally only when natural sizes overflow. */
function fitLightCardLayout(
  padBox: { x: number; y: number; w: number; h: number },
  chipBaseW: number,
  chipBaseM: LineMetrics,
  labelWords: MeasuredWords,
  labelBaseM: LineMetrics,
  subWords: MeasuredWords | null,
  subBaseM: LineMetrics | null,
): FittedCardLayout {
  const layoutAt = (scale: number): { layout: FittedCardLayout; fits: boolean } => {
    const padX = scale >= 0.99 ? PAD_X : Math.max(8, Math.round(PAD_X * (0.62 + 0.38 * scale)));
    const padY = scale >= 0.99 ? PAD_Y : Math.max(4, Math.min(PAD_Y, Math.round(padBox.h * 0.10)));
    const contentX = padBox.x + padX;
    const contentY = padBox.y + padY;
    const contentW = Math.max(1, padBox.w - 2 * padX);
    const contentH = Math.max(1, padBox.h - 2 * padY);

    const chipSize = Math.max(6, Number((CHIP.size * scale).toFixed(2)));
    const chipScale = chipSize / CHIP.size;
    const chipPadX = Math.max(4, Number((8 * chipScale).toFixed(2)));
    const chipPadY = Math.max(1, Number((2 * chipScale).toFixed(2)));
    const chipM = scaleMetrics(chipBaseM, chipScale);
    const chipH = chipM.height + 2 * chipPadY + 2 * 1;
    const chipW = chipBaseW * chipScale + 2 * chipPadX + 2 * 1;
    const beaconSize = Math.max(6, Math.round(10 * Math.min(1, scale + 0.12)));
    const rowH = Math.max(chipH, beaconSize);

    const labelSize = Number((LABEL.size * scale).toFixed(2));
    const labelScale = labelSize / LABEL.size;
    const labelM = scaleMetrics(labelBaseM, labelScale);
    const labelLine = LABEL.lineHeight * labelSize;
    const wrappedLabel = wrapScaled(labelWords, contentW, labelScale);

    const subSize = Number((SUB.size * scale).toFixed(2));
    const subScale = subSize / SUB.size;
    const subM = subBaseM ? scaleMetrics(subBaseM, subScale) : { baseline: 0, height: 0, ascent: 0, descent: 0 };
    const subLine = subBaseM ? Math.max(subM.height, subSize * 1.25) : 0;
    const wrappedSub = subWords ? wrapScaled(subWords, contentW, subScale) : { lines: [], maxWidth: 0 };

    const items = [rowH, wrappedLabel.lines.length * labelLine, ...(wrappedSub.lines.length ? [wrappedSub.lines.length * subLine] : [])];
    const itemsH = items.reduce((s, h) => s + h, 0);
    const minGap = items.length > 1 ? Math.max(2, 3 * scale) : 0;
    const free = contentH - itemsH;
    const gap = free > 0 && items.length > 1 ? free / (items.length - 1) : 0;
    const tops: number[] = [];
    items.reduce((y, h) => (tops.push(y), y + h + gap), contentY);

    // Check both line-box height and the last line's actual glyph descent so text stays comfortably inside the border.
    const lastIsSub = wrappedSub.lines.length > 0;
    const lastTop = lastIsSub ? tops[2] : tops[1];
    const lastLines = lastIsSub ? wrappedSub.lines.length : wrappedLabel.lines.length;
    const lastLineH = lastIsSub ? subLine : labelLine;
    const lastM = lastIsSub ? subM : labelM;
    const lastBase = Math.round(lastTop + (lastLines - 1) * lastLineH + baselineIn(lastM, lastLineH));
    const lastBottom = lastBase + Math.ceil(lastM.descent);
    const maxBottom = padBox.y + padBox.h - Math.max(3, Math.floor(padY * 0.6));

    const fitsW = chipW + beaconSize + 6 <= contentW && wrappedLabel.maxWidth <= contentW + 0.5 && wrappedSub.maxWidth <= contentW + 0.5;
    const fitsH = itemsH + minGap * (items.length - 1) <= contentH && lastBottom <= maxBottom;

    return {
      fits: fitsW && fitsH,
      layout: {
        contentX, contentW, tops, rowH,
        chipSize, chipPadX, chipPadY, chipW, chipH, chipM, beaconSize,
        labelSize, labelLine, labelM, labelLines: wrappedLabel.lines,
        subSize, subLine, subM, subLines: wrappedSub.lines,
      },
    };
  };

  let best = layoutAt(0.36).layout;
  for (let step = 100; step >= 36; step -= 2) {
    const attempt = layoutAt(step / 100);
    if (attempt.fits) return attempt.layout;
    best = attempt.layout;
  }
  return best;
}

/** Whether a shot looks at a node (CanvasGraph's `looksAt`). */
function looksAt(shot: Shot, id: string): boolean {
  return shot.look !== "all" && (Array.isArray(shot.look) ? shot.look.includes(id) : shot.look === id);
}

/** Per-frame colours as hold keyframes at every change (exact at every frame). */
function colorKeyframes(value: (f: number) => string, last: number): ColorKeyframe[] {
  const keys: ColorKeyframe[] = [];
  let previous = "";
  for (let f = 0; f <= last; f++) {
    const c = cssColor(value(f));
    if (c !== previous) keys.push({ frame: f, color: c });
    previous = c;
  }
  return keys.map((k, i) => (i < keys.length - 1 ? { ...k, ease: "hold" as const } : k));
}

/** Escapes text for an SVG text node or attribute. */
function xml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Rounds a coordinate for the SVG source (a thousandth of a canvas unit). */
export function n(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

/** The SVG family name of a family key. */
function familyName(family: "sans" | "mono"): string {
  return family === "sans" ? "Geist" : "JetBrains Mono";
}

/** Breaks text into lines no wider than `width` at spaces, greedily, as a CSS block does (a word wider than the line overflows it). Each word and the space are measured on their own, so the runs asked for never depend on where lines break. */
function wrap(text: string, width: number, measure: (s: string) => number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const space = words.length > 1 ? measure(" ") : 0;
  const widths = words.map((w) => measure(w));
  const lines: string[] = [];
  let line = "";
  let lineW = 0;
  words.forEach((w, i) => {
    if (line && lineW + space + widths[i] > width) {
      lines.push(line);
      line = w;
      lineW = widths[i];
    } else {
      lineW = line ? lineW + space + widths[i] : widths[i];
      line = line ? `${line} ${w}` : w;
    }
  });
  if (line) lines.push(line);
  return lines;
}

/** The baseline of a line box of height `lineHeight` below its top, placed as Blink places it (rounded ascent and descent, half the leading above, rounded down). */
function baselineIn(m: LineMetrics, lineHeight: number): number {
  const ascent = Math.round(m.ascent);
  const descent = Math.round(m.descent);
  return ascent + Math.floor((lineHeight - (ascent + descent)) / 2);
}

/** An SVG filter of one outer CSS box shadow on the element's own shape: blurred, offset, coloured and cut out of the shape. */
export function outerShadowFilter(id: string, box: { x: number; y: number; w: number; h: number }, dx: number, dy: number, blur: number, color: string): string {
  const [r, g, b, a] = parseColor(color);
  const sigma = blur / 2;
  const pad = 4 * sigma + 2;
  return `<filter id="${id}" filterUnits="userSpaceOnUse" x="${n(box.x - pad + Math.min(0, dx))}" y="${n(box.y - pad + Math.min(0, dy))}" width="${n(box.w + 2 * pad + Math.abs(dx))}" height="${n(box.h + 2 * pad + Math.abs(dy))}" color-interpolation-filters="sRGB">`
    + `<feGaussianBlur in="SourceAlpha" stdDeviation="${n(sigma)}" result="b"/><feOffset in="b" dx="${n(dx)}" dy="${n(dy)}" result="o"/>`
    + `<feFlood flood-color="rgb(${r}, ${g}, ${b})" flood-opacity="${n(a)}" result="f"/><feComposite in="f" in2="o" operator="in" result="s"/>`
    + `<feComposite in="s" in2="SourceAlpha" operator="out"/></filter>`;
}

/** An SVG filter of one inset CSS box shadow inside the element's own shape (the padding box). */
function insetShadowFilter(id: string, box: { x: number; y: number; w: number; h: number }, dx: number, dy: number, blur: number, color: string): string {
  const [r, g, b, a] = parseColor(color);
  return `<filter id="${id}" filterUnits="userSpaceOnUse" x="${n(box.x - 1)}" y="${n(box.y - 1)}" width="${n(box.w + 2)}" height="${n(box.h + 2)}" color-interpolation-filters="sRGB">`
    + `<feOffset in="SourceAlpha" dx="${n(dx)}" dy="${n(dy)}" result="o"/><feGaussianBlur in="o" stdDeviation="${n(blur / 2)}" result="b"/>`
    + `<feFlood flood-color="rgb(${r}, ${g}, ${b})" flood-opacity="${n(a)}" result="f"/><feComposite in="f" in2="b" operator="out" result="s"/>`
    + `<feComposite in="s" in2="SourceAlpha" operator="in"/></filter>`;
}

/** The points a CSS `linear-gradient(<angle>deg, ...)` runs between on a box (the gradient line through the centre, long enough to reach the corners). */
function cssGradientLine(box: { x: number; y: number; w: number; h: number }, degrees: number): { x1: number; y1: number; x2: number; y2: number } {
  const a = (degrees * Math.PI) / 180;
  const dir = { x: Math.sin(a), y: -Math.cos(a) };
  const half = (Math.abs(box.w * Math.sin(a)) + Math.abs(box.h * Math.cos(a))) / 2;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return { x1: cx - dir.x * half, y1: cy - dir.y * half, x2: cx + dir.x * half, y2: cy + dir.y * half };
}

/** A stop of an SVG gradient from a CSS colour. */
function stop(offset: number, css: string): string {
  const [r, g, b, a] = parseColor(css);
  return `<stop offset="${offset}" stop-color="rgb(${r}, ${g}, ${b})" stop-opacity="${n(a)}"/>`;
}

/** Lowers the node-graph canvas of a flat-camera film into an SVG asset and its tracks. */
export function emitNodeGraphCanvas(input: NodeGraphInput): NodeGraphCanvas {
  const { film, timeline, fps, accent, frozen, last } = input;
  const isLight = isLightCanvas(input.theme.canvas);
  const light = isLight ? lightGraphPalette(input.theme, accent, input.canvasColor) : null;
  const nodes = film.canvas.nodes;
  const arrivals = nodeArrivals(film, timeline);
  const holdFrames = frames(HOLD_MS, fps);
  const defs: string[] = [];
  const body: string[] = [];
  const ids: string[] = [];
  const elementTracks: ElementTrack[] = [];
  const colorTracks: ColorTrack[] = [];
  const id = (v: string) => (ids.push(v), v);
  const opacityTrack = (target: string, value: (f: number) => number) => elementTracks.push({ target, property: "opacity", keyframes: linearKeyframes((f) => value(frozen(f)), 0, last) });
  const colorTrack = (target: string, property: "fill" | "stroke", value: (f: number) => string) => colorTracks.push({ target, property, keyframes: colorKeyframes((f) => value(frozen(f)), last) });
  // The canvas dims under a panel (Film.tsx `canvasOpacity`), read at a story frame.
  const canvasOpacityAt = (f: number) => {
    const current = shotAt(timeline, f);
    const panelOpen = current.shot.stage === "none" ? 0 : Math.max(0, Math.min(1, easeExpo((f - current.from) / frames(MS.move, fps))));
    return current.shot.stage === "frame" ? 1 - 0.97 * panelOpen : 1 - 0.72 * panelOpen;
  };

  // The camera angle (CanvasGraph's `perspective` on the frame-sized outer div, about its centre, and the angle's transform
  // functions after the camera's translate and scale on the inner one, rotating about the canvas origin): one keyframe per
  // frame where it changes, linear between consecutive frames of one angle (the orbit turns every frame) and held across a
  // cut. Seen through one, Chrome composites the edges' SVG and each card as layers of their own (the layers at the end).
  const projection = projectionKeyframes((g) => {
    const f = frozen(g);
    const shot = shotAt(timeline, f).shot;
    const angle = shot.cameraAngle || film.theme?.cameraAngle || "flat";
    return { angle, ...cameraAngleView(angle, f) };
  }, last);

  // Activeness and arrival of a node at a story frame (CanvasGraph's `useActiveness` and the entrance).
  const activeness = (nodeId: string, f: number): number => {
    const current = shotAt(timeline, f);
    const previous = current.index > 0 ? timeline[current.index - 1] : null;
    const now = looksAt(current.shot, nodeId);
    const before = previous ? looksAt(previous.shot, nodeId) : false;
    const p = easeExpo((f - current.from) / holdFrames);
    if (now) return before ? 1 : p;
    return before ? 1 - p : 0;
  };
  const arrivedAt = (nodeId: string, f: number) => easeExpo((f - (arrivals.get(nodeId) ?? Infinity) - frames(MS.stagger, fps)) / frames(MS.enter, fps));
  const live = (nodeId: string, f: number) => activeness(nodeId, f) > 0.4;

  // Edges (CanvasGraph's `Edges`): drawn first, under every card.
  defs.push(`<filter id="neonGlow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4" result="blur1"/><feGaussianBlur stdDeviation="8" result="blur2"/><feMerge><feMergeNode in="blur2"/><feMergeNode in="blur1"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`);
  const activeEdgeStart = light ? light.edgeAccent : accent;
  const activeEdgeEnd = light ? accentAt(light.edgeAccent, 0.65) : accentAt(accent, 0.45);
  defs.push(`<linearGradient id="activeEdgeGrad" x1="0%" y1="0%" x2="100%" y2="100%">${stop(0, activeEdgeStart)}${stop(1, activeEdgeEnd)}</linearGradient>`);
  const byId = new Map(nodes.map((nd) => [nd.id, nd]));
  // One edge's paths, with their tracks, under an id prefix: drawn once on the canvas and again inside the backdrop of
  // every card it passes behind.
  interface EdgeDraw { box: { x0: number; y0: number; x1: number; y1: number }; draw: (prefix: string) => string }
  const edgeDraws: EdgeDraw[] = [];
  const edgeBody: string[] = [];
  film.canvas.edges.forEach((edge, i) => {
    const a = byId.get(edge.from);
    const b = byId.get(edge.to);
    if (!a || !b) return;
    const d = edgePath(a, b);
    const dash = edge.dashed ? ` stroke-dasharray="6 6"` : "";
    const arrival = arrivals.get(edge.to) ?? Infinity;
    const seen = (f: number) => Number.isFinite(arrival) && f >= arrival;
    const isLive = (f: number) => looksAt(shotAt(timeline, f).shot, edge.to);
    const draw = (prefix: string): string => {
      const e = `${prefix}edge-${i}`;
      const out: string[] = [];
      if (light) {
        out.push(`<path id="${id(`${e}-base`)}" d="${d}" fill="none" stroke="${light.edgeBaseRgb}" stroke-opacity="0.14" stroke-width="2"${dash}/>`);
        opacityTrack(`${e}-base`, (f) => (seen(f) ? 1 : 0.35));
        out.push(`<path id="${id(`${e}-glow`)}" d="${d}" fill="none" stroke="${light.edgeAccent}" stroke-width="5" filter="url(#neonGlow)"${dash}/>`);
        opacityTrack(`${e}-glow`, (f) => (isLive(f) ? 0.22 : 0));
        out.push(`<path id="${id(`${e}-off`)}" d="${d}" fill="none" stroke="${light.edgeBaseRgb}" stroke-opacity="0.34" stroke-width="1.5"${dash}/>`);
        opacityTrack(`${e}-off`, (f) => (isLive(f) ? 0 : seen(f) ? 1 : 0.35));
        out.push(`<path id="${id(`${e}-live`)}" d="${d}" fill="none" stroke="url(#activeEdgeGrad)" stroke-width="2.5"${dash}/>`);
        opacityTrack(`${e}-live`, (f) => (isLive(f) ? (seen(f) ? 1 : 0.35) : 0));
        for (const [suffix, stroke, width, alpha, on] of [["pk-off", light.edgeAccent, 2, 0.55, false], ["pk-live", light.packetLive, 3, 0.95, true]] as const) {
          out.push(`<path id="${id(`${e}-${suffix}`)}" d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-dasharray="6 28"/>`);
          opacityTrack(`${e}-${suffix}`, (f) => (seen(f) && isLive(f) === on ? alpha : 0));
          elementTracks.push({ target: `${e}-${suffix}`, property: "dashOffset", keyframes: linearKeyframes((f) => -frozen(f) * 3.5, 0, last) });
        }
      } else {
        out.push(`<path id="${id(`${e}-base`)}" d="${d}" fill="none" stroke="rgb(255, 255, 255)" stroke-opacity="0.09" stroke-width="2"${dash}/>`);
        opacityTrack(`${e}-base`, (f) => (seen(f) ? 1 : 0.15));
        out.push(`<path id="${id(`${e}-glow`)}" d="${d}" fill="none" stroke="${accent}" stroke-width="5" filter="url(#neonGlow)"${dash}/>`);
        opacityTrack(`${e}-glow`, (f) => (isLive(f) ? 0.45 : 0));
        // The crisp path: its pathLength and dash offset draw nothing without a dash array, so a solid edge is always whole.
        out.push(`<path id="${id(`${e}-off`)}" d="${d}" fill="none" stroke="rgb(255, 255, 255)" stroke-opacity="0.22" stroke-width="1.5"${dash}/>`);
        opacityTrack(`${e}-off`, (f) => (isLive(f) ? 0 : seen(f) ? 1 : 0.18));
        out.push(`<path id="${id(`${e}-live`)}" d="${d}" fill="none" stroke="url(#activeEdgeGrad)" stroke-width="2.5"${dash}/>`);
        opacityTrack(`${e}-live`, (f) => (isLive(f) ? (seen(f) ? 1 : 0.18) : 0));
        // The travelling packets, once the edge is seen.
        for (const [suffix, stroke, width, alpha, on] of [["pk-off", accent, 2, 0.4, false], ["pk-live", "#FFFFFF", 3, 0.95, true]] as const) {
          out.push(`<path id="${id(`${e}-${suffix}`)}" d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-dasharray="6 28"/>`);
          opacityTrack(`${e}-${suffix}`, (f) => (seen(f) && isLive(f) === on ? alpha : 0));
          elementTracks.push({ target: `${e}-${suffix}`, property: "dashOffset", keyframes: linearKeyframes((f) => -frozen(f) * 3.5, 0, last) });
        }
      }
      return out.join("");
    };
    // The path's control points bound it; its glow reaches three deviations (8) beyond.
    const coords = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    const xs = coords.filter((_, j) => j % 2 === 0);
    const ys = coords.filter((_, j) => j % 2 === 1);
    const reach = 3 * 8 + 5;
    edgeDraws.push({ box: { x0: Math.min(...xs) - reach, y0: Math.min(...ys) - reach, x1: Math.max(...xs) + reach, y1: Math.max(...ys) + reach }, draw });
    edgeBody.push(draw(""));
  });
  // Seen through a camera angle the edges' SVG is one composited layer in Chrome, so its paths are grouped as one element.
  if (projection) body.push(`<g id="${id("edges")}">${edgeBody.join("")}</g>`);
  else body.push(...edgeBody);

  // Cards (CanvasGraph's `Node`), in canvas order.
  /** Draws one card (CanvasGraph's `Node`) with its tracks under an id prefix: on the canvas (no prefix), or as a copy inside the backdrop of a later card it lies under. */
  const drawCard = (index: number, prefix: string): string => {
    const node = nodes[index];
    // Only the card's own drawing defines the filters, clips and gradients; a copy of it inside a later card's backdrop shares them.
    const own = prefix === "";
    const k = `node-${index}`;
    const p = `${prefix}${k}`;
    const box = { x: node.x, y: node.y, w: node.w, h: node.h };
    const padBox = { x: box.x + BORDER, y: box.y + BORDER, w: box.w - 2 * BORDER, h: box.h - 2 * BORDER };
    const rect = (b: typeof box, r: number) => `x="${n(b.x)}" y="${n(b.y)}" width="${n(b.w)}" height="${n(b.h)}" rx="${n(r)}"`;
    const centre = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    const parts: string[] = [];

    // Shadows, the bottom of the list first: the live glow under the live drop shadow; the resting drop shadow.
    if (light) {
      if (own) defs.push(outerShadowFilter(`${k}-glow-f`, box, 0, 0, 22, light.accentBorder));
      parts.push(`<rect id="${id(`${p}-glow`)}" ${rect(box, RADIUS)} fill="#000000" filter="url(#${k}-glow-f)" opacity="0.24"/>`);
      opacityTrack(`${p}-glow`, (f) => (live(node.id, f) ? 0.24 * (0.5 + 0.5 * Math.sin((f / fps) * 3.0)) : 0));
      if (own) defs.push(outerShadowFilter(`${k}-shadow-live-f`, box, 0, 12, 28, light.shadowLive));
      parts.push(`<rect id="${id(`${p}-shadow-live`)}" ${rect(box, RADIUS)} fill="#000000" filter="url(#${k}-shadow-live-f)"/>`);
      opacityTrack(`${p}-shadow-live`, (f) => (live(node.id, f) ? 1 : 0));
      if (own) defs.push(outerShadowFilter(`${k}-shadow-f`, box, 0, 6, 18, light.shadowRest));
      parts.push(`<rect id="${id(`${p}-shadow`)}" ${rect(box, RADIUS)} fill="#000000" filter="url(#${k}-shadow-f)"/>`);
      opacityTrack(`${p}-shadow`, (f) => (live(node.id, f) ? 0 : 0.3 + 0.7 * Math.max(0, Math.min(1, arrivedAt(node.id, f)))));
    } else {
      if (own) defs.push(outerShadowFilter(`${k}-glow-f`, box, 0, 0, 28, accent));
      parts.push(`<rect id="${id(`${p}-glow`)}" ${rect(box, RADIUS)} fill="#000000" filter="url(#${k}-glow-f)" opacity="0.35"/>`);
      opacityTrack(`${p}-glow`, (f) => (live(node.id, f) ? 0.35 * (0.5 + 0.5 * Math.sin((f / fps) * 3.0)) : 0));
      if (own) defs.push(outerShadowFilter(`${k}-shadow-live-f`, box, 0, 16, 40, "rgba(0, 0, 0, 0.6)"));
      parts.push(`<rect id="${id(`${p}-shadow-live`)}" ${rect(box, RADIUS)} fill="#000000" filter="url(#${k}-shadow-live-f)"/>`);
      opacityTrack(`${p}-shadow-live`, (f) => (live(node.id, f) ? 1 : 0));
      if (own) defs.push(outerShadowFilter(`${k}-shadow-f`, box, 0, 8, 24, "rgba(0, 0, 0, 0.4)"));
      parts.push(`<rect id="${id(`${p}-shadow`)}" ${rect(box, RADIUS)} fill="#000000" filter="url(#${k}-shadow-f)"/>`);
      opacityTrack(`${p}-shadow`, (f) => (live(node.id, f) ? 0 : 1));
    }

    // The backdrop (`backdrop-filter: blur(12px)`): what lies behind the card, blurred and cut to its box. Chrome blurs only
    // what is inside the card's border box, with mirrored edges (light just outside the box never reaches it, and the box's
    // edge does not darken), so the copy is the content clipped to the box plus its mirror images across each edge and
    // corner, blurred, then cut to the rounded box. Behind a card on this canvas is the canvas colour and any edge passing
    // under it; a card no edge reaches needs none (blurring a flat colour changes nothing). While the canvas is dimmed (its
    // opacity below 1), its layer is the card's backdrop root (CSS Filter Effects 2), so the backdrop holds only what the canvas
    // itself painted before the card, the edges, and not the colour under the canvas: the copy's flat base is hidden then, and
    // the edge under the card shows through around its blurred copy (measured under an anchored panel, P2.4d).
    const reach = 3 * BACKDROP_BLUR;
    const behind = edgeDraws.filter((e) => e.box.x0 < box.x + box.w && e.box.x1 > box.x && e.box.y0 < box.y + box.h && e.box.y1 > box.y);
    // The earlier cards that overlap this one (Chrome paints them before this card, so its backdrop blurs them too), each with
    // the box its whole drawing covers (its lifted border box and its shadows).
    const behindCards = nodes.slice(0, index).flatMap((other, j) => {
      if (!liftedBoxesOverlap(other, node)) return [];
      const a = liftedBox(other);
      const o = shadowOutsets([{ dx: 0, dy: 16, blur: 40 }, { dx: 0, dy: 0, blur: 28 }]);
      return [{ index: j, box: { x0: a.x0 - o.left, y0: a.y0 - o.top, x1: a.x1 + o.right, y1: a.y1 + o.bottom } }];
    });
    if (behind.length || behindCards.length) {
      const region = { x0: box.x - reach, y0: box.y - reach, x1: box.x + box.w + reach, y1: box.y + box.h + reach };
      if (own) defs.push(`<clipPath id="${k}-clip"><rect ${rect(box, RADIUS)}/></clipPath>`);
      if (own) defs.push(`<clipPath id="${k}-bd-box"><rect x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}"/></clipPath>`);
      if (own) defs.push(`<filter id="${k}-backdrop-f" filterUnits="userSpaceOnUse" x="${n(region.x0)}" y="${n(region.y0)}" width="${n(region.x1 - region.x0)}" height="${n(region.y1 - region.y0)}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${BACKDROP_BLUR}"/></filter>`);
      // What lies behind the card is not lifted with it: Chrome blurs the canvas as it is, and the card's clip and mirrors alone follow the lift, so the copy is un-scaled about the card's centre.
      const unlift = (prefix2: string) => elementTracks.push({ target: `${prefix2}unlift`, property: "scale", origin: centre, keyframes: linearKeyframes((f) => (live(node.id, frozen(f)) ? 1 / 1.02 : 1), 0, last) });
      const inBox = (prefix2: string, edges: EdgeDraw[], cards: typeof behindCards) => (unlift(prefix2), opacityTrack(`${prefix2}base`, (f) => (canvasOpacityAt(f) < 1 ? 0 : 1)), `<g clip-path="url(#${k}-bd-box)"><rect id="${id(`${prefix2}base`)}" x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}" fill="${input.canvasColor}"/><g id="${id(`${prefix2}unlift`)}">${edges.map((e) => e.draw(prefix2)).join("")}${cards.map((c) => drawCard(c.index, prefix2)).join("")}</g></g>`);
      // A mirror copy only reaches the filter region from the band of the box next to its reflecting edge (`reach` wide, the whole side on a kept axis); content deeper inside mirrors beyond the region and is cropped, so keeping only the edges and cards in that band is exact.
      const band = (s: number, lo: number, size: number): [number, number] => (s < 0 ? [lo, lo + reach] : s > 0 ? [lo + size - reach, lo + size] : [lo, lo + size]);
      // A reflection across the left or right edge (sx -1 or 1) and the top or bottom edge (sy -1 or 1); 0 keeps the axis.
      const mirror = (sx: number, sy: number) => {
        const ex = sx < 0 ? box.x : box.x + box.w;
        const ey = sy < 0 ? box.y : box.y + box.h;
        return `matrix(${sx ? -1 : 1} 0 0 ${sy ? -1 : 1} ${n(sx ? 2 * ex : 0)} ${n(sy ? 2 * ey : 0)})`;
      };
      const copies = [inBox(`${p}-bd-`, behind, behindCards)];
      for (const [sx, sy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        const [bx0, bx1] = band(sx, box.x, box.w);
        const [by0, by1] = band(sy, box.y, box.h);
        const reaches = (b: { x0: number; y0: number; x1: number; y1: number }) => b.x0 < bx1 && b.x1 > bx0 && b.y0 < by1 && b.y1 > by0;
        copies.push(`<g transform="${mirror(sx, sy)}">${inBox(`${p}-bd${sx + 1}${sy + 1}-`, behind.filter((e) => reaches(e.box)), behindCards.filter((c) => reaches(c.box)))}</g>`);
      }
      parts.push(`<g clip-path="url(#${k}-clip)"><g filter="url(#${k}-backdrop-f)">${copies.join("")}</g></g>`);
    }

    // The background, its 145 degree gradient: resting (and dimmed on light themes) and lit.
    const line = cssGradientLine(box, 145);
    const grad = (gid: string, from: string, to: string) => `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${n(line.x1)}" y1="${n(line.y1)}" x2="${n(line.x2)}" y2="${n(line.y2)}">${stop(0, from)}${stop(1, to)}</linearGradient>`;
    if (light) {
      if (own) defs.push(grad(`${k}-bg-dim-g`, light.bgDimFrom, light.bgDimTo));
      if (own) defs.push(grad(`${k}-bg-g`, light.bgIdleFrom, light.bgIdleTo));
      if (own) defs.push(grad(`${k}-bg-live-g`, light.bgLitFrom, light.bgLitTo));
      parts.push(`<rect id="${id(`${p}-bg-dim`)}" ${rect(box, RADIUS)} fill="url(#${k}-bg-dim-g)"/>`);
      opacityTrack(`${p}-bg-dim`, (f) => (live(node.id, f) ? 0 : 1 - Math.max(0, Math.min(1, arrivedAt(node.id, f)))));
      parts.push(`<rect id="${id(`${p}-bg`)}" ${rect(box, RADIUS)} fill="url(#${k}-bg-g)"/>`);
      opacityTrack(`${p}-bg`, (f) => (live(node.id, f) ? 0 : Math.max(0, Math.min(1, arrivedAt(node.id, f)))));
      parts.push(`<rect id="${id(`${p}-bg-live`)}" ${rect(box, RADIUS)} fill="url(#${k}-bg-live-g)"/>`);
      opacityTrack(`${p}-bg-live`, (f) => (live(node.id, f) ? 1 : 0));

      // The inset top highlight, inside the padding box: resting and lit.
      for (const [suffix, color, on] of [["inset", "rgba(255, 255, 255, 0.7)", false], ["inset-live", "rgba(255, 255, 255, 0.9)", true]] as const) {
        if (own) defs.push(insetShadowFilter(`${k}-${suffix}-f`, padBox, 0, 1, 1, color));
        parts.push(`<rect id="${id(`${p}-${suffix}`)}" ${rect(padBox, RADIUS - BORDER)} fill="#000000" filter="url(#${k}-${suffix}-f)"/>`);
        opacityTrack(`${p}-${suffix}`, (f) => (live(node.id, f) === on ? 1 : 0));
      }

      // The border, centred on its own band so its outer and inner corners are CSS's.
      const borderBox = { x: box.x + BORDER / 2, y: box.y + BORDER / 2, w: box.w - BORDER, h: box.h - BORDER };
      parts.push(`<rect id="${id(`${p}-border`)}" ${rect(borderBox, RADIUS - BORDER / 2)} fill="none" stroke="${light.accentBorder}" stroke-width="${BORDER}"/>`);
      colorTrack(`${p}-border`, "stroke", (f) => mixColors(activeness(node.id, f), mixColors(arrivedAt(node.id, f), light.borderDim, light.borderIdle), light.accentBorder));

      // Measure at base sizes (matching Pass 1 queries), then fit the chip, label and subtitle inside `padBox`.
      const font = (t: { family: "sans" | "mono"; weight: number }) => input.fontId(t.family, t.weight);
      const measure = (t: typeof CHIP | typeof SUB | typeof LABEL, text: string) => input.measure({ text, font: font(t), size: t.size, letterSpacing: t.spacingEm * t.size });
      const chipMBase = input.metrics(font(CHIP), CHIP.size);
      const chipText = `${String(index + 1).padStart(2, "0")} / ${String(nodes.length).padStart(2, "0")}`.toUpperCase();
      const chipBaseW = measure(CHIP, chipText);
      const labelMBase = input.metrics(font(LABEL), LABEL.size);
      const labelWords = measureWords(node.label, (s) => measure(LABEL, s));
      const subMBase = input.metrics(font(SUB), SUB.size);
      const subText = node.sub ? node.sub.toUpperCase() : "";
      const subWords = node.sub ? measureWords(subText, (s) => measure(SUB, s)) : null;
      const fit = fitLightCardLayout(padBox, chipBaseW, chipMBase, labelWords, labelMBase, subWords, node.sub ? subMBase : null);

      if (own) defs.push(`<clipPath id="${k}-pad-clip"><rect ${rect(padBox, Math.max(0, RADIUS - BORDER))}/></clipPath>`);
      const contentParts: string[] = [];

      // The tag chip and the beacon, centred in the tag row.
      const chipBox = snapBox(fit.contentX, fit.tops[0] + (fit.rowH - fit.chipH) / 2, fit.chipW, fit.chipH);
      contentParts.push(`<rect id="${id(`${p}-chip`)}" ${rect(chipBox, Math.min(6, fit.chipH / 2))} fill="${light.chipFillIdle}" fill-opacity="1"/>`);
      colorTrack(`${p}-chip`, "fill", (f) => (live(node.id, f) ? light.chipFillLit : mixColors(arrivedAt(node.id, f), light.chipFillDim, light.chipFillIdle)));
      const chipBorder = { x: chipBox.x + 0.5, y: chipBox.y + 0.5, w: chipBox.w - 1, h: chipBox.h - 1 };
      contentParts.push(`<rect id="${id(`${p}-chip-border`)}" ${rect(chipBorder, Math.min(5.5, (fit.chipH - 1) / 2))} fill="none" stroke="${light.chipBorderIdle}" stroke-width="1"/>`);
      colorTrack(`${p}-chip-border`, "stroke", (f) => (live(node.id, f) ? light.chipBorderLit : mixColors(arrivedAt(node.id, f), light.chipBorderDim, light.chipBorderIdle)));
      contentParts.push(`<text id="${id(`${p}-chip-text`)}" x="${n(chipBox.x + 1 + fit.chipPadX)}" y="${n(Math.round(chipBox.y + 1 + fit.chipPadY + baselineIn(fit.chipM, fit.chipM.height)))}" font-family="${familyName(CHIP.family)}" font-size="${n(fit.chipSize)}" font-weight="${CHIP.weight}" letter-spacing="${n(CHIP.spacingEm * fit.chipSize)}" fill="${light.chipTextIdle}">${xml(chipText)}</text>`);
      colorTrack(`${p}-chip-text`, "fill", (f) => (live(node.id, f) ? light.chipTextLit : mixColors(arrivedAt(node.id, f), light.chipTextDim, light.chipTextIdle)));
      const beaconR = fit.beaconSize / 2;
      const dotR = Math.max(2, Number((3 * (fit.beaconSize / 10)).toFixed(2)));
      const beacon = { x: fit.contentX + fit.contentW - fit.beaconSize, y: fit.tops[0] + (fit.rowH - fit.beaconSize) / 2 };
      const bc = { x: beacon.x + beaconR, y: beacon.y + beaconR };
      const ring = cssBorder(1.5);
      contentParts.push(`<circle id="${id(`${p}-pulse`)}" cx="${n(bc.x)}" cy="${n(bc.y)}" r="${n(beaconR - ring / 2)}" fill="none" stroke="${light.accentBorder}" stroke-width="${ring}"/>`);
      opacityTrack(`${p}-pulse`, (f) => (live(node.id, f) ? Math.max(0, 1 - (f % 30) / 30) : 0));
      elementTracks.push({ target: `${p}-pulse`, property: "scale", origin: bc, keyframes: linearKeyframes((f) => 1 + 0.8 * ((frozen(f) % 30) / 30), 0, last) });
      if (own) defs.push(outerShadowFilter(`${k}-dot-glow-f`, { x: bc.x - dotR, y: bc.y - dotR, w: dotR * 2, h: dotR * 2 }, 0, 0, 8, light.accentBorder));
      contentParts.push(`<circle id="${id(`${p}-dot-glow`)}" cx="${n(bc.x)}" cy="${n(bc.y)}" r="${n(dotR)}" fill="#000000" filter="url(#${k}-dot-glow-f)"/>`);
      opacityTrack(`${p}-dot-glow`, (f) => (live(node.id, f) ? 0.75 : 0));
      contentParts.push(`<circle id="${id(`${p}-dot`)}" cx="${n(bc.x)}" cy="${n(bc.y)}" r="${n(dotR)}" fill="${light.dotIdle}"/>`);
      colorTrack(`${p}-dot`, "fill", (f) => (live(node.id, f) ? light.accentBorder : mixColors(arrivedAt(node.id, f), light.dotDim, light.dotIdle)));

      // The label and subtitle: theme-derived inks with WCAG >= 4.5:1 contrast in dimmed, idle and lit states.
      const labelBase = baselineIn(fit.labelM, fit.labelLine);
      const labelTexts = fit.labelLines.map((t, i) => `<text x="${n(fit.contentX)}" y="${n(Math.round(fit.tops[1] + i * fit.labelLine + labelBase))}">${xml(t)}</text>`).join("");
      contentParts.push(`<g id="${id(`${p}-label`)}" font-family="${familyName(LABEL.family)}" font-size="${n(fit.labelSize)}" font-weight="${LABEL.weight}" letter-spacing="${n(LABEL.spacingEm * fit.labelSize)}" fill="${light.labelIdle}">${labelTexts}</g>`);
      colorTrack(`${p}-label`, "fill", (f) => (live(node.id, f) ? light.labelLit : mixColors(arrivedAt(node.id, f), light.labelDim, light.labelIdle)));
      if (node.sub) {
        const subBase = baselineIn(fit.subM, fit.subLine);
        const subTexts = fit.subLines.map((t, i) => `<text x="${n(fit.contentX)}" y="${n(Math.round(fit.tops[2] + i * fit.subLine + subBase))}">${xml(t)}</text>`).join("");
        contentParts.push(`<g id="${id(`${p}-sub`)}" font-family="${familyName(SUB.family)}" font-size="${n(fit.subSize)}" font-weight="${SUB.weight}" letter-spacing="${n(SUB.spacingEm * fit.subSize)}" fill="${light.subIdle}">${subTexts}</g>`);
        colorTrack(`${p}-sub`, "fill", (f) => (live(node.id, f) ? light.subLit : mixColors(arrivedAt(node.id, f), light.subDim, light.subIdle)));
      }
      parts.push(`<g clip-path="url(#${k}-pad-clip)">${contentParts.join("")}</g>`);

      // Light-theme cards stay opaque as a group (dimming is carried by surface, border, shadow and ink contrast) so dimmed text keeps >= 4.5:1 contrast.
      opacityTrack(p, () => 1);
      elementTracks.push({ target: p, property: "scale", origin: centre, keyframes: linearKeyframes((f) => (live(node.id, frozen(f)) ? 1.02 : 1), 0, last) });
      return `<g id="${id(p)}">${parts.join("")}</g>`;
    }

    if (own) defs.push(grad(`${k}-bg-g`, "rgba(22, 26, 36, 0.88)", "rgba(12, 14, 20, 0.96)"));
    if (own) defs.push(grad(`${k}-bg-live-g`, accentAt(accent, 0.18), accentAt(accent, 0.06)));
    parts.push(`<rect id="${id(`${p}-bg`)}" ${rect(box, RADIUS)} fill="url(#${k}-bg-g)"/>`);
    opacityTrack(`${p}-bg`, (f) => (live(node.id, f) ? 0 : 1));
    parts.push(`<rect id="${id(`${p}-bg-live`)}" ${rect(box, RADIUS)} fill="url(#${k}-bg-live-g)"/>`);
    opacityTrack(`${p}-bg-live`, (f) => (live(node.id, f) ? 1 : 0));

    // The inset top highlight, inside the padding box: resting and lit.
    for (const [suffix, color, on] of [["inset", "rgba(255, 255, 255, 0.08)", false], ["inset-live", "rgba(255, 255, 255, 0.35)", true]] as const) {
      if (own) defs.push(insetShadowFilter(`${k}-${suffix}-f`, padBox, 0, 1, 1, color));
      parts.push(`<rect id="${id(`${p}-${suffix}`)}" ${rect(padBox, RADIUS - BORDER)} fill="#000000" filter="url(#${k}-${suffix}-f)"/>`);
      opacityTrack(`${p}-${suffix}`, (f) => (live(node.id, f) === on ? 1 : 0));
    }

    // The border, centred on its own band so its outer and inner corners are CSS's.
    const borderBox = { x: box.x + BORDER / 2, y: box.y + BORDER / 2, w: box.w - BORDER, h: box.h - BORDER };
    parts.push(`<rect id="${id(`${p}-border`)}" ${rect(borderBox, RADIUS - BORDER / 2)} fill="none" stroke="#FFFFFF" stroke-width="${BORDER}"/>`);
    colorTrack(`${p}-border`, "stroke", (f) => mixColors(activeness(node.id, f), mixColors(arrivedAt(node.id, f), "rgba(255, 255, 255, 0.08)", "rgba(255, 255, 255, 0.16)"), accent));

    // The content: a flex column of the tag row, the label and the sub line, packed from the top when it overflows.
    const font = (t: { family: "sans" | "mono"; weight: number }) => input.fontId(t.family, t.weight);
    const measure = (t: typeof CHIP | typeof SUB | typeof LABEL, text: string) => input.measure({ text, font: font(t), size: t.size, letterSpacing: t.spacingEm * t.size });
    const contentX = box.x + BORDER + PAD_X;
    const contentY = box.y + BORDER + PAD_Y;
    const contentW = box.w - 2 * BORDER - 2 * PAD_X;
    const contentH = box.h - 2 * BORDER - 2 * PAD_Y;
    const chipM = input.metrics(font(CHIP), CHIP.size);
    const chipText = `${String(index + 1).padStart(2, "0")} / ${String(nodes.length).padStart(2, "0")}`.toUpperCase();
    const chipH = chipM.height + 2 * 2 + 2 * 1;
    const chipW = measure(CHIP, chipText) + 2 * 8 + 2 * 1;
    const rowH = Math.max(chipH, 10);
    const labelM = input.metrics(font(LABEL), LABEL.size);
    // Line boxes keep their fractional height (21.6 px); Blink rounds each glyph baseline to a whole pixel when it paints.
    const labelLine = LABEL.lineHeight * LABEL.size;
    const labelLines = wrap(node.label, contentW, (s) => measure(LABEL, s));
    const subM = input.metrics(font(SUB), SUB.size);
    const subText = node.sub ? node.sub.toUpperCase() : "";
    const subLines = node.sub ? wrap(subText, contentW, (s) => measure(SUB, s)) : [];
    const items = [rowH, labelLines.length * labelLine, ...(node.sub ? [subLines.length * subM.height] : [])];
    const free = contentH - items.reduce((s, h) => s + h, 0);
    const gap = free > 0 && items.length > 1 ? free / (items.length - 1) : 0;
    const tops: number[] = [];
    items.reduce((y, h) => (tops.push(y), y + h + gap), contentY);

    // The tag chip and the beacon, centred in the tag row.
    // Blink paints a box at whole pixels (its edges rounded), so the chip's fractional width (its text run) is snapped.
    const chipBox = snapBox(contentX, tops[0] + (rowH - chipH) / 2, chipW, chipH);
    parts.push(`<rect id="${id(`${p}-chip`)}" ${rect(chipBox, 6)} fill="#FFFFFF" fill-opacity="1"/>`);
    colorTrack(`${p}-chip`, "fill", (f) => (live(node.id, f) ? accentAt(accent, 0.16) : "rgba(255, 255, 255, 0.06)"));
    const chipBorder = { x: chipBox.x + 0.5, y: chipBox.y + 0.5, w: chipBox.w - 1, h: chipBox.h - 1 };
    parts.push(`<rect id="${id(`${p}-chip-border`)}" ${rect(chipBorder, 5.5)} fill="none" stroke="#FFFFFF" stroke-width="1"/>`);
    colorTrack(`${p}-chip-border`, "stroke", (f) => (live(node.id, f) ? accentAt(accent, 0.3) : "rgba(255, 255, 255, 0.08)"));
    parts.push(`<text id="${id(`${p}-chip-text`)}" x="${n(chipBox.x + 1 + 8)}" y="${n(Math.round(chipBox.y + 1 + 2 + baselineIn(chipM, chipM.height)))}" font-family="${familyName(CHIP.family)}" font-size="${CHIP.size}" font-weight="${CHIP.weight}" letter-spacing="${n(CHIP.spacingEm * CHIP.size)}" fill="#FFFFFF">${xml(chipText)}</text>`);
    colorTrack(`${p}-chip-text`, "fill", (f) => (live(node.id, f) ? accent : "rgba(255, 255, 255, 0.5)"));
    const beacon = { x: contentX + contentW - 10, y: tops[0] + (rowH - 10) / 2 };
    const bc = { x: beacon.x + 5, y: beacon.y + 5 };
    // The pulse ring: a 10 px circle with a 1.5 px border (drawn 1 px), its stroke centred on the border's band.
    const ring = cssBorder(1.5);
    parts.push(`<circle id="${id(`${p}-pulse`)}" cx="${n(bc.x)}" cy="${n(bc.y)}" r="${n(5 - ring / 2)}" fill="none" stroke="${accent}" stroke-width="${ring}"/>`);
    opacityTrack(`${p}-pulse`, (f) => (live(node.id, f) ? Math.max(0, 1 - (f % 30) / 30) : 0));
    elementTracks.push({ target: `${p}-pulse`, property: "scale", origin: bc, keyframes: linearKeyframes((f) => 1 + 0.8 * ((frozen(f) % 30) / 30), 0, last) });
    if (own) defs.push(outerShadowFilter(`${k}-dot-glow-f`, { x: bc.x - 3, y: bc.y - 3, w: 6, h: 6 }, 0, 0, 8, accent));
    parts.push(`<circle id="${id(`${p}-dot-glow`)}" cx="${n(bc.x)}" cy="${n(bc.y)}" r="3" fill="#000000" filter="url(#${k}-dot-glow-f)"/>`);
    opacityTrack(`${p}-dot-glow`, (f) => (live(node.id, f) ? 1 : 0));
    parts.push(`<circle id="${id(`${p}-dot`)}" cx="${n(bc.x)}" cy="${n(bc.y)}" r="3" fill="#FFFFFF"/>`);
    colorTrack(`${p}-dot`, "fill", (f) => (live(node.id, f) ? accent : "rgba(255, 255, 255, 0.2)"));

    // The label: lines of 1.2 times the size, lit white or arriving from the muted colour.
    const labelBase = baselineIn(labelM, labelLine);
    const labelTexts = labelLines.map((t, i) => `<text x="${n(contentX)}" y="${n(Math.round(tops[1] + i * labelLine + labelBase))}">${xml(t)}</text>`).join("");
    parts.push(`<g id="${id(`${p}-label`)}" font-family="${familyName(LABEL.family)}" font-size="${LABEL.size}" font-weight="${LABEL.weight}" letter-spacing="${n(LABEL.spacingEm * LABEL.size)}" fill="#FFFFFF">${labelTexts}</g>`);
    colorTrack(`${p}-label`, "fill", (f) => (live(node.id, f) ? "#FFFFFF" : mixColors(arrivedAt(node.id, f), input.muted, "#E2E8F0")));
    if (node.sub) {
      const subBase = baselineIn(subM, subM.height);
      const subTexts = subLines.map((t, i) => `<text x="${n(contentX)}" y="${n(Math.round(tops[2] + i * subM.height + subBase))}">${xml(t)}</text>`).join("");
      parts.push(`<g id="${id(`${p}-sub`)}" font-family="${familyName(SUB.family)}" font-size="${SUB.size}" font-weight="${SUB.weight}" letter-spacing="${n(SUB.spacingEm * SUB.size)}" fill="#FFFFFF">${subTexts}</g>`);
      colorTrack(`${p}-sub`, "fill", (f) => (live(node.id, f) ? "rgba(255, 255, 255, 0.85)" : "#8E8E98"));
    }

    // The whole card: its entrance opacity and the lit card's 2% lift about its centre.
    opacityTrack(p, (f) => 0.35 + 0.65 * Math.max(0, Math.min(1, arrivedAt(node.id, f))));
    elementTracks.push({ target: p, property: "scale", origin: centre, keyframes: linearKeyframes((f) => (live(node.id, frozen(f)) ? 1.02 : 1), 0, last) });
    return `<g id="${id(p)}">${parts.join("")}</g>`;
  };
  nodes.forEach((_, index) => body.push(drawCard(index, "")));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><defs>${defs.join("")}</defs>${body.join("")}</svg>\n`;

  const opacity = linearKeyframes((g) => canvasOpacityAt(frozen(g)), 0, last);

  // The camera: `camAt` maps (cx, cy) to the frame's stage centre at `ppu` pixels per canvas unit. With the scene the size of
  // the format (a cover fit of 1), the IR camera centre is the point that lands on the frame centre.
  const size = { width: input.width, height: input.height };
  const centreShift = stageCenterY(input.width, input.height) - input.height / 2;
  const cam = (g: number) => camAt(film, timeline, frozen(g), size);
  const camera = {
    centerX: linearKeyframes((g) => cam(g).cx, 0, last),
    centerY: linearKeyframes((g) => { const c = cam(g); return c.cy - centreShift / c.ppu; }, 0, last),
    zoom: linearKeyframes((g) => cam(g).ppu * input.frameScale(g), 0, last),
    rotation: [{ frame: 0, value: 0 }],
  };
  if (!projection) return { svg, elementIds: ids, elementTracks, colorTracks, opacity, camera };
  const layers = [
    { element: "edges", bounds: boundsKeyframes((f) => edgesLayerBounds(film, timeline, arrivals, frozen(f)), last) },
    // A card has a `backdrop-filter`, so Chrome draws it through a render surface of its own.
    ...nodes.map((node, index) => ({ element: `node-${index}`, bounds: boundsKeyframes((f) => cardLayerBounds(node, live(node.id, frozen(f))), last), surface: true })),
  ];
  return { svg, elementIds: ids, elementTracks, colorTracks, opacity, camera, projection: { keyframes: projection, layers } };
}

/** The projection keyframes of a per-frame camera angle, or null when no frame has a perspective or a transform: linear between consecutive frames of one angle, held otherwise. */
function projectionKeyframes(view: (f: number) => { angle: string; perspective: number | null; steps: CameraAngleStep[] }, last: number): ProjectionKeyframe[] | null {
  const keys: Array<ProjectionKeyframe & { angle: string }> = [];
  let any = false;
  let previous = "";
  for (let f = 0; f <= last; f++) {
    const v = view(f);
    any ||= v.perspective !== null || v.steps.length > 0;
    const key = { frame: f, perspective: v.perspective ?? 0, matrix: cameraAngleMatrix(v.steps), angle: v.angle };
    const text = JSON.stringify([key.perspective, key.matrix]);
    if (text !== previous) keys.push(key);
    previous = text;
  }
  if (!any) return null;
  return keys.map(({ angle, ...k }, i) => {
    if (i === keys.length - 1) return k;
    const next = keys[i + 1];
    return { ...k, ease: next.frame === k.frame + 1 && next.angle === angle ? ("linear" as const) : ("hold" as const) };
  });
}

/** A layer's bounds in canvas units: Chrome's whole-pixel layer rect. */
interface LayerRect { x: number; y: number; width: number; height: number }

/** Held bounds keyframes of a per-frame layer rect: one at frame 0 and one at every change. */
function boundsKeyframes(rect: (f: number) => LayerRect, last: number): Array<LayerRect & { frame: number }> {
  const keys: Array<LayerRect & { frame: number }> = [];
  let previous = "";
  for (let f = 0; f <= last; f++) {
    const r = rect(f);
    const text = `${r.x},${r.y},${r.width},${r.height}`;
    if (text !== previous) keys.push({ frame: f, ...r });
    previous = text;
  }
  return keys;
}

/** How far CSS box shadows reach past a box, as Blink's ink overflow takes them: 1.5 times the blur radius (three deviations), moved by the offset. */
function shadowOutsets(shadows: Array<{ dx: number; dy: number; blur: number }>): { top: number; right: number; bottom: number; left: number } {
  const out = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const s of shadows) {
    const r = 1.5 * s.blur;
    out.top = Math.max(out.top, r - s.dy);
    out.bottom = Math.max(out.bottom, r + s.dy);
    out.left = Math.max(out.left, r - s.dx);
    out.right = Math.max(out.right, r + s.dx);
  }
  return out;
}

/** The composited layer of a card: its border box and the outer box shadows it paints (the lit card's drop shadow and glow, the resting card's drop shadow), in whole canvas units. */
function cardLayerBounds(node: { x: number; y: number; w: number; h: number }, isLive: boolean): LayerRect {
  const o = shadowOutsets(isLive ? [{ dx: 0, dy: 16, blur: 40 }, { dx: 0, dy: 0, blur: 28 }] : [{ dx: 0, dy: 8, blur: 24 }]);
  const x0 = Math.floor(node.x - o.left);
  const y0 = Math.floor(node.y - o.top);
  return { x: x0, y: y0, width: Math.ceil(node.x + node.w + o.right) - x0, height: Math.ceil(node.y + node.h + o.bottom) - y0 };
}

/** The tight box of a path of M and C commands (each cubic's extremes, as Skia's tight bounds). */
function pathBox(d: string): { x0: number; y0: number; x1: number; y1: number } {
  const nums = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const pts: Array<[number, number]> = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const add = (x: number, y: number) => { box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y); box.x1 = Math.max(box.x1, x); box.y1 = Math.max(box.y1, y); };
  add(...pts[0]);
  for (let i = 1; i + 2 < pts.length; i += 3) {
    const [p0, p1, p2, p3] = [pts[i - 1], pts[i], pts[i + 1], pts[i + 2]];
    add(...p3);
    for (const axis of [0, 1]) {
      // The roots of the cubic's derivative on this axis.
      const a = -p0[axis] + 3 * p1[axis] - 3 * p2[axis] + p3[axis];
      const b = 2 * (p0[axis] - 2 * p1[axis] + p2[axis]);
      const c = p1[axis] - p0[axis];
      const roots = Math.abs(a) < 1e-12 ? (Math.abs(b) < 1e-12 ? [] : [-c / b]) : (() => { const disc = b * b - 4 * a * c; return disc < 0 ? [] : [(-b + Math.sqrt(disc)) / (2 * a), (-b - Math.sqrt(disc)) / (2 * a)]; })();
      for (const t of roots) {
        if (t <= 0 || t >= 1) continue;
        const m = 1 - t;
        add(...([0, 1].map((k) => m * m * m * p0[k] + 3 * m * m * t * p1[k] + 3 * m * t * t * p2[k] + t * t * t * p3[k]) as [number, number]));
      }
    }
  }
  return box;
}

/**
 * The composited layer of the edges' `<svg>` at a story frame: its own box (the canvas extent plus 80 by 140, as `Edges`
 * sizes it) joined with every path it paints then, each as Blink bounds a stroked path (its tight box grown by half the
 * stroke width times the miter limit of 4) and a filtered one also by its filter region, in whole canvas units.
 */
function edgesLayerBounds(film: Film, timeline: TimedShot[], arrivals: Map<string, number>, f: number): LayerRect {
  const nodes = film.canvas.nodes;
  const extent = nodes.reduce((acc, n) => ({ w: Math.max(acc.w, n.x + n.w), h: Math.max(acc.h, n.y + n.h) }), { w: 0, h: 0 });
  let box = { x0: 0, y0: 0, x1: extent.w + 80, y1: extent.h + 140 };
  const join = (b: { x0: number; y0: number; x1: number; y1: number }) => { box = { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) }; };
  const byId = new Map(nodes.map((nd) => [nd.id, nd]));
  const current = shotAt(timeline, f).shot;
  for (const edge of film.canvas.edges) {
    const a = byId.get(edge.from);
    const b = byId.get(edge.to);
    if (!a || !b) continue;
    const tight = pathBox(edgePath(a, b));
    const arrival = arrivals.get(edge.to) ?? Infinity;
    const seen = Number.isFinite(arrival) && f >= arrival;
    const isLive = looksAt(current, edge.to);
    const strokes = [2, isLive ? 2.5 : 1.5, ...(isLive ? [5] : []), ...(seen ? [isLive ? 3 : 2] : [])];
    const grow = Math.max(...strokes) / 2 * 4;
    join({ x0: tight.x0 - grow, y0: tight.y0 - grow, x1: tight.x1 + grow, y1: tight.y1 + grow });
    if (isLive) {
      const [w, h] = [tight.x1 - tight.x0, tight.y1 - tight.y0];
      join({ x0: tight.x0 - 0.3 * w, y0: tight.y0 - 0.3 * h, x1: tight.x1 + 0.3 * w, y1: tight.y1 + 0.3 * h });
    }
  }
  const x0 = Math.floor(box.x0);
  const y0 = Math.floor(box.y0);
  return { x: x0, y: y0, width: Math.ceil(box.x1) - x0, height: Math.ceil(box.y1) - y0 };
}

/** A card's border box grown by the lit card's 2% lift (1% of its size on each side), as the box the card can cover. */
function liftedBox(nd: { x: number; y: number; w: number; h: number }): { x0: number; y0: number; x1: number; y1: number } {
  return { x0: nd.x - 0.01 * nd.w, y0: nd.y - 0.01 * nd.h, x1: nd.x + 1.01 * nd.w, y1: nd.y + 1.01 * nd.h };
}

/** Whether two cards' lifted boxes overlap, so the later one's backdrop blurs the earlier one. */
function liftedBoxesOverlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  const [p, q] = [liftedBox(a), liftedBox(b)];
  return p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1;
}

/** The deepest overlap chain measured against Remotion: a card over one earlier card that itself lies over one earlier card (node_graph_blur.journey.ts, the `node-graph-overlap-chain` fixture, flat camera). */
const MAX_OVERLAP_DEPTH = 2;

/** Whether a camera angle draws as the flat camera (no perspective): the angles the overlap chain is measured under. */
function flatAngle(angle: string): boolean {
  return angle === "flat" || angle === "top-down";
}

/** Reasons a node-graph film's canvas cannot be drawn natively yet (empty when it can). */
export function nodeGraphCanvasReasons(film: Film): string[] {
  const reasons: string[] = [];
  if (film.canvas.nodes.length === 0) reasons.push("a node-graph film with no nodes has no canvas to draw");
  // Overlapping cards are drawn under every camera angle (a later card's backdrop blurs the earlier card laid under it; the
  // flat, isometric, orbit, cinematic-tilt and low-angle fixtures of node_graph_blur.journey.ts measure 0.995 and up), except a
  // later card lit alone over its resting earlier card: on a flat camera those close-up frames measured 0.9945 to 0.9949
  // against Remotion, under the 0.995 bar (the same shot with the cards apart measures 0.9962 to 0.9963; the backdrop's
  // geometry matches, and the loss is Chrome's GPU raster of the zoomed gradients: its ordered dither and its downscaled
  // large-radius blur differ from the native raster by about one 8-bit level in a different pattern), so that shot stays on
  // Remotion under every angle.
  const nodes = film.canvas.nodes;
  nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => {
    if (!liftedBoxesOverlap(a, b)) return;
    for (const shot of film.shots) {
      if (looksAt(shot, b.id) && !looksAt(shot, a.id)) {
        reasons.push(`the node-graph card "${b.id}" is lit alone over the overlapped card "${a.id}" in shot "${shot.id}", which is not supported`);
        return;
      }
    }
  }));
  // Each card's backdrop draws the earlier cards it overlaps, each with its own backdrop: the measured shapes are a card over
  // one earlier card, under any angle, and a chain of three (a card over one earlier card that lies over one earlier card) on
  // a flat or top-down camera, at most 91 card drawings (1 + 9 x (1 + 9)). A card over two or more earlier cards, a longer
  // chain, or a chain of three under another angle is not measured, so it is refused.
  const depth: number[] = [];
  nodes.forEach((node, i) => {
    const under = nodes.slice(0, i).flatMap((other, j) => (liftedBoxesOverlap(other, node) ? [j] : []));
    depth.push(under.length ? depth[under[0]] + 1 : 0);
    if (under.length > 1) {
      reasons.push(`the node-graph card "${node.id}" lies over more than one earlier card (${under.map((j) => `"${nodes[j].id}"`).join(", ")}), which is not supported`);
    } else if (depth[i] > MAX_OVERLAP_DEPTH) {
      reasons.push(`the node-graph card "${node.id}" ends a chain of more than ${MAX_OVERLAP_DEPTH + 1} overlapping cards, which is not supported`);
    } else if (depth[i] === MAX_OVERLAP_DEPTH) {
      const angled = film.shots.map((shot) => shot.cameraAngle || film.theme?.cameraAngle || "flat").find((angle) => !flatAngle(angle));
      if (angled) reasons.push(`the node-graph card "${node.id}" ends a chain of three overlapping cards seen through the "${angled}" camera: a chain of three is only supported on a flat or top-down camera`);
    }
  });
  return reasons;
}
