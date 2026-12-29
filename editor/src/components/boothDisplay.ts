/**
 * File Description: Formats delivery cues and reading times for the Voice Booth.
 * Inputs and outputs: A cue or duration in seconds -> a badge tone or short duration label.
 * Used by: Voice Booth script and recording steps.
 */

import type { DeliveryCue } from "../../../backend/audio/voiceBooth/teleprompterDecks";

// Picks a semantic Studio Badge tone for a plain-English delivery cue.
export function cueBadgeTone(cue: DeliveryCue): "select" | "warn" | "success" | "quiet" {
  if (cue === "CURIOUS - LEAN IN") return "select";
  if (cue === "PUNCHLINE" || cue === "EMPHASIZE") return "warn";
  if (cue === "SHORT PAUSE") return "success";
  return "quiet";
}

// Formats seconds into a short human-readable duration like "1m 12s" or "38s".
export function formatSec(sec: number): string {
  const rounded = Math.max(0, Math.round(sec));
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}
