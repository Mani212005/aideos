/**
 * File Description: Resolves and validates a ProductionRequest before any stage runs: enforces the
 * owner's vision and approval gates before touching run state, loads the persisted run state,
 * settles production controls against channel defaults and script settings, checks Cinema/format/
 * music conflicts, and returns the settled inputs for runProduction.
 * Inputs and outputs: ProductionRequest -> SettledProductionRequest (or ProductionError on invalid/unapproved input).
 * Used by: backend/pipeline/run.ts.
 */

import crypto from "crypto";
import path from "path";
import type { CinemaLookPreset } from "../../src/dl/cinemaPresets";
import {
  hasOwnSettings,
  productionControlsSchema,
  productionFormatsSchema,
  type ProductionControls,
} from "../../src/dl/productionControls";
import { recipeCanvasTheme, recipeCinemaPreset } from "../../src/styleRecipes";
import { wantsBeatCuts } from "../beatTiming/record";
import { channelRules, ruleSettings } from "../channels/rules";
import { resolveChannelDefaults } from "../channels/store";
import type { DarkroomPresetId } from "../cinema/darkroom/presets";
import type { DesignFilmOptions } from "../designSpec/designer";
import { environment } from "../env";
import { approvalStyleName, requireFilmApproval } from "../filmApproval/record";
import { canApplyFallbackCadence, existingCinemaManifestFps, settleFilm, settlingAnswers } from "../filmSettings";
import { cinemaInputs } from "../reelCut/store";
import { readScriptSettings } from "../scriptIntake";
import type { TtsBackendName } from "../tts";
import { requireVision, voiceForVision } from "../vision/store";
import { ROOT, packageDir, readFilm, slugify } from "./filmStore";
import type { RunOwner } from "./runMachine";
import { loadRunState } from "./runState";
import {
  DESIGN_MODES,
  ProductionError,
  type DesignMode,
  type ProductionFormat,
  type ProductionRequest,
  type ProductionStage,
  type RenderedOutput,
  type RunState,
} from "./types";

/** Plain settled inputs produced from a ProductionRequest before stage execution begins. */
export interface SettledProductionRequest {
  title: string;
  slug: string;
  pkgDir: string;
  outDir: string;
  deliver: boolean;
  resume: boolean;
  forced: Set<ProductionStage>;
  mode: DesignMode;
  delivery: DesignFilmOptions & { mode: DesignMode; skipAgent: boolean };
  runId: string;
  owner: RunOwner;
  state: RunState;
  previousOutputs: RenderedOutput[];
  channelSlug?: string;
  channelDefaults?: ReturnType<typeof resolveChannelDefaults>;
  /** Channel Darkroom finish captured in this film's approval.json; absent on older films so they stay unchanged. */
  channelDarkroom?: DarkroomPresetId;
  cinemaPreset?: CinemaLookPreset;
  recipeTheme?: { background: string; accent: string };
  musicFile?: string;
  intakeScript: string;
  cinema: boolean;
  formats: ProductionFormat[];
  exportCinema: boolean;
  independent: boolean;
  production?: ProductionControls & { formats: ProductionFormat[] };
  stageControls?: ProductionControls & { formats: ProductionFormat[] };
  authoredTiming?: number[];
  effectiveTtsBackend?: TtsBackendName;
  effectiveVoice?: string;
  warnings: string[];
}

// Returns the saved controls with "cut on the beat" as the film itself has it, because the owner may have used the switch in the Studio since the last run.
function beatSwitchOf(slug: string, saved: ProductionControls | undefined): ProductionControls | undefined {
  const film = readFilm(slug);
  if (!film) return saved;
  const { cutOnBeat: _saved, ...others } = saved ?? {};
  const current: ProductionControls = wantsBeatCuts(film) ? { ...others, cutOnBeat: "on" } : others;
  return Object.keys(current).length ? current : undefined;
}

/** Validates and settles a ProductionRequest against owner approvals, channel defaults, and saved run state. */
export function settleProductionRequest(request: ProductionRequest): SettledProductionRequest {
  const warnings: string[] = [];

  const title = request.title?.trim() || "Untitled Aideos Film";
  const slug = request.slug?.trim() || slugify(title);
  const pkgDir = packageDir(slug);
  const outDir = request.outDir ? path.resolve(ROOT, request.outDir) : path.join(pkgDir, "renders");
  const deliver = request.deliver === true && !request.renderFrames && !request.outDir;
  const resume = request.resume ?? true;
  const forced = new Set(request.force ?? []);
  const mode = request.bespoke === false ? "templates" : request.design ?? "inline";
  if (!(DESIGN_MODES as readonly string[]).includes(mode)) throw new ProductionError("look", `invalid design mode "${mode}"; use ${DESIGN_MODES.join(", ")}`);
  const delivery: DesignFilmOptions & { mode: DesignMode; skipAgent: boolean } = {
    mode, skipAgent: request.skipAgent ?? Boolean(environment.NODE_TEST_CONTEXT),
    agentTimeoutMs: request.designAgentTimeoutMs, llmCaller: request.designLlmCaller,
    judgeRunner: request.designJudgeRunner,
  };

  // No film is authored before the owner said what it should be and approved its channel, style recipe and music.
  // Checked before the run state is touched, so a refused run leaves the package exactly as it was.
  const vision = request.exemptFromOwnerApproval === true ? undefined : requireVision(slug);
  const approved = request.exemptFromOwnerApproval === true ? undefined : requireFilmApproval(slug, request);

  const runId = crypto.randomUUID();
  const owner = { pid: process.pid, runId };
  const loaded = loadRunState(slug, title, runId);
  const state = loaded.state;
  const previousOutputs = resume && !forced.has("render") ? state.outputs : [];
  const channelSlug = approved?.record.channel ?? request.channel;
  const channelDefaults = approved?.channelDefaults ?? (request.channel ? resolveChannelDefaults(request.channel) : undefined);
  const channelDarkroom = approved?.record.darkroom;
  warnings.push(...(channelDefaults?.notices ?? []));
  const cinemaPreset = approved?.recipe ? recipeCinemaPreset(approved.recipe) : undefined;
  const canvasRecipe = approved?.recipe ? recipeCanvasTheme(approved.recipe) : undefined;
  const recipeTheme = canvasRecipe ? { background: canvasRecipe.id, accent: canvasRecipe.accent } : undefined;
  // An approved custom track is the film's music file; otherwise only an unapproved (fixture) run names one.
  const musicFile = approved ? approved.musicFile : request.music;
  const settings = readScriptSettings(request.script ?? "");
  const chosenControls = request.production !== undefined
    ? productionControlsSchema.parse(request.production)
    : resume ? beatSwitchOf(slug, state.production) : undefined;
  const cutOnBeat = request.cutOnBeat ?? request.production?.cutOnBeat ?? settings.cutOnBeat;
  const savedControls = cutOnBeat ? { ...chosenControls, cutOnBeat } : chosenControls;
  if (request.direction && request.production?.direction && request.direction !== request.production.direction) {
    throw new ProductionError("intake", "direction differs from the production controls");
  }
  if (approved && savedControls?.direction !== undefined && savedControls.direction !== approved.direction) {
    throw new ProductionError("intake", `Film "${slug}" was saved with "${savedControls.direction}" direction, but its approved style "${approvalStyleName(approved.record)}" uses "${approved.direction}". Propose and approve a style with that direction, or pass --no-resume to start the film again.`);
  }
  const resolvedDirection = approved ? approved.direction :
    request.direction ?? (savedControls?.direction === undefined ? channelDefaults?.direction : undefined);
  const askedControls = resolvedDirection === undefined ? savedControls :
    productionControlsSchema.parse({
      ...savedControls, direction: resolvedDirection,
      ...(approved ? { music: approved.music } : {}),
      formats: request.production?.formats ?? request.formats ?? savedControls?.formats ?? channelDefaults?.formats,
    });
  const answers = settlingAnswers(slug, vision, !resume);
  const manifestFormats: readonly ProductionFormat[] =
    request.formats?.filter((f): f is ProductionFormat => f === "long" || f === "reel") ??
    askedControls?.formats ??
    channelDefaults?.formats ??
    ["long", "reel"];
  const manifestFps = existingCinemaManifestFps(slug, manifestFormats.length ? manifestFormats : ["long", "reel"]);
  const ruleCadence = channelDefaults ? ruleSettings(channelRules(channelDefaults.profile)).settings.cadence : undefined;
  const fallbackCadence = channelDefaults?.profile.visual.cadence;
  const exemptCadence = !answers && request.exemptFromOwnerApproval === true && askedControls?.cadence === undefined
    ? (ruleCadence ?? (fallbackCadence && canApplyFallbackCadence(fallbackCadence, manifestFps) ? fallbackCadence : undefined))
    : undefined;
  const settledInput = exemptCadence ? { ...askedControls, cadence: exemptCadence } : askedControls;
  // A film with settings of its own keeps a named speed there too, where a channel rule can win over it.
  const { controls, notes: ruleNotes } = settleFilm(
    answers,
    answers && request.speed !== undefined
      ? productionControlsSchema.parse({ ...settledInput, narrationRate: request.speed })
      : settledInput,
    { manifestFps },
  );
  warnings.push(...ruleNotes);
  if (request.production?.narrator && !(answers && request.production.narrator === controls?.narrator)) {
    throw new ProductionError("intake", `the narrator is the owner's answer, not a setting. Save it with: aideos vision ${slug} --voice <answer>.`);
  }
  const cinema = controls?.direction === "cinema";
  const requestedFormats = request.formats?.length ? productionFormatsSchema.parse(request.formats) : undefined;
  if (controls?.formats && requestedFormats &&
      (controls.formats.length !== requestedFormats.length || requestedFormats.some((format) => !controls.formats!.includes(format)))) {
    throw new ProductionError("intake", "formats differs from the production controls");
  }
  const formats: ProductionFormat[] = requestedFormats ?? controls?.formats ?? channelDefaults?.formats ?? (cinema ? ["long"] : ["long", "reel"]);
  const exportCinema = request.finalExport ?? request.deliver ?? false;
  const independent = formats.includes("reel") && cinemaInputs(slug, "reel").independent;
  if ((cinema || independent) && request.renderFrames) throw new ProductionError("intake", "Cinema requires a complete timeline");
  if (cinema && controls?.voice === "off") throw new ProductionError("intake", "Cinema requires narrated word timings");
  if ((cinema || independent) && hasOwnSettings(controls) && (controls?.music === "off" || controls?.sfx === "off")) {
    throw new ProductionError("intake", "Cinema always plays music and sound effects, and this film asks to leave them out. Make it a canvas film, or keep them on.");
  }
  const production = controls && { ...controls, formats };
  // Cuts meet the beat after every stage below has its film, so the switch alone never makes one run again.
  const { cutOnBeat: _applied, ...designControls } = controls ?? {};
  const stageControls = Object.keys(designControls).length ? { ...designControls, formats } : undefined;
  const authoredTiming = production?.timeSource?.kind === "shots" ? production.timeSource.seconds : undefined;
  const { backend: effectiveTtsBackend, voice: effectiveVoice, notice: voiceNotice } = voiceForVision(vision, {
    named: { backend: request.ttsBackend, voice: request.voice },
    fromChannel: { backend: channelDefaults?.ttsBackend, voice: channelDefaults?.voice },
    silent: authoredTiming !== undefined,
  });
  if (voiceNotice) warnings.push(voiceNotice);
  if (production?.music === "off" && musicFile) {
    throw new ProductionError("intake", "a music source conflicts with music: off");
  }
  state.production = production;
  state.title = title;
  warnings.push(...loaded.notices);

  return {
    title, slug, pkgDir, outDir, deliver, resume, forced, mode, delivery,
    runId, owner, state, previousOutputs, channelSlug, channelDefaults, channelDarkroom, cinemaPreset,
    recipeTheme, musicFile, intakeScript: settings.script, cinema, formats, exportCinema,
    independent, production, stageControls, authoredTiming, effectiveTtsBackend,
    effectiveVoice, warnings,
  };
}
