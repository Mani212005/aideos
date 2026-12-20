/**
 * File Description: Barrel exports for Lens 04 (painters-desk) kit primitives.
 * Inputs and outputs: Plate loader and 2.5D parallax compositor helpers -> clean kit import surface.
 * Used by: backend/cinema/lenses/painters-desk/runner.ts and tests.
 */

export {
  loadPlateImage,
  resolvePlatePath,
  writeRgbaToPng,
  type PlateImage,
} from "./plateLoader";
export {
  boxBlurRgba,
  compositeParallaxFrame,
  type LoadedParallaxPlate,
  type ParallaxCameraTrack,
  type PlateBlendMode,
  type PlateRevealConfig,
  type PlateShadowConfig,
} from "./parallaxCompositor";
