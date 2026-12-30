/**
 * File Description: Formats reading times for the Voice Booth.
 * Inputs and outputs: A duration in seconds -> a short human-readable duration label.
 * Used by: Voice Booth script and recording steps.
 */

// Formats seconds into a short human-readable duration like "1m 12s" or "38s".
export function formatSec(sec: number): string {
  const rounded = Math.max(0, Math.round(sec));
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}
