/**
 * File Description: Environment probe for optional Lens 03 (miniature-set) external tools (Baku `ba` and Blender `blender`).
 * Inputs and outputs: Optional custom binary checker -> LensAvailability summary with per-tool flags.
 * Used by: backend/cinema/lenses/miniature-set/runner.ts and backend/cinema/lenses/lenses.test.ts.
 */

import { spawnSyncBounded } from "../../../../proc";
import type { LensAvailability } from "../../types";

/** Injectable binary probe function for deterministic unit testing without host tool assumptions. */
export type BinaryCheckFn = (binaryName: string) => boolean;

// Checks whether a command-line binary is installed and executable on PATH.
export function defaultBinaryExists(binaryName: string): boolean {
  const res = spawnSyncBounded("which", [binaryName], { timeout: 2_000, encoding: "utf8" });
  return res.status === 0 && String(res.stdout ?? "").trim().length > 0;
}

// Probes Baku (`ba`) and Blender (`blender`) availability for Lens 03 without requiring either to be installed.
export function probeMiniatureSetTools(checkBinary: BinaryCheckFn = defaultBinaryExists): LensAvailability {
  const hasBaku = checkBinary("ba");
  const hasBlender = checkBinary("blender");
  const available = hasBaku || hasBlender;
  const found: string[] = [];
  if (hasBaku) found.push("ba (Baku)");
  if (hasBlender) found.push("blender (Blender)");

  return {
    available,
    reason: available
      ? `Optional miniature-set tools detected: ${found.join(", ")}.`
      : "Optional Lens 03 (miniature-set) is unavailable: neither Baku (`ba`) nor Blender (`blender`) was found on PATH.",
    toolsChecked: {
      ba: hasBaku,
      blender: hasBlender,
    },
  };
}
