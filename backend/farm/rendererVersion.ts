/**
 * File Description: The renderer version that goes into a task spec: a short digest of the native renderer binary, so a rebuilt renderer never serves an old cache entry.
 * Inputs and outputs: a binary path -> "native:<first 16 hex digits of its SHA-256>".
 * Used by: scripts/farm.ts (submit command) and the farm tests.
 */

import fs from "node:fs";
import { nativeRendererBinary } from "../nativeRenderer";
import { sha256Hex } from "../sha256";

/** The renderer version of a native binary. */
export function nativeRendererVersion(binary: string = nativeRendererBinary()): string {
  return `native:${sha256Hex(fs.readFileSync(binary)).slice(0, 16)}`;
}
