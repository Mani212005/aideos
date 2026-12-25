/**
 * File Description: Style-agnostic LensAdapter contract, plate provider interface, and shared types for the AIDeos v2 5-Lens Engine.
 * Inputs and outputs: Lens render requests and plate provider options -> typed LensRenderResult and LensAvailability records.
 * Used by: backend/cinema/lenses/registry.ts, all lens runners, and backend/cinema/lenses/lenses.test.ts.
 */

import type { ToolCard } from "../../../src/toolbox/card";
import type { DarkroomPresetId } from "../darkroom/presets";

/** Built-in Lens identifiers in the 5-Lens Engine (Lens 01-04 registered now; Lens 05 reserved for future live-action/archival). */
export type BuiltinLensId =
  | "live-stage"
  | "expressive-2d"
  | "miniature-set"
  | "painters-desk";

/** Held-frame animation cadence used by hand-drawn and illustrated lenses while keeping camera motion smooth. */
export type HeldFrameCadence = "smooth" | "on-2s" | "on-3s";

/** Runtime availability report for a Lens (used by optional tool-backed lenses like miniature-set). */
export interface LensAvailability {
  available: boolean;
  reason: string;
  toolsChecked?: Record<string, boolean>;
}

/** Optional opt-in plate provider hook for Lenses that consume illustrated plates (D5: agent-handover is default, zero mandatory API keys). */
export interface LensPlateProvider {
  id: string;
  resolvePlate: (request: {
    plateId: string;
    prompt?: string;
    width: number;
    height: number;
    workDir: string;
  }) => Promise<string>;
}

/** Style-agnostic render request accepted by any registered LensAdapter. */
export interface LensRenderRequest<TSpec = unknown> {
  /** Lens-specific shot or scene specification (or path to JSON spec). */
  spec: TSpec;
  /** Output directory where the rendered MP4 and metadata are written. */
  outDir: string;
  /** Output MP4 filename (defaults to `<lens-id>-shot.mp4`). */
  mp4Name?: string;
  /** Optional audio WAV/AAC path to mux into the output MP4. */
  audioPath?: string;
  /** Optional darkroom finishing preset applied after lens rendering. */
  darkroomPreset?: DarkroomPresetId;
  /** Optional opt-in plate provider (defaults to agent-handover local plates). */
  plateProvider?: LensPlateProvider;
  /** Optional base directory for resolving relative plate asset paths. */
  assetBaseDir?: string;
}

/** Standardized render output returned by every LensAdapter. */
export interface LensRenderResult {
  lensId: string;
  mp4Path: string;
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  durationSec: number;
  darkroomPreset: DarkroomPresetId | null;
  /** Optional lens-specific diagnostic metrics (e.g. non-blank frames, average motion delta). */
  metrics?: Record<string, number | string | boolean>;
}

/** Metadata descriptor for one pluggable Lens folder. */
export interface LensDescriptor {
  id: string;
  lensNumber: number;
  /** What this Lens says about itself in the toolbox. */
  card: ToolCard;
  folderPath: string;
  playbookPath: string;
  referencesDir: string;
  optional: boolean;
}

/** Pluggable Lens contract implemented by every folder under backend/cinema/lenses/<lens-id>/. */
export interface LensAdapter<TSpec = unknown> {
  readonly descriptor: LensDescriptor;
  /** Checks whether this Lens can render in the current environment (never throws). */
  checkAvailability: () => Promise<LensAvailability>;
  /** Renders a shot or scene spec to an H.264 MP4 (optionally finished through darkroom). */
  render: (request: LensRenderRequest<TSpec>) => Promise<LensRenderResult>;
}
