/**
 * File Description: Writes an uploaded timeline media file into the media folder without ever overwriting a file that is already there. A new name is written as is; the same name with the same bytes is a no-op that reuses the file; the same name with different bytes is stored under a name that carries the first 8 hex digits of its sha256 (the same bytes uploaded again land on the same versioned name, so a repeat is a no-op too).
 * Inputs and outputs: a media directory, a safe file name and the file bytes -> the name the bytes are stored under and whether anything was written.
 * Used by: backend/server/routes/media.ts (POST /api/media/upload), the upload store tests.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Where an upload landed. */
export interface StoredUpload {
  /** The file name the bytes are stored under (the requested name, or its versioned name). */
  name: string;
  /** False when a file with these exact bytes was already stored under `name`. */
  written: boolean;
  /** True when the requested name was taken by different bytes and `name` is a versioned name. */
  versioned: boolean;
}

/** The versioned name of `name` for bytes with this sha256: `stem-<8 hex>.ext`. */
export function versionedName(name: string, sha256: string): string {
  const ext = path.extname(name);
  return `${name.slice(0, name.length - ext.length)}-${sha256.slice(0, 8)}${ext}`;
}

// Writes the bytes to `file` only when nothing is there yet; returns false when the file already exists (the exclusive flag makes this race-free).
function writeNew(file: string, bytes: Buffer): boolean {
  try {
    fs.writeFileSync(file, bytes, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

// True when the file at `file` holds exactly `bytes`.
function holds(file: string, bytes: Buffer): boolean {
  try {
    return fs.statSync(file).size === bytes.length && fs.readFileSync(file).equals(bytes);
  } catch {
    return false;
  }
}

/** Stores uploaded bytes in `dir` under `name` or a versioned name, never replacing an existing file. */
export function storeUploadedMedia(dir: string, name: string, bytes: Buffer): StoredUpload {
  fs.mkdirSync(dir, { recursive: true });
  const first = path.join(dir, name);
  if (writeNew(first, bytes)) return { name, written: true, versioned: false };
  if (holds(first, bytes)) return { name, written: false, versioned: false };
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const alternative = versionedName(name, sha256);
  const second = path.join(dir, alternative);
  if (writeNew(second, bytes)) return { name: alternative, written: true, versioned: true };
  if (holds(second, bytes)) return { name: alternative, written: false, versioned: true };
  throw new Error(`${alternative} already exists with different bytes; refusing to overwrite it`);
}
