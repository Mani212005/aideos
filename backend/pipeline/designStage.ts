/**
 * File Description: The design stage of runProduction: hashes look and design files for resume
 * checks, rebuilds and validates cached designs while protecting hand edits, compiles the screenplay
 * with look treatments, runs design delivery, and returns either the designed film or needs_design.
 * Inputs and outputs: plain design stage inputs (slug, script, narration spine, look plan, compile/delivery options, progress callback) -> designed Film + footage requests or InputNeeded, plus designJudge and warnings.
 * Used by: backend/pipeline/run.ts.
 */

import fs from "fs";
import path from "path";
import type { ProductionControls } from "../../src/dl/productionControls";
import { CEL_TREATMENT } from "../../src/dl/scene/rigs/registry";
import type { Film } from "../../src/dl/schema";
import { buildDesign, formatBuildStatus } from "../designSpec/build";
import { designDir } from "../designSpec/buildRecord";
import { designFilm, serverDesignCaller, type DesignFilmOptions } from "../designSpec/designer";
import { designSpecSchema } from "../designSpec/spec";
import { environment } from "../env";
import { filmEditState } from "../filmAcceptance/store";
import { writeFileAtomic } from "../fsAtomic";
import { designAcceptance, type JudgeState } from "../lookPlan/contract";
import type { LookPlan } from "../lookPlan/schema";
import type { SegmentAudioInfo } from "../pcm";
import { compileFilmFromScreenplayAsync, type DesignOptions, type FootageRequest } from "./design";
import type { DeviceLlmCaller } from "./deviceData";
import { filmFilePath, filmFileRevision, isHandEdited, packageDir, readFilm, StaleFilmError, undoFilm } from "./filmStore";
import { inputNeeded, stageFingerprint, type InputNeeded } from "./runMachine";
import { remakeStageFilm } from "./stageFilm";
import { ProductionError, type DesignMode, type ProductionFormat } from "./types";
import { writeVisualChoices } from "./visualChoices";

/** The last stage identity that took part in the design key. It stays, or every film already made would be designed and rendered again. */
const MADE_WITH_STAGE = "b66a7bd7b49ad846c020514cea0ebc749ec85de8a0dddb0b063f690451c13b43";

// Hashes authored design inputs so a valid SVG or spec edit also reopens downstream production.
function designFilesFingerprint(slug: string): string | null {
  const specFile = path.join(designDir(slug), "design.json");
  if (!fs.existsSync(specFile)) return null;
  const raw = fs.readFileSync(specFile, "utf8");
  try {
    const parsed = designSpecSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return stageFingerprint(raw);
    // Pictures are pinned by sha256 inside design.json itself, so the raw text already covers them.
    const files = [
      ...parsed.data.assets.flatMap((a) => "file" in a && a.file !== undefined ? [a.file] : []),
      ...(parsed.data.background && "file" in parsed.data.background ? [parsed.data.background.file] : []),
    ];
    return stageFingerprint(raw, null, null, null, MADE_WITH_STAGE, CEL_TREATMENT, files.map((file) => {
      const absolute = path.join(packageDir(slug), file);
      return [file, fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : null];
    }));
  } catch { return stageFingerprint(raw); }
}

/** Hashes the look plan so any edit changes the design stage's look input. */
export function lookPlanFingerprint(slug: string): string | null {
  const file = path.join(designDir(slug), "look.json");
  if (!fs.existsSync(file)) return null;
  // The empty list is where a film once named its characters; it keeps the keys of films already made.
  return stageFingerprint(fs.readFileSync(file, "utf8"), []);
}

/** Inputs that decide whether a previous design can be reused. */
export interface DesignFingerprintInput {
  slug: string;
  script: string;
  shotDurations: number[];
  musicFile?: string;
  wantsBroll: boolean;
  mode: DesignMode;
  lookHash: string | null;
  stageControls?: ProductionControls & { formats: ProductionFormat[] };
}

/** Inputs to check whether a cached design on disk can be reused. */
export interface CachedDesignInput {
  slug: string;
  mode: DesignMode;
  savedDesignJudge?: JudgeState;
}

/** Result of reusing a cached design stage. */
export interface CachedDesignResult {
  film: Film;
  footage: FootageRequest[];
}

/** Inputs for running the canvas/hybrid design stage. */
export interface RunDesignStageInput {
  slug: string;
  script: string;
  shotDurations: number[];
  narrationSegments: SegmentAudioInfo[];
  mode: DesignMode;
  look: LookPlan | false;
  compileOptions: DesignOptions;
  delivery: DesignFilmOptions;
  ownRecording: boolean;
  deviceCaller?: DeviceLlmCaller | null;
  onProgress: (message: string) => void;
}

/** Result of running the design stage: either the designed film and footage requests or a needs_design stop. */
export type RunDesignStageResult =
  | { film: Film; footage: FootageRequest[]; designJudge?: JudgeState; warnings: string[] }
  | { inputNeeded: InputNeeded; designJudge?: JudgeState; warnings: string[] };

/** Builds the ordered fingerprint inputs for the design stage. */
export function designFingerprintParts(input: DesignFingerprintInput): unknown[] {
  const { slug, script, shotDurations, musicFile, wantsBroll, mode, lookHash, stageControls } = input;
  return [
    script, shotDurations, musicFile ?? null, wantsBroll, mode, lookHash,
    "look-contract-v1", "default-soundtrack-v1", mode === "templates" ? null : designFilesFingerprint(slug),
    ...(stageControls ? [stageControls] : []),
  ];
}

/** Reuses a previously judged design, rebuilding non-template designs under their original source while protecting hand edits. */
export function checkCachedDesign(input: CachedDesignInput): CachedDesignResult | null {
  const { slug, mode, savedDesignJudge } = input;
  if (!savedDesignJudge || designAcceptance(savedDesignJudge) === "needs_design") return null;
  if (mode !== "templates") {
    try {
      // Rebuild under the source that made the film, so an unchanged design writes an identical film and later stages stay reused.
      const source = readFilm(slug)?.design?.source;
      const status = buildDesign(slug, source === "server-model" || source === "hand-built" ? source : "agent");
      if (status.clashes) throw new ProductionError("design", status.errors.join("; "));
      if (status.state !== "passed") {
        if (filmEditState(packageDir(slug)) === "hand-edited") throw new Error(status.errors.join("; "));
        return null;
      }
    } catch (err) {
      if (err instanceof ProductionError || filmEditState(packageDir(slug)) === "hand-edited") throw err;
      return null;
    }
  }
  const film = readFilm(slug);
  return film && (mode === "templates" || (film.scene && film.design?.source !== "templates"))
    ? { film, footage: [] as FootageRequest[] } : null;
}

/** Runs the design stage: compiles the screenplay, saves base-film and visual choices, delivers the design, and returns the film or needs_design. */
export async function runDesignStage(input: RunDesignStageInput): Promise<RunDesignStageResult> {
  const {
    slug, script, shotDurations, narrationSegments, mode, look, compileOptions,
    delivery, ownRecording, deviceCaller, onProgress,
  } = input;
  const warnings: string[] = [];
  const compiled = await compileFilmFromScreenplayAsync(script, narrationSegments, shotDurations, {
    ...compileOptions,
    ...(look ? { lookPlan: look } : {}),
    deviceCaller: deviceCaller !== undefined ? deviceCaller : mode !== "server" || environment.NODE_TEST_CONTEXT ? null : await serverDesignCaller(slug),
  });
  const filmFile = filmFilePath(slug);
  // Protect a finished designed film on disk; when look already replaced it with a skeleton for a new script, keep the new film/unedited/base set together.
  const hadDesign = Boolean(readFilm(slug)?.design);
  const beforeFilm = hadDesign && fs.existsSync(filmFile)
    ? { text: fs.readFileSync(filmFile, "utf8"), handEdited: isHandEdited(slug) }
    : null;
  const uneditedPath = path.join(designDir(slug), "unedited-film.json");
  const beforeUnedited = beforeFilm && fs.existsSync(uneditedPath) ? fs.readFileSync(uneditedPath, "utf8") : null;
  const basePath = path.join(designDir(slug), "base-film.json");
  const beforeBase = beforeFilm && fs.existsSync(basePath) ? fs.readFileSync(basePath, "utf8") : null;
  const remade = remakeStageFilm({ slug, film: compiled.film, ownRecording, onProgress });
  if (remade.warning) warnings.push(remade.warning);
  const remadeRev = filmFileRevision(filmFile);
  // Every new compile becomes the build's base. A stale first-build snapshot must never
  // resurrect narration, timing or treatments from an earlier run.
  fs.mkdirSync(designDir(slug), { recursive: true });
  fs.writeFileSync(basePath, JSON.stringify(compiled.film, null, 2) + "\n");
  writeVisualChoices(slug, compiled.film, compiled.shotVisuals, compiled.deviceReports);
  onProgress(
    `${compiled.film.shots.length} shots, ${compiled.film.canvas.nodes.length} nodes, ` +
      `${compiled.footage.length} shot(s) flagged for footage`,
  );
  const outcome = await designFilm(slug, { ...delivery, onProgress });
  onProgress(`design: ${outcome.note}`);
  if (outcome.source === "needs_design" || outcome.judge && designAcceptance(outcome.judge) === "needs_design") {
    // A clash stops the rebuild; put the prior film and its edit baseline back so the undesigned compile never replaces the finished film.
    if (beforeFilm && remadeRev && outcome.status?.clashes?.length) {
      try {
        undoFilm(slug, beforeFilm, remadeRev);
        if (beforeUnedited !== null) writeFileAtomic(uneditedPath, beforeUnedited);
        else fs.rmSync(uneditedPath, { force: true });
        if (beforeBase !== null) writeFileAtomic(basePath, beforeBase);
        else fs.rmSync(basePath, { force: true });
      } catch (err) {
        if (!(err instanceof StaleFilmError)) throw err;
      }
    }
    warnings.push(outcome.note);
    if (outcome.status) warnings.push(formatBuildStatus(slug, outcome.status));
    return {
      inputNeeded: inputNeeded("needs_design", [
        `Read ${path.join(designDir(slug), "BRIEF.md")}`,
        `Write ${path.join(designDir(slug), "design.json")} and its visuals/*.svg assets`,
        `Run aideos design build ${slug}`,
        "Re-run the same command to continue.",
      ], outcome.note),
      designJudge: outcome.judge,
      warnings,
    };
  }
  const designed = readFilm(slug);
  if (!designed || (mode !== "templates" && !designed.scene)) throw new Error("design did not produce a scene film");
  return { film: designed, footage: compiled.footage, designJudge: outcome.judge, warnings };
}
