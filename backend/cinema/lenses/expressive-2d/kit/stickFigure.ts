/**
 * File Description: Poseable expressive stick-figure and doodle-prop kit for Lens 02 (expressive-2d).
 * Inputs and outputs: StickFigureConfig, animation progress, and boil step -> progressive hand-drawn stick figure + prop strokes on StrokeCanvas.
 * Used by: backend/cinema/lenses/expressive-2d/runner.ts and tests.
 */

import type { Point2 } from "./handFont";
import type { StrokeCanvas } from "./strokeCanvas";

/** Supported expressive stick-figure poses. */
export type StickPose = "idle" | "wave" | "point-right" | "point-left" | "think" | "celebrate";

/** Supported stick-figure facial expressions. */
export type StickExpression = "neutral" | "happy" | "surprised" | "thinking";

/** Optional floating doodle props drawn beside the stick figure. */
export type StickProp = "none" | "lightbulb" | "question" | "check" | "cross";

/** Configuration for staging one poseable stick figure on the 2D canvas. */
export interface StickFigureConfig {
  x: number;
  y: number;
  scale: number;
  pose: StickPose;
  expression: StickExpression;
  prop: StickProp;
  color: string;
  accentColor: string;
  strokeWidth: number;
}

// Draws an expressive stick figure and optional prop progressively with organic hand-drawn line boil.
export function drawStickFigure(
  canvas: StrokeCanvas,
  cfg: StickFigureConfig,
  opts: { progress: number; timeSec: number; boilStep: number; boilAmp: number; seed: number },
): void {
  if (opts.progress <= 0.001) return;
  const s = cfg.scale;
  const cx = cfg.x;
  const cy = cfg.y;
  const headR = 38 * s;
  const headY = cy - 110 * s;
  const neckY = headY + headR;
  const hipY = neckY + 110 * s;
  const footY = hipY + 105 * s;

  const waveOsc = Math.sin(opts.timeSec * 7.5) * 22 * s;
  const common = {
    color: cfg.color,
    width: cfg.strokeWidth,
    boilStep: opts.boilStep,
    boilAmp: opts.boilAmp,
  };

  // 1. Head circle (0.00 -> 0.25)
  const headP = Math.min(1, opts.progress / 0.25);
  canvas.drawCircle(cx, headY, headR, { ...common, progress: headP, seed: opts.seed + 1 });

  // 2. Torso + legs (0.20 -> 0.55)
  if (opts.progress > 0.2) {
    const bodyP = Math.min(1, (opts.progress - 0.2) / 0.35);
    canvas.drawPolyline([[cx, neckY], [cx, hipY]], { ...common, progress: bodyP, seed: opts.seed + 5 });
    const leftLeg: Point2[] = [[cx, hipY], [cx - 42 * s, footY]];
    const rightLeg: Point2[] = [[cx, hipY], [cx + 42 * s, footY]];
    canvas.drawPolyline(leftLeg, { ...common, progress: bodyP, seed: opts.seed + 9 });
    canvas.drawPolyline(rightLeg, { ...common, progress: bodyP, seed: opts.seed + 13 });
  }

  // 3. Expressive arms by pose (0.45 -> 0.80)
  if (opts.progress > 0.45) {
    const armP = Math.min(1, (opts.progress - 0.45) / 0.35);
    const shoulderY = neckY + 26 * s;
    let leftArm: Point2[] = [[cx, shoulderY], [cx - 58 * s, shoulderY + 42 * s]];
    let rightArm: Point2[] = [[cx, shoulderY], [cx + 58 * s, shoulderY + 42 * s]];

    if (cfg.pose === "wave") {
      rightArm = [[cx, shoulderY], [cx + 48 * s, shoulderY - 22 * s], [cx + 76 * s + waveOsc * 0.4, shoulderY - 68 * s]];
    } else if (cfg.pose === "point-right") {
      rightArm = [[cx, shoulderY], [cx + 98 * s, shoulderY - 8 * s]];
    } else if (cfg.pose === "point-left") {
      leftArm = [[cx, shoulderY], [cx - 98 * s, shoulderY - 8 * s]];
    } else if (cfg.pose === "think") {
      rightArm = [[cx, shoulderY], [cx + 42 * s, shoulderY + 18 * s], [cx + 18 * s, headY + headR * 0.72]];
    } else if (cfg.pose === "celebrate") {
      leftArm = [[cx, shoulderY], [cx - 64 * s, shoulderY - 58 * s + waveOsc * 0.3]];
      rightArm = [[cx, shoulderY], [cx + 64 * s, shoulderY - 58 * s - waveOsc * 0.3]];
    }

    canvas.drawPolyline(leftArm, { ...common, progress: armP, seed: opts.seed + 17 });
    canvas.drawPolyline(rightArm, { ...common, progress: armP, seed: opts.seed + 21 });
  }

  // 4. Facial expression (0.65 -> 0.90)
  if (opts.progress > 0.65) {
    const faceP = Math.min(1, (opts.progress - 0.65) / 0.25);
    const eyeY = headY - 6 * s;
    const eyeW = Math.max(3, cfg.strokeWidth * 0.72);
    canvas.drawSegment([cx - 12 * s, eyeY], [cx - 12 * s, eyeY + 2], { ...common, width: eyeW, seed: opts.seed + 30 });
    canvas.drawSegment([cx + 12 * s, eyeY], [cx + 12 * s, eyeY + 2], { ...common, width: eyeW, seed: opts.seed + 31 });

    if (cfg.expression === "happy") {
      canvas.drawPolyline(
        [[cx - 14 * s, headY + 10 * s], [cx, headY + 21 * s], [cx + 14 * s, headY + 10 * s]],
        { ...common, width: eyeW, progress: faceP, seed: opts.seed + 35 },
      );
    } else if (cfg.expression === "surprised") {
      canvas.drawCircle(cx, headY + 15 * s, 7 * s, { ...common, width: eyeW, progress: faceP, seed: opts.seed + 35 });
    } else if (cfg.expression === "thinking") {
      canvas.drawPolyline(
        [[cx - 10 * s, headY + 15 * s], [cx + 12 * s, headY + 12 * s]],
        { ...common, width: eyeW, progress: faceP, seed: opts.seed + 35 },
      );
    } else {
      canvas.drawPolyline(
        [[cx - 11 * s, headY + 14 * s], [cx + 11 * s, headY + 14 * s]],
        { ...common, width: eyeW, progress: faceP, seed: opts.seed + 35 },
      );
    }
  }

  // 5. Optional floating doodle prop (0.72 -> 1.0)
  if (cfg.prop !== "none" && opts.progress > 0.72) {
    const propP = Math.min(1, (opts.progress - 0.72) / 0.28);
    const px = cx + 88 * s;
    const py = headY - 58 * s;
    const propOpts = {
      color: cfg.accentColor,
      width: Math.max(4, cfg.strokeWidth * 0.9),
      progress: propP,
      boilStep: opts.boilStep,
      boilAmp: opts.boilAmp,
      seed: opts.seed + 50,
    };

    if (cfg.prop === "lightbulb") {
      canvas.drawCircle(px, py, 20 * s, propOpts);
      canvas.drawPolyline([[px - 8 * s, py + 24 * s], [px + 8 * s, py + 24 * s]], propOpts);
      canvas.drawSegment([px, py - 32 * s], [px, py - 44 * s], { ...propOpts, seed: opts.seed + 55 });
      canvas.drawSegment([px + 26 * s, py - 18 * s], [px + 36 * s, py - 26 * s], { ...propOpts, seed: opts.seed + 56 });
      canvas.drawSegment([px - 26 * s, py - 18 * s], [px - 36 * s, py - 26 * s], { ...propOpts, seed: opts.seed + 57 });
    } else if (cfg.prop === "question") {
      canvas.drawLabel("?", px, py, 56 * s, propOpts);
    } else if (cfg.prop === "check") {
      canvas.drawPolyline([[px - 22 * s, py + 4 * s], [px - 6 * s, py + 22 * s], [px + 26 * s, py - 18 * s]], propOpts);
    } else if (cfg.prop === "cross") {
      canvas.drawPolyline([[px - 20 * s, py - 20 * s], [px + 20 * s, py + 20 * s]], propOpts);
      canvas.drawPolyline([[px + 20 * s, py - 20 * s], [px - 20 * s, py + 20 * s]], { ...propOpts, seed: opts.seed + 60 });
    }
  }
}
