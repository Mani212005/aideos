/**
 * File Description: The render stage of runProduction: builds the render cache key parts, checks
 * whether cached deliverables can be reused, runs the delivery and export gates, renders native
 * canvas formats and Cinema plans, and writes description credits.
 * Inputs and outputs: plain render stage inputs (assembled films, formats, paths, previous outputs, progress callback) -> rendered outputs, freshly gated formats, and warnings.
 * Used by: backend/pipeline/run.ts.
 */

import fs from "fs";
import path from "path";
import type { Film } from "../../src/dl/schema";
import { deliveryRoot, hasDeliveredMaster } from "../deliveredMaster";
import { assertVideoDeliverable } from "../deliveryGround";
import { environment } from "../env";
import { assertFilmsFinished, ExportGateError } from "../exportGate";
import { writeDescriptionCredits } from "../masterAudio";
import { createNativeRenderer } from "../nativeRenderer";
import { reelForRender } from "../reelCut/store";
import { createRenderJob, type Renderer, type RenderServices } from "../renderJob";
import type { CinemaPlan } from "./cinema";
import { renderCinemaOutput } from "./render";
import type { ProductionFormat, RenderedOutput } from "./types";

/** Inputs that decide whether a previous render can be reused. */
export interface RenderFingerprintInput {
  assembled: Film;
  reelFilm: Film | false;
  formats: ProductionFormat[];
  reelPlan?: CinemaPlan;
  outDir: string;
  deliver: boolean;
  renderFrames?: [number, number];
}

/** Inputs to check whether cached render outputs on disk satisfy the current run. */
export interface RenderCacheInput {
  savedOutputs: RenderedOutput[];
  formats: ProductionFormat[];
  deliver: boolean;
  reelPlan?: CinemaPlan;
}

/** Outcome of checking cached outputs: either full reuse or a reusable long output beside an independent reel. */
export interface RenderCacheCheck {
  cached: RenderedOutput[] | null;
  reusableLong?: RenderedOutput;
}

/** Inputs for rendering the canvas and hybrid formats of a run. */
export interface RenderFilmInput {
  slug: string;
  pkgDir: string;
  assembled: Film;
  reelFilm: Film | false;
  reelPlan?: CinemaPlan;
  formats: ProductionFormat[];
  outDir: string;
  customOutDir: boolean;
  deliver: boolean;
  renderFrames?: [number, number];
  reusableLong?: RenderedOutput;
  previousOutputs: RenderedOutput[];
  onProgress: (message: string, progress?: number) => void;
  /** Optional dependency overrides for unit testing the render stage without spawning the native renderer. */
  renderDeps?: {
    renderer?: Renderer;
    services?: RenderServices;
    checkDeliverable?: typeof assertVideoDeliverable;
    checkFinished?: typeof assertFilmsFinished;
  };
}

/** Result of rendering the canvas and hybrid formats of a run. */
export interface RenderFilmResult {
  outputs: RenderedOutput[];
  /** Formats whose render job ran the export gate in this run; reused videos are held to it again in verify. */
  gated: ProductionFormat[];
  warnings: string[];
}

/** Inputs for rendering a Cinema-only run's plans. */
export interface RenderCinemaPlansInput {
  plans: CinemaPlan[];
  outDir: string;
  previousOutputs: RenderedOutput[];
  noReplace: boolean;
}

/** Builds the ordered fingerprint inputs for the canvas/hybrid render stage. */
export function renderFingerprintParts(input: RenderFingerprintInput): unknown[] {
  const stageBackend = environment.AIDEOS_STAGE_BACKEND;
  return [
    input.assembled,
    input.reelFilm,
    input.formats,
    [],
    "master-audio-v1",
    ...(input.reelPlan ? ["independent-cinema"] : []),
    // Keep the existing CPU identity and distinguish explicit Vulkan renders on resume.
    ...(stageBackend === undefined || stageBackend === "cpu" ? [] : [{ stageBackend }]),
    input.deliver ? deliveryRoot() : input.outDir,
    input.deliver,
    // Partial renders have a separate cache identity.
    ...(input.renderFrames ? [input.renderFrames] : []),
  ];
}

/** Checks whether the previously saved outputs still exist on disk and satisfy the requested formats. */
export async function checkCachedRender(input: RenderCacheInput): Promise<RenderCacheCheck> {
  const cached = input.savedOutputs.filter((o) => input.formats.includes(o.format));
  if (cached.length !== input.formats.length || cached.some((o) => !o.cinema && !fs.existsSync(o.path))) return { cached: null };
  if (input.deliver && !(await Promise.all(cached.filter((output) => !output.cinema).map(hasDeliveredMaster))).every(Boolean)) {
    return { cached: null };
  }
  if (input.reelPlan) {
    return { cached: null, reusableLong: cached.find((output) => output.format === "long") };
  }
  return { cached };
}

/** Runs the Cinema-only render stage after checking every plan's draft gate. */
export async function renderCinemaPlans(input: RenderCinemaPlansInput): Promise<RenderedOutput[]> {
  const refused = input.plans.filter((plan) => plan.draftGate.checks.some((check) => check.status === "fail"));
  if (refused.length) throw new ExportGateError(refused.map((plan) => plan.draftGate));
  const outputs: RenderedOutput[] = [];
  for (const plan of input.plans) {
    const previous = input.previousOutputs.find((item) => item.format === plan.format);
    outputs.push(await renderCinemaOutput(plan, input.outDir, previous, input.noReplace));
  }
  return outputs;
}

/** Runs the canvas/hybrid render stage: preflight gates, per-format native or Cinema rendering, and credits. */
export async function renderFilmOutputs(input: RenderFilmInput): Promise<RenderFilmResult> {
  const { slug, pkgDir, assembled, reelFilm, reelPlan, formats, outDir, customOutDir, deliver, renderFrames, reusableLong, previousOutputs, onProgress, renderDeps } = input;
  // Keep the existing all-format deliverable preflight before producing any output.
  const nativeFormats = reelPlan ? formats.filter((format) => format !== "reel") : formats;
  const checkDeliverable = renderDeps?.checkDeliverable ?? assertVideoDeliverable;
  const checkFinished = renderDeps?.checkFinished ?? assertFilmsFinished;
  checkDeliverable(nativeFormats.map((format) => ({ film: format === "reel" ? reelForRender(slug) : assembled, format })));
  if (!renderFrames) {
    if (reelPlan?.draftGate.checks.some((check) => check.status === "fail")) throw new ExportGateError([reelPlan.draftGate]);
    await checkFinished(nativeFormats.map((format) => ({ film: format === "reel" ? reelForRender(slug) : assembled, format })),
      (message) => onProgress(message));
  }
  const produced: RenderedOutput[] = [];
  const gated: ProductionFormat[] = [];
  const warnings: string[] = [];
  for (const format of formats) {
    if (format === "long" && reusableLong) {
      produced.push(reusableLong);
      continue;
    }
    if (format === "reel" && reelPlan) {
      produced.push(await renderCinemaOutput(reelPlan, outDir, previousOutputs.find((o) => o.format === "reel"), customOutDir));
      continue;
    }
    const outputFilm = format === "reel" ? reelForRender(slug) : assembled;
    const outPath = customOutDir ? path.join(outDir, `${slug}-${format}.mp4`) : path.join(outDir, `${format}.mp4`);
    // The native renderer draws every format; a film it cannot draw fails this stage with the reason.
    const renderer = renderDeps?.renderer ?? createNativeRenderer({ onLog: (message, progress) => onProgress(message, progress) });
    const job = createRenderJob({
      film: outputFilm, format, outPath, profile: "final", frames: renderFrames,
      delivery: deliver ? { title: assembled.title } : undefined, noReplace: customOutDir,
    }, renderer, { onLog: (message) => onProgress(message), ...(renderDeps?.services ? { services: renderDeps.services } : {}) });
    const { output, master } = await job.run();
    gated.push(format);
    if (master.status === "skipped") warnings.push(`${format} master skipped: ${master.reason}`);
    produced.push(output);
  }
  writeDescriptionCredits(path.join(pkgDir, "renders"), [assembled, ...(reelFilm ? [reelFilm] : [])]);
  return { outputs: produced, gated, warnings };
}
