/**
 * File Description: Identifies the exact film data used by a native export.
 * Inputs and outputs: Film data -> a stable digest independent of key order.
 * Used by: renderJob.ts and exportGate/index.ts.
 */
import type { Film } from "../src/dl/schema";
import { canonicalJson } from "./canonicalJson";
import { sha256Hex } from "./sha256";

/** Hashes canonical film content so object key order does not change provenance. */
export function renderFilmHash(film: Film): string {
  return sha256Hex(canonicalJson(film));
}
