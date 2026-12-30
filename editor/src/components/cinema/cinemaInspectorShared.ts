/**
 * File Description: Shared data types, focus-ring class constant, and palette colour helper for the Cinema Shot Inspector modules.
 * Inputs and outputs: Manifest ColorSpec -> CSS colour strings, shared inspector types, and the shared focus-ring class constant.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx, useCinemaInspectorState.ts, useCinemaShotStills.ts, CinemaCaptionInput.tsx, CinemaInspectorHeader.tsx, CinemaShotScrubber.tsx, CinemaStillStage.tsx, CinemaShotBar.tsx, CinemaLookTab.tsx, CinemaCueTab.tsx, CinemaTextTab.tsx.
 */

import type { ColorSpec } from "../../../../backend/cinema/schema";
import { rgbTupleToCss } from "../../../../src/dl/cinemaPresets";

export interface ShotClipResult {
  key: string;
  url: string;
  shotId: string;
  frameCount: number;
  renderMs: number;
  backend: "metal" | "software";
}

export interface CachedStillEntry {
  url: string;
  sig: string;
  loading: boolean;
  frameIndex?: number;
}

export type InspectorTab = "look" | "cue" | "text";

export interface CaptionDraft {
  id: string;
  text: string;
}

export const CINEMA_FOCUS_RING =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-select";

// Converts a manifest palette ColorSpec (hex string or normalized RGB triplet) into a CSS colour.
export function colorSpecToCss(spec: ColorSpec | undefined): string {
  if (!spec) return "var(--nb-sunken-3)";
  return typeof spec === "string" ? spec : rgbTupleToCss(spec);
}
