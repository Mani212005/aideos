/**
 * File Description: Style-agnostic LensAdapter contract and shared types for Cinema lenses.
 * Inputs and outputs: Lens render requests -> typed LensRenderResult and LensAvailability records.
 * Used by: backend/cinema/lenses/registry.ts, lens runners, and backend/cinema/lenses/lenses.test.ts.
 */

import type { ToolCard } from "../../../src/toolbox/card";
import type { DarkroomPresetId } from "../darkroom/presets";

/** Runtime availability report for a Lens. */
export interface LensAvailability {
  available: boolean;
  reason: string;
  toolsChecked?: Record<string, boolean>;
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
