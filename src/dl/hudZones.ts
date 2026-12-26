/**
 * File Description: Single source of truth for portrait YouTube Shorts and Instagram Reels HUD exclusion zones, shared between backend checks and the browser Studio overlay.
 * Inputs and outputs: Normalized exclusion zone definitions -> pixel rects and overlap calculations.
 * Used by: backend/cinema/craft/hudOverlay.ts, backend/cinema/lenses/live-stage/kit/index.ts, editor/src/components/cinema/HudSafeOverlay.tsx.
 */

/** Normalized exclusion zone on a portrait YouTube Shorts / Reels frame. */
export interface HudExclusionZone {
  id: "top" | "rightRail" | "bottomChrome";
  label: string;
  /** Normalized bounds in [0, 1] relative to frame width and height. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  colorRgb: [number, number, number];
}

/** Standard YouTube Shorts / Instagram Reels exclusion zones (top 0-8%, right rail x 87-100% y 40-80%, bottom chrome y 62-100%). */
export const PORTRAIT_HUD_ZONES: readonly HudExclusionZone[] = [
  {
    id: "top",
    label: "TOP HUD 0-8%",
    x0: 0,
    y0: 0,
    x1: 1,
    y1: 0.08,
    colorRgb: [235, 64, 52],
  },
  {
    id: "rightRail",
    label: "ACTION RAIL 87-100%",
    x0: 0.87,
    y0: 0.4,
    x1: 1,
    y1: 0.8,
    colorRgb: [245, 166, 35],
  },
  {
    id: "bottomChrome",
    label: "BOTTOM CHROME 62-100%",
    x0: 0,
    y0: 0.62,
    x1: 1,
    y1: 1,
    colorRgb: [235, 64, 52],
  },
];
