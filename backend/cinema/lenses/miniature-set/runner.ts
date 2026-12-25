/**
 * File Description: Optional Lens 03 (miniature-set) availability-checked adapter stub for Baku (`ba`) and Blender.
 * Inputs and outputs: MiniatureSetSpec -> availability-gated error or future bridge invocation, zero hard dependencies.
 * Used by: backend/cinema/lenses/registry.ts.
 */

import path from "node:path";
import type { LensAdapter, LensAvailability, LensRenderRequest, LensRenderResult } from "../types";
import { probeMiniatureSetTools } from "./kit";

/** Input specification for optional Lens 03 (miniature-set) diorama shots. */
export interface MiniatureSetSpec {
  engine: "baku" | "blender";
  scenePath: string;
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
}

const LENS_DIR = __dirname;

// Reports whether Baku (`ba`) or Blender (`blender`) is installed on this machine.
async function checkMiniatureSetAvailability(): Promise<LensAvailability> {
  return probeMiniatureSetTools();
}

// Rejects cleanly when optional tools are absent or when the bridge is invoked as a stub.
async function renderMiniatureSet(request: LensRenderRequest<MiniatureSetSpec>): Promise<LensRenderResult> {
  const avail = await checkMiniatureSetAvailability();
  if (!avail.available) {
    throw new Error(avail.reason);
  }
  const engine = request.spec?.engine ?? "baku";
  throw new Error(
    `miniature-set (${engine}) external bridge is an optional stub in Phase 1B. Use live-stage, expressive-2d, or painters-desk for built-in rendering.`,
  );
}

/** Lens 03 adapter: optional Baku / Blender availability-checked stub. */
export const miniatureSetLens: LensAdapter<MiniatureSetSpec> = {
  descriptor: {
    id: "miniature-set",
    lensNumber: 3,
    card: {
      id: "look/miniature-set", name: "Miniature set",
      does: "A tabletop model world filmed with a small camera.",
      goodFor: "toy-like cities, dioramas",
      notFor: "any film today",
      use: "not built: its renderer always stops with an error", reach: "none", direction: "cinema",
    },
    folderPath: LENS_DIR,
    playbookPath: path.join(LENS_DIR, "PLAYBOOK.md"),
    referencesDir: path.join(LENS_DIR, "references"),
    optional: true,
  },
  checkAvailability: checkMiniatureSetAvailability,
  render: renderMiniatureSet,
};
