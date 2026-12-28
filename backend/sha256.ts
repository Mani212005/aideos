/**
 * File Description: The one place that takes the sha256 of bytes, text or a file, as lowercase hex.
 * Inputs and outputs: bytes, text or a file path -> a 64-character hex digest.
 * Used by: backend/assets/tagging.ts, backend/audio/voiceBooth/takeWords.ts, backend/audioLibrary/library.ts, backend/beatTiming/record.ts, backend/blocking/hash.ts, backend/cinema/evidence.ts, backend/filmAcceptance/store.ts, backend/pictures/png.ts, backend/reelCut/keptLook.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";

/** sha256 of some bytes or text, as lowercase hex. */
export function sha256Hex(data: Uint8Array | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** sha256 of a whole file read at once, as lowercase hex. A missing file throws. */
export function sha256File(file: string): string {
  return sha256Hex(fs.readFileSync(file));
}
