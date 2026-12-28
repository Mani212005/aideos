/**
 * File Description: The reel stage of runProduction: builds the reel cache key parts, checks
 * whether a cached reel film on disk can be reused, and delivers a condensed or identity reel cut.
 * Inputs and outputs: plain reel stage inputs (slug, pkgDir, format/mode flags, delivery options, progress callback) -> reel Film, false when skipped, or InputNeeded.
 * Used by: backend/pipeline/run.ts.
 */

import fs from "fs";
import path from "path";
import type { Film } from "../../src/dl/schema";
import type { LineSynthesizer } from "../endCard/voice";
import { readReelFilm, reelForRender, reelSourceFingerprint } from "../reelCut/store";
import { deliverReel } from "../reelCut/writer";
import type { DesignLlmCaller, ReelDeliveryMode } from "./deliveryTypes";
import { inputNeeded, type InputNeeded } from "./runMachine";
import type { DesignMode } from "./types";

/** Inputs that decide whether a previous reel cut can be reused. */
export interface ReelFingerprintInput {
  slug: string;
  reelMode: ReelDeliveryMode | DesignMode;
  includesReel: boolean;
  hasCinemaReelPlan: boolean;
}

/** Inputs to check whether a cached reel film on disk can be reused. */
export interface CachedReelInput {
  slug: string;
  pkgDir: string;
  includesReel: boolean;
  hasCinemaReelPlan: boolean;
}

/** Inputs for delivering the canvas/hybrid reel stage. */
export interface RunReelStageInput {
  slug: string;
  includesReel: boolean;
  hasCinemaReelPlan: boolean;
  designMode: DesignMode;
  reelMode?: ReelDeliveryMode;
  skipAgent: boolean;
  agentTimeoutMs?: number;
  llmCaller?: DesignLlmCaller | null;
  synthesize?: LineSynthesizer;
  onProgress: (message: string) => void;
}

/** Builds the ordered fingerprint inputs for the reel stage. */
export function reelFingerprintParts(input: ReelFingerprintInput): unknown[] {
  return [
    reelSourceFingerprint(input.slug),
    input.reelMode,
    input.includesReel,
    ...(input.hasCinemaReelPlan ? ["cinema"] : []),
  ];
}

/** Reuses the built reel film on disk when a previous run finished it, or false when the reel is skipped or Cinema-planned. */
export function checkCachedReel(input: CachedReelInput): Film | false | null {
  if (input.hasCinemaReelPlan || !input.includesReel) return false;
  if (!fs.existsSync(path.join(input.pkgDir, "reel/status.json"))) return null;
  try {
    const film = readReelFilm(input.slug);
    if (!film) return null;
    // Validate the cached reel against render rules, while returning reel/film.json itself so fresh and cached runs match.
    reelForRender(input.slug);
    return film;
  } catch { return null; }
}

/** Runs the reel stage: delivers a passing reel film, returns false when skipped, or halts with needs_reel_cut. */
export async function runReelStage(input: RunReelStageInput): Promise<Film | false | InputNeeded> {
  if (input.hasCinemaReelPlan || !input.includesReel) return false;
  const outcome = await deliverReel(input.slug, {
    mode: input.reelMode ?? (input.designMode === "templates" ? "inline" : input.designMode),
    skipAgent: input.skipAgent,
    agentTimeoutMs: input.agentTimeoutMs,
    llmCaller: input.llmCaller,
    synthesize: input.synthesize,
    onProgress: input.onProgress,
  });
  if (outcome.status === "needs_reel_cut") return inputNeeded(outcome.status, outcome.nextSteps, outcome.note);
  return outcome.film;
}
