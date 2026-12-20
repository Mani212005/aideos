/**
 * File Description: Pure-TS anti-aliased RGBA stroke canvas for Lens 02 (expressive-2d) supporting whiteboard/chalkboard/sketchbook surfaces, progressive draw-on, and held-frame line boil.
 * Inputs and outputs: Stroke geometry, boil step, and draw progress -> anti-aliased RGBA frame pixels.
 * Used by: backend/cinema/lenses/expressive-2d/kit/stickFigure.ts and backend/cinema/lenses/expressive-2d/runner.ts.
 */

import { detRand } from "../../../craft/math3d";
import { parseHexRgb } from "../../ffmpegPipe";
import { layoutHandText, type Point2 } from "./handFont";

/** Built-in tactile drawing surface styles for Expressive 2D shots. */
export type ExpressiveSurfaceStyle = "whiteboard" | "chalkboard" | "sketchbook";

/** Pure-TS RGBA drawing surface with organic hand-drawn stroke boil and progressive draw-on. */
export class StrokeCanvas {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly style: ExpressiveSurfaceStyle;

  // Initializes a stroke canvas backed by a caller-provided RGBA buffer.
  constructor(width: number, height: number, rgba: Uint8Array, style: ExpressiveSurfaceStyle) {
    this.width = width;
    this.height = height;
    this.rgba = rgba;
    this.style = style;
  }

  // Fills the canvas with the selected tactile board or paper texture.
  fillSurface(overrideHex?: string): void {
    const defaults: Record<ExpressiveSurfaceStyle, string> = {
      whiteboard: "#f7f8fa",
      chalkboard: "#1b2824",
      sketchbook: "#f6efe0",
    };
    const [br, bg, bb] = parseHexRgb(overrideHex ?? defaults[this.style]);
    const w = this.width;
    const h = this.height;
    const d = this.rgba;
    const grainAmp = this.style === "chalkboard" ? 7 : this.style === "sketchbook" ? 5 : 2;

    for (let y = 0; y < h; y++) {
      const vigY = (y / h - 0.5) * 2;
      for (let x = 0; x < w; x++) {
        const vigX = (x / w - 0.5) * 2;
        const vig = 1 - 0.08 * (vigX * vigX + vigY * vigY);
        const n = (detRand(x * 0.37, y * 0.41) - 0.5) * grainAmp;
        const idx = (y * w + x) * 4;
        d[idx] = Math.min(255, Math.max(0, (br * vig + n) | 0));
        d[idx + 1] = Math.min(255, Math.max(0, (bg * vig + n) | 0));
        d[idx + 2] = Math.min(255, Math.max(0, (bb * vig + n) | 0));
        d[idx + 3] = 255;
      }
    }
  }

  // Stamps a soft anti-aliased brush dab at (cx, cy), adding subtle chalk grain when on chalkboard.
  private stampDab(cx: number, cy: number, radius: number, rgb: readonly [number, number, number], alpha: number, boilStep: number): void {
    const r = Math.max(0.8, radius);
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r + 1));
    const d = this.rgba;
    const w = this.width;
    const isChalk = this.style === "chalkboard";

    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dist = Math.hypot(dx, dy);
        if (dist > r + 1) continue;
        let cov = dist <= r ? 1 : Math.max(0, 1 - (dist - r));
        if (isChalk) {
          cov *= 0.62 + 0.38 * detRand(x + boilStep * 1.7, y * 1.3);
        }
        const sa = cov * alpha;
        if (sa <= 0.004) continue;
        const idx = (y * w + x) * 4;
        const inv = 1 - sa;
        d[idx] = (rgb[0] * sa + d[idx] * inv) | 0;
        d[idx + 1] = (rgb[1] * sa + d[idx + 1] * inv) | 0;
        d[idx + 2] = (rgb[2] * sa + d[idx + 2] * inv) | 0;
      }
    }
  }

  // Draws a single hand-boiled segment from a to b with deterministic wobble locked to boilStep.
  drawSegment(
    a: Point2,
    b: Point2,
    opts: { color: string; width: number; alpha?: number; boilStep: number; boilAmp?: number; seed?: number },
  ): void {
    const rgb = parseHexRgb(opts.color, [24, 28, 36]);
    const alpha = opts.alpha ?? 1;
    const boilAmp = opts.boilAmp ?? 1.8;
    const seed = opts.seed ?? 1;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 0.5) {
      this.stampDab(a[0], a[1], opts.width * 0.5, rgb, alpha, opts.boilStep);
      return;
    }

    const stepPx = Math.max(1.2, opts.width * 0.35);
    const steps = Math.max(1, Math.ceil(len / stepPx));
    const nx = -dy / len;
    const ny = dx / len;
    const phase = detRand(opts.boilStep * 1.37, seed * 7.13) * Math.PI * 2;

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const wobble = boilAmp * (
        0.65 * Math.sin(t * Math.PI * 3 + phase) +
        0.35 * (detRand(Math.floor(t * 6) + seed, opts.boilStep) - 0.5) * 2
      );
      const px = a[0] + dx * t + nx * wobble;
      const py = a[1] + dy * t + ny * wobble;
      const radius = opts.width * (0.46 + 0.08 * Math.sin(t * Math.PI));
      this.stampDab(px, py, radius, rgb, alpha, opts.boilStep);
    }
  }

  // Progressively draws a polyline from 0..progress (in [0, 1]) with hand-drawn line boil.
  drawPolyline(
    points: readonly Point2[],
    opts: { color: string; width: number; progress: number; boilStep: number; boilAmp?: number; alpha?: number; seed?: number },
  ): void {
    if (points.length < 2 || opts.progress <= 0.001) return;
    const segLengths: number[] = [];
    let totalLen = 0;
    for (let i = 1; i < points.length; i++) {
      const len = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
      segLengths.push(len);
      totalLen += len;
    }
    if (totalLen < 0.5) return;

    let remaining = totalLen * Math.min(1, opts.progress);
    for (let i = 0; i < segLengths.length && remaining > 0.01; i++) {
      const segLen = segLengths[i];
      const a = points[i];
      const b = points[i + 1];
      if (remaining >= segLen) {
        this.drawSegment(a, b, {
          color: opts.color,
          width: opts.width,
          alpha: opts.alpha,
          boilStep: opts.boilStep,
          boilAmp: opts.boilAmp,
          seed: (opts.seed ?? 1) + i * 3,
        });
        remaining -= segLen;
      } else {
        const frac = segLen > 0 ? remaining / segLen : 0;
        const mid: Point2 = [a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac];
        this.drawSegment(a, mid, {
          color: opts.color,
          width: opts.width,
          alpha: opts.alpha,
          boilStep: opts.boilStep,
          boilAmp: opts.boilAmp,
          seed: (opts.seed ?? 1) + i * 3,
        });
        remaining = 0;
      }
    }
  }

  // Progressively draws a hand-drawn circle centered at (cx, cy) with radius r.
  drawCircle(
    cx: number,
    cy: number,
    radius: number,
    opts: { color: string; width: number; progress: number; boilStep: number; boilAmp?: number; alpha?: number; seed?: number },
  ): void {
    const segs = 28;
    const pts: Point2[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2 - Math.PI * 0.5;
      pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
    }
    this.drawPolyline(pts, opts);
  }

  // Progressively draws a hand-drawn rectangle centered at (cx, cy).
  drawBox(
    cx: number,
    cy: number,
    w: number,
    h: number,
    opts: { color: string; width: number; progress: number; boilStep: number; boilAmp?: number; alpha?: number; seed?: number },
  ): void {
    const hw = w * 0.5;
    const hh = h * 0.5;
    const pts: Point2[] = [
      [cx - hw, cy - hh],
      [cx + hw, cy - hh],
      [cx + hw, cy + hh],
      [cx - hw, cy + hh],
      [cx - hw, cy - hh],
    ];
    this.drawPolyline(pts, opts);
  }

  // Progressively draws a shaft + arrowhead pointing from a to b.
  drawArrow(
    a: Point2,
    b: Point2,
    opts: { color: string; width: number; progress: number; boilStep: number; boilAmp?: number; alpha?: number; seed?: number },
  ): void {
    if (opts.progress <= 0.001) return;
    const shaftP = Math.min(1, opts.progress / 0.78);
    this.drawPolyline([a, b], { ...opts, progress: shaftP });
    if (opts.progress > 0.75) {
      const headP = Math.min(1, (opts.progress - 0.75) / 0.25);
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const headLen = Math.max(18, opts.width * 3.4);
      const left: Point2 = [b[0] - Math.cos(angle - 0.55) * headLen, b[1] - Math.sin(angle - 0.55) * headLen];
      const right: Point2 = [b[0] - Math.cos(angle + 0.55) * headLen, b[1] - Math.sin(angle + 0.55) * headLen];
      this.drawPolyline([left, b, right], { ...opts, progress: headP, seed: (opts.seed ?? 1) + 41 });
    }
  }

  // Progressively draws a hand-lettered callout label centered at (cx, cy).
  drawLabel(
    text: string,
    cx: number,
    cy: number,
    height: number,
    opts: { color: string; width: number; progress: number; boilStep: number; boilAmp?: number; alpha?: number; seed?: number },
  ): void {
    const strokes = layoutHandText(text, cx, cy, height);
    if (strokes.length === 0 || opts.progress <= 0.001) return;
    const total = strokes.length;
    const scaled = Math.min(1, opts.progress) * total;
    for (let i = 0; i < total; i++) {
      const localP = Math.max(0, Math.min(1, scaled - i));
      if (localP <= 0.001) break;
      this.drawPolyline(strokes[i], {
        ...opts,
        progress: localP,
        boilAmp: (opts.boilAmp ?? 1.4) * 0.65,
        seed: (opts.seed ?? 1) + i * 11,
      });
    }
  }
}
