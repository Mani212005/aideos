/**
 * File Description: Writes a JSON file whole or not at all, through a temp file and a rename. It sits below the stores that save records, so any of them can use it without importing the others.
 * Inputs and outputs: a file path and a JSON value -> the file on disk, never half written.
 * Used by: backend/designSpec/buildRecord.ts, backend/designSpec/build.ts, backend/channels/store.ts, backend/vision/store.ts, backend/reelCut/build.ts, backend/filmApproval/record.ts.
 */

import fs from "node:fs";
import path from "node:path";

/** Writes JSON through a temp file and a rename, so a reader never sees a torn file. */
export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n");
  fs.renameSync(temp, file);
}

/**
 * Replaces a file by a copy of another, through a temp file and a rename, or removes it when the source is not there. Where the file
 * system can, the copy shares the bytes and takes no room. With `skipEqual` a target that already holds the same bytes is left untouched
 * (its time stays), without it the target is always written again.
 */
export function copyFileAtomic(from: string, to: string, skipEqual = false): void {
  if (!fs.existsSync(from)) return fs.rmSync(to, { force: true });
  if (skipEqual && fs.existsSync(to) && fs.readFileSync(from).equals(fs.readFileSync(to))) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temp = `${to}.${process.pid}.tmp`;
  fs.copyFileSync(from, temp, fs.constants.COPYFILE_FICLONE);
  fs.renameSync(temp, to);
}
