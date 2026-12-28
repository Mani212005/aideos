/**
 * File Description: The one place that takes the sha256 of bytes, text or a file, as lowercase hex.
 * Inputs and outputs: bytes, text or a file path -> a 64-character hex digest.
 * Used by: backend/assets/tagging.ts, backend/audio/voiceBooth/takeWords.ts, backend/audioLibrary/library.ts, backend/beatTiming/record.ts, backend/blocking/hash.ts, backend/cinema/evidence.ts, backend/filmAcceptance/store.ts, backend/pictures/png.ts, backend/reelCut/keptLook.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";

/** sha256 of some bytes or text, as lowercase hex. */
export function sha256Hex(data: Uint8Array | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** sha256 of a whole file read at once, as lowercase hex. A missing file throws. */
export function sha256File(file: string): string {
  return sha256Hex(fs.readFileSync(file));
}

/** sha256 of a file read in 4 MiB pieces, so a large file is never held whole; as lowercase hex. A missing file throws. */
export function sha256FileChunked(file: string): string {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
    for (let read = fs.readSync(fd, buffer, 0, buffer.length, null); read > 0; read = fs.readSync(fd, buffer, 0, buffer.length, null)) hash.update(buffer.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** sha256 of a file streamed without blocking, so a large rendered video or a model download is never loaded whole; as lowercase hex. */
export async function sha256FileStreamed(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex");
}
