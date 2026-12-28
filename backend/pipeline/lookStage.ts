/**
 * File Description: The look stage of runProduction: hashes look inputs for resume checks, reuses
 * checked look plans on disk, compiles the text-only skeleton film while keeping edits and sound,
 * runs look planning, and returns either the accepted LookPlan or needs_look.
 * Inputs and outputs: plain look stage inputs (slug, script, narration spine, title, mode, compile/delivery options, progress callback) -> LookPlan | false or InputNeeded, plus remade Film and warnings.
 * Used by: backend/pipeline/run.ts.
 */

import path from "path";
import type { ProductionControls } from "../../src/dl/productionControls";
import type { Film } from "../../src/dl/schema";
import { readCheckedLookPlan } from "../designSpec/build";
import { designDir } from "../designSpec/buildRecord";
import { planFilmLook, type DesignFilmOptions } from "../designSpec/designer";
import { writeLookMd } from "../lookPlan/render";
import type { LookPlan } from "../lookPlan/schema";
import type { SegmentAudioInfo } from "../pcm";
import { compileFilmFromScreenplayAsync, type DesignOptions } from "./design";
import { readFilm } from "./filmStore";
import { inputNeeded, stageFingerprint, type InputNeeded } from "./runMachine";
import { remakeStageFilm } from "./stageFilm";
import type { DesignMode, ProductionFormat } from "./types";

/** Inputs that decide whether a previous look plan can be reused. */
export interface LookFingerprintInput {
  script: string;
  shotDurations: number[];
  title: string;
  mode: DesignMode;
  stageControls?: ProductionControls & { formats: ProductionFormat[] };
}

/** Inputs to check whether a cached look plan on disk can be reused. */
export interface CachedLookInput {
  slug: string;
  mode: DesignMode;
}

/** Inputs for running the canvas/hybrid look stage. */
export interface RunLookStageInput {
  slug: string;
  script: string;
  shotDurations: number[];
  narrationSegments: SegmentAudioInfo[];
  mode: DesignMode;
  compileOptions: DesignOptions;
  delivery: DesignFilmOptions;
  ownRecording: boolean;
  onProgress: (message: string) => void;
}

/** Result of running the look stage: either the accepted look plan (or false in templates mode) or a needs_look stop. */
export type RunLookStageResult =
  | { plan: LookPlan | false; film?: Film; warnings: string[] }
  | { inputNeeded: InputNeeded; film?: Film; warnings: string[] };

/** Computes the cache fingerprint for the look stage. */
export function lookFingerprint(input: LookFingerprintInput): string {
  const { script, shotDurations, title, mode, stageControls } = input;
  return stageFingerprint(script, shotDurations, title, mode, ...(stageControls ? [stageControls] : []));
}

/** Reuses a checked look plan on disk, writing LOOK.md when present, or returns false in templates mode. */
export function checkCachedLook(input: CachedLookInput): LookPlan | false | null {
  if (input.mode === "templates") return false;
  const film = readFilm(input.slug);
  const plan = film ? readCheckedLookPlan(film).plan : undefined;
  if (plan) writeLookMd(input.slug);
  return plan ?? null;
}

/** Runs the look stage: writes the skeleton film while keeping edits/sound, plans the look, and returns the plan or needs_look. */
export async function runLookStage(input: RunLookStageInput): Promise<RunLookStageResult> {
  const { slug, script, shotDurations, narrationSegments, mode, compileOptions, delivery, ownRecording, onProgress } = input;
  if (mode === "templates") return { plan: false, warnings: [] };
  const warnings: string[] = [];
  const skeleton = await compileFilmFromScreenplayAsync(script, narrationSegments, shotDurations, {
    ...compileOptions, textOnly: true, maxFootageShots: 0,
  });
  const remade = remakeStageFilm({ slug, film: skeleton.film, ownRecording, onProgress });
  if (remade.warning) warnings.push(remade.warning);
  const outcome = await planFilmLook(slug, { ...delivery, onProgress });
  if (!outcome.plan) {
    warnings.push(outcome.note, ...outcome.errors);
    return {
      inputNeeded: inputNeeded("needs_look", [
        `Read ${path.join(designDir(slug), "LOOK_BRIEF.md")}`,
        `Write ${path.join(designDir(slug), "look.json")}`,
        `Run aideos look check ${slug}`,
        "Re-run the same command to continue.",
      ], outcome.note),
      film: remade.film,
      warnings,
    };
  }
  return { plan: outcome.plan, film: remade.film, warnings };
}
