/**
 * File Description: Compares a Voice Booth master with the attached narration.
 * Inputs and outputs: two file paths -> whether the files are identical.
 * Used by: backend/preview/voiceBoothRoutes.ts.
 */

import fs from "node:fs";

// True when two files hold exactly the same bytes.
export function sameBytes(a: string, b: string): boolean {
  return fs.statSync(a).size === fs.statSync(b).size && fs.readFileSync(a).equals(fs.readFileSync(b));
}
