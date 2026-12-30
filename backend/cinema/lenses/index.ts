/**
 * File Description: Public barrel entrypoint for the AIDeos Cinema Lens registry and Darkroom finishing pass.
 * Inputs and outputs: Lens registry, adapter types, built-in lenses, and darkroom presets -> single import surface.
 * Used by: Cinema pipeline callers and tests.
 */

export { getLens, isLensRegistered, listLenses, registerLens } from "./registry";
export { liveStageLens, type LiveStageSpec } from "./live-stage/runner";
export type {
  LensAdapter,
  LensAvailability,
  LensDescriptor,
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
