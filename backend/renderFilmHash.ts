/**
 * File Description: Identifies the exact film data used by a native export.
 * Inputs and outputs: Film data -> a stable digest independent of key order.
 * Used by: renderJob.ts and exportGate/index.ts.
 */
import { createHash } from "node:crypto";
import type { Film } from "../src/dl/schema";

/** Hashes canonical film content so object key order does not change provenance. */
export function renderFilmHash(film: Film): string {
  return createHash("sha256")
    .update(
      JSON.stringify(film, (_key, value) => {
        if (value && typeof value === "object" && !Array.isArray(value))
          return Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          );
        return value;
      }),
    )
    .digest("hex");
}
