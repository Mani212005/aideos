/**
 * File Description: Barrel exports for Lens 02 (expressive-2d) drawing, hand-lettering, and stick-figure primitives.
 * Inputs and outputs: Expressive 2D kit modules -> clean import surface.
 * Used by: backend/cinema/lenses/expressive-2d/runner.ts and tests.
 */

export { layoutHandText, type Point2 } from "./handFont";
export { StrokeCanvas, type ExpressiveSurfaceStyle } from "./strokeCanvas";
export {
  drawStickFigure,
  type StickExpression,
  type StickFigureConfig,
  type StickPose,
  type StickProp,
} from "./stickFigure";
