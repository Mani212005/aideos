/**
 * File Description: Writes a file (JSON, text or bytes) whole or not at all, through a temp file and a rename. It sits below the stores that save records, so any of them can use it without importing the others.
 * Inputs and outputs: a file path and a JSON value, text or bytes -> the file on disk, never half written.
 * Used by: backend/designSpec/buildRecord.ts, backend/designSpec/build.ts, backend/channels/store.ts, backend/vision/store.ts, backend/reelCut/build.ts, backend/filmApproval/record.ts.
 */

import fs from "node:fs";
import path from "node:path";

/** Writes text or bytes through a temp file and a rename, so a reader never sees a torn file. The folder is made when it is missing. */
export function writeFileAtomic(file: string, contents: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, contents);
  fs.renameSync(temp, file);
}

/** Writes JSON through a temp file and a rename, so a reader never sees a torn file. */
export function writeJsonAtomic(file: string, value: unknown): void {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + "\n");
}
