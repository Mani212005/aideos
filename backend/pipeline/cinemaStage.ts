/**
 * File Description: The Cinema-only branch of runProduction: writes the Cinema look brief, plans
 * each requested Cinema format with draft-gate reporting, records assembly and cached outputs on
 * draft-only runs, renders Cinema plans, and delegates to verification.
 * Inputs and outputs: plain Cinema branch inputs and stage runner callbacks -> ProductionResult.
 * Used by: backend/pipeline/run.ts.
 */

import type { CinemaLookPreset } from "../../src/dl/cinemaPresets";
import type { ProductionControls } from "../../src/dl/productionControls";
import type { DarkroomPresetId } from "../cinema/darkroom/presets";
import { formatGateReport } from "../exportGate";
import { cinemaBrief, planCinema, type CinemaPlan } from "./cinema";
import { renderCinemaPlans } from "./renderStage";
import { isInputNeeded, stageFingerprint, type InputNeeded } from "./runMachine";
import type { ProductionFormat, ProductionResult, ProductionStage, RenderedOutput } from "./types";
import type { ExportedOutput } from "./verifyStage";

/** Inputs for executing the Cinema-only pipeline path after narration finishes. */
export interface RunCinemaBranchInput {
  slug: string;
  pkgDir: string;
  outDir: string;
  customOutDir: boolean;
  script: string;
  formats: ProductionFormat[];
  cinemaPreset?: CinemaLookPreset;
  channelDarkroom?: DarkroomPresetId;
  production?: ProductionControls;
  exportCinema: boolean;
  previousOutputs: RenderedOutput[];
  shouldStop: (stage: ProductionStage) => boolean;
  runStage: <T>(
    stage: ProductionStage,
    inputFingerprint: string,
    cached: () => T | null | Promise<T | null>,
    work: () => Promise<T | InputNeeded>,
  ) => Promise<T | InputNeeded>;
  runPlainStage: <T>(
    stage: ProductionStage,
    inputFingerprint: string,
    cached: () => T | null | Promise<T | null>,
    work: () => Promise<T>,
  ) => Promise<T>;
  onProgress: (stage: ProductionStage, message: string) => void;
  onPrimaryPlan: (plan: CinemaPlan) => void;
  saveCachedOutputs: (outputs: RenderedOutput[]) => void;
  setRenderedOutputs: (outputs: RenderedOutput[]) => void;
  buildResult: (stoppedAfter?: ProductionStage) => ProductionResult;
  finishOutputs: (identity: string, outputs: ExportedOutput[]) => Promise<ProductionResult>;
}

/** Runs the Cinema-only pipeline stages (look, design/reel, assemble, render, verify). */
export async function runCinemaBranch(input: RunCinemaBranchInput): Promise<ProductionResult> {
  const {
    slug, pkgDir, outDir, customOutDir, script, formats, cinemaPreset, channelDarkroom, production,
    exportCinema, previousOutputs, shouldStop, runStage, runPlainStage, onProgress,
    onPrimaryPlan, saveCachedOutputs, setRenderedOutputs, buildResult, finishOutputs,
  } = input;

  const brief = await runPlainStage("look", stageFingerprint(formats, script, cinemaPreset?.id ?? null, channelDarkroom ?? null), () => null,
    async () => cinemaBrief(pkgDir, formats, cinemaPreset, production, channelDarkroom));
  if (shouldStop("look")) return buildResult("look");

  const plans: CinemaPlan[] = [];
  for (const format of formats) {
    const stage = format === "long" ? "design" : "reel";
    const plan = await runStage<CinemaPlan>(stage, stageFingerprint(format, brief), () => null,
      async () => planCinema(slug, format, format === "reel" && formats.includes("long"), cinemaPreset, production, channelDarkroom));
    if (isInputNeeded(plan)) return { ...buildResult(), status: plan.status, nextSteps: plan.nextSteps };
    plans.push(plan);
    if (plans.length === 1) onPrimaryPlan(plan);
    // What the draft already breaks is said now, while it is cheap to fix; only a passing film is exported.
    if (plan.draftGate.checks.some((check) => check.status === "fail")) onProgress(stage, formatGateReport(plan.draftGate));
    if (shouldStop(stage)) return buildResult(stage);
  }

  const identity = stageFingerprint(plans.map((plan) => plan.inputHash), outDir);
  await runPlainStage("assemble", identity, () => null, async () => plans);
  if (!exportCinema || shouldStop("assemble")) {
    // Keep matching cache entries across a draft-only pass without exposing them as new exports.
    saveCachedOutputs(previousOutputs.filter((output) => plans.some((plan) =>
      output.format === plan.format && output.cinema?.inputHash === plan.inputHash)));
    return buildResult("assemble");
  }

  const outputResults = await runPlainStage("render", identity, () => null, async () => {
    const outputs = await renderCinemaPlans({ plans, outDir, previousOutputs, noReplace: customOutDir });
    setRenderedOutputs(outputs);
    return outputs;
  });
  if (shouldStop("render")) return buildResult("render");
  return await finishOutputs(identity, outputResults.map((output, index) => ({ output, storySec: plans[index].durationSec })));
}
