/**
 * File Description: Portrait (9:16) Cinema frame layout derived from the shared platform rules: the caption card at the bottom of the
 * reel caption safe zone (entrance rise included), the focal subject band between the top HUD and the caption, and the set-extension
 * band under the platform bottom chrome that scene art fills so the whole frame is used while nothing key sits under the platform UI.
 * Inputs and outputs: reference frame size -> caption placement options and layout bands in reference pixels.
 * Used by: backend/cinema/scenes/cartridgeSwap.ts, backend/cinema/portraitLayout.test.ts (rule documented in docs/PRODUCTION_PIPELINE.md).
 */

import { REEL_CAPTION_SAFE_ZONE } from "../../src/dl/fullScreenHeroLayout";
import { PORTRAIT_HUD_ZONES } from "../../src/dl/hudZones";
import { CAPTION_ENTRANCE_RISE_PX } from "./craft/math3d";

/** Caption text height on a portrait reel, as a share of frame width (52 px at 1080 wide, above the 45 px house minimum). */
export const PORTRAIT_CAPTION_TEXT_RATIO = 52 / 1080;
/** Clearance kept between the caption card and the edges of the reel caption safe zone, px at 1080 wide. */
const CAPTION_SAFE_MARGIN_PX = 4;
/** Clearance between the focal subject band and the caption card, px at 1080 wide. */
const SUBJECT_CAPTION_GAP_PX = 10;

/** Caption placement options for CinemaStageBuilder.caption on a portrait frame. */
export interface PortraitCaptionPlacement {
  x: number;
  y: number;
  maxHeight: number;
  maxWidth: number;
  padX: number;
  padY: number;
}

/** Portrait frame bands in reference pixels (y grows downward). */
export interface PortraitLayoutBands {
  /** Bottom edge of the platform top header (nothing key above it). */
  topHudBottom: number;
  /** Top edge of the platform bottom chrome (nothing key below it; scene art may continue under it). */
  bottomChromeTop: number;
  /** Lowest y any caption card may reach, entrance rise included (bottom of the reel caption safe zone). */
  captionBottomLimit: number;
  /** Top edge of the caption card when it is fully risen into place. */
  captionTop: number;
  /** Lowest y the focal subject may reach so it stays clear of the caption card. */
  subjectBottom: number;
}

// Validates a reference frame size before any layout math runs on it.
function assertFrame(refWidth: number, refHeight: number): void {
  if (!Number.isFinite(refWidth) || !Number.isFinite(refHeight) || refWidth <= 0 || refHeight <= 0) {
    throw new Error(`portrait layout needs a positive frame size, got ${refWidth}x${refHeight}`);
  }
}

// Places the caption card centred in the reel caption safe zone horizontally and as low as the zone allows, entrance rise included.
export function portraitCaptionPlacement(refWidth: number, refHeight: number): PortraitCaptionPlacement {
  assertFrame(refWidth, refHeight);
  const unit = refWidth / 1080;
  const safe = REEL_CAPTION_SAFE_ZONE;
  const maxHeight = Math.round(refWidth * PORTRAIT_CAPTION_TEXT_RATIO);
  const padX = Math.round(52 * unit);
  const padY = Math.round(36 * unit);
  const margin = CAPTION_SAFE_MARGIN_PX * unit;
  const zoneWidth = (safe.right - safe.left) * refWidth;
  const maxWidth = Math.floor(zoneWidth - padX - 2 * margin);
  const boxH = maxHeight + padY;
  const bottomLimit = Math.floor(safe.bottom * refHeight);
  const y = Math.floor(bottomLimit - margin - CAPTION_ENTRANCE_RISE_PX * unit - boxH / 2);
  return { x: Math.round(safe.centerX * refWidth), y, maxHeight, maxWidth, padX, padY };
}

// Computes the portrait layout bands from the shared platform HUD zones and the caption placement.
export function portraitLayoutBands(refWidth: number, refHeight: number): PortraitLayoutBands {
  const caption = portraitCaptionPlacement(refWidth, refHeight);
  const zone = (id: string) => {
    const found = PORTRAIT_HUD_ZONES.find((z) => z.id === id);
    if (!found) throw new Error(`missing portrait HUD zone "${id}"`);
    return found;
  };
  const captionTop = Math.round(caption.y - (caption.maxHeight + caption.padY) / 2);
  return {
    topHudBottom: Math.round(zone("top").y1 * refHeight),
    bottomChromeTop: Math.round(zone("bottomChrome").y0 * refHeight),
    captionBottomLimit: Math.floor(REEL_CAPTION_SAFE_ZONE.bottom * refHeight),
    captionTop,
    subjectBottom: captionTop - Math.round(SUBJECT_CAPTION_GAP_PX * (refWidth / 1080)),
  };
}
