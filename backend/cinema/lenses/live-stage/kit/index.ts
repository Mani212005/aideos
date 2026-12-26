/**
 * File Description: Live Stage (Lens 01) kit re-exporting core Cinema 3D math, stage builder, and HUD helpers.
 * Inputs and outputs: Re-exported craft modules -> uniform Lens kit import surface.
 * Used by: backend/cinema/lenses/live-stage/runner.ts and Cinema scene authors.
 */

export {
  CinemaStageBuilder,
  IDENTITY_MAT3,
  ZERO_VEC3,
  detRand,
  mix,
  rotXYZ,
  sat,
  scaleRgb,
  smoothstep,
  snap,
} from "../../../craft/math3d";
export { evaluateHudSafety } from "../../../craft/hudOverlay";
export { PORTRAIT_HUD_ZONES } from "../../../../../src/dl/hudZones";
export { loadCinemaManifest, renderCinemaFilm } from "../../../runner";
