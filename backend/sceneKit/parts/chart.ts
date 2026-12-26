/**
 * File Description: SVG 2D chart building block for line graphs with axes and progress dots.
 * Inputs and outputs: chart data points, dimensions, and styling options -> SVG line chart markup.
 * Used by: backend/sceneKit/parts/index.ts.
 */

import { el, g, stroke, PAL, n } from "../svg";

export interface ChartConfig {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  data: { x: number; y: number }[]; // x and y normalized 0..1
  curveColor?: string;
  dotProgress?: number; // 0..1 along the curve
}

// Renders a 2D line chart with axes, plotted curve, and optional progress marker dot.
export function drawChart(cfg: ChartConfig) {
  const { id, x, y, w, h, data, dotProgress } = cfg;
  
  // Axes
  const axes = el("path", {
    id: `${id}-axes`,
    d: `M ${n(x)} ${n(y)} L ${n(x)} ${n(y + h)} L ${n(x + w)} ${n(y + h)}`,
    ...stroke(PAL.muted, 2)
  });

  // Curve
  const pts = data.map((d) => ({ px: x + d.x * w, py: y + h - d.y * h }));
  let pathD = "";
  if (pts.length > 0) {
    pathD = `M ${n(pts[0].px)} ${n(pts[0].py)}`;
    for (let i = 1; i < pts.length; i++) {
      pathD += ` L ${n(pts[i].px)} ${n(pts[i].py)}`;
    }
  }

  const curve = el("path", {
    id: `${id}-curve`,
    d: pathD,
    ...stroke(cfg.curveColor ?? PAL.ink, 3)
  });

  // Dot
  let dot = "";
  if (dotProgress !== undefined && pts.length > 1) {
    // Interpolate point with clamped progress
    const clampedProgress = Math.max(0, Math.min(1, dotProgress));
    const exactIdx = clampedProgress * (pts.length - 1);
    const i = Math.floor(exactIdx);
    const j = Math.ceil(exactIdx);
    const t = exactIdx - i;
    const dotX = pts[i].px + (pts[j].px - pts[i].px) * t;
    const dotY = pts[i].py + (pts[j].py - pts[i].py) * t;

    dot = el("circle", {
      id: `${id}-dot`,
      cx: dotX,
      cy: dotY,
      r: 6,
      fill: cfg.curveColor ?? PAL.ink
    });
  }

  return g(id, 0, 0, [axes, curve, dot].filter(Boolean).join("\n"));
}
