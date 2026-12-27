/**
 * File Description: Public barrel entrypoint for the AIDeos v2 Pluggable 5-Lens Engine and Darkroom finishing pass.
 * Inputs and outputs: Lens registry, adapter types, built-in lenses, and darkroom presets -> single import surface.
 * Used by: Cinema pipeline callers and tests.
 */

export { getLens, isLensRegistered, listLenses, registerLens } from "./registry";
export { liveStageLens, type LiveStageSpec } from "./live-stage/runner";
export { expressive2DLens, expressive2DSpecSchema, type Expressive2DSpec } from "./expressive-2d/runner";
export { miniatureSetLens, type MiniatureSetSpec } from "./miniature-set/runner";
export { paintersDeskLens, paintersDeskSpecSchema, type PaintersDeskSpec } from "./painters-desk/runner";
export {
  heldFrameIndex,
  parseHexRgb,
  probeMp4Stream,
  streamRgbaFramesToMp4,
  type ProbedVideoStream,
} from "./ffmpegPipe";
export type {
  BuiltinLensId,
  HeldFrameCadence,
  LensAdapter,
  LensAvailability,
  LensDescriptor,
  LensPlateProvider,
  LensRenderRequest,
  LensRenderResult,
} from "./types";
export { applyDarkroomPass, type DarkroomPassOptions, type DarkroomPassResult } from "../darkroom";
export {
  buildDarkroomFiltergraph,
  DARKROOM_PRESETS,
  getDarkroomPreset,
  listDarkroomPresets,
  type DarkroomFilterOptions,
  type DarkroomPresetId,
  type DarkroomPresetSpec,
} from "../darkroom/presets";
