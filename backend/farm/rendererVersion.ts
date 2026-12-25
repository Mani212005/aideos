/**
 * File Description: The renderer version that goes into a task spec: a short digest of the native renderer binary, so a rebuilt renderer never serves an old cache entry.
 * Inputs and outputs: a binary path -> "native:<first 16 hex digits of its SHA-256>".
 * Used by: scripts/farm.ts (submit command) and the farm tests.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import { nativeRendererBinary } from "../nativeRenderer";

/** The renderer version of a native binary. */
export function nativeRendererVersion(binary: string = nativeRendererBinary()): string {
  return `native:${createHash("sha256").update(fs.readFileSync(binary)).digest("hex").slice(0, 16)}`;
}
