/**
 * File Description: The single programmatic entry point for producing an Aideos film. runProduction
 * takes a script and returns authoring next steps or verified mp4s, moving through intake, narration, look, design,
 * B-roll, assembly, render and verification. Each stage records a fingerprint of its inputs in the
 * package's run state. Render inputs include the selected native stage backend. A failure resumes from
 * the last good stage and is reported with the stage that produced it.
 * Intake refuses to start until the owner approved the film's channel, style recipe and music
 * (backend/filmApproval/record.ts); the approved recipe then fixes the direction, the music and the canvas theme or
 * the Cinema look preset.
 * Inputs and outputs: ProductionRequest -> executed pipeline stages and ProductionResult.
 * Used by: backend/cli.ts, backend/mcp/server.ts, backend/pipeline/director.ts.
 */

import { environment } from "../env";

import { stageSegments, storyRanges } from "../stageTimeline";
import { designFilm, planFilmLook } from "../designSpec/designer";
import { prepareDefaultSoundtrack } from "../defaultSoundtrack";
import { setBeatCuts, wantsBeatCuts, withoutBeatTiming } from "../beatTiming/record";
import { buildDesign, designDir, formatBuildStatus, readCheckedLookPlan } from "../designSpec/build";
import { designSpecSchema } from "../designSpec/spec";
import { DOT_RESOURCES, STAGE_RESOURCES, STAGE_RESOURCE_HASH, CEL_TREATMENT } from "../../src/dl/scene/rigs/registry";
import { resolveRepoAssetPath } from "../videoPackageLoader";
import { characterCandidates } from "../characters/library";
import type { LookPlan } from "../lookPlan/schema";
import { designAcceptance } from "../lookPlan/contract";
import { writeLookMd } from "../lookPlan/render";
import crypto from "crypto";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import type { Film } from "../../src/dl/schema";
import { produceAudioPipeline, splitIntoSentences, type ProduceAudioResult } from "../audio";
import { DEFAULT_PRONUNCIATION_LEXICON, lexiconFingerprint, narrationLineNotes } from "../narrationPronunciation";
import { narrationCleanupFingerprint } from "../narrationCleanup";
import { DEFAULT_KOKORO_SPEED } from "../tts";
import { HOUSE_PACE, narrationAt } from "../../src/dl/pacingProfile";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";
import { hasOwnSettings, productionCaptionsOff, productionControlsSchema, productionFormatsSchema, type ProductionControls } from "../../src/dl/productionControls";
import { ensureEndCardVoice, narrationVoiceOf, pacedVoice, synthesizeEndCardLine } from "../endCard/voice";
import { readRecordedNarration } from "./recordedNarration";
import { attachedRecording } from "../audio/voiceBooth/attachedTake";
import { deliverReel } from "../reelCut/writer";
import { cinemaBrief, planCinema, type CinemaPlan } from "./cinema";
import { cinemaInputs, readReelFilm, reelForRender, reelSourceFingerprint, writeReelFilm } from "../reelCut/store";
import { recordReelStatus, type ReelBuildStatus } from "../reelCut/build";
import { parseClaudeScript, plainTextToTaggedScript, readScriptSettings } from "../scriptIntake";
import { createEngine } from "../engine";
import { traceBus } from "../agentBridge";
import { compileFilmFromScreenplayAsync, flattenScreenplay, FOOTAGE_HEADROOM_SEC, type FootageRequest } from "./design";
import { defaultDeviceCaller } from "./deviceData";
import { writeVisualChoices } from "./visualChoices";
import {
  ROOT,
  changeFilm,
  packageDir,
  readActiveFilmSource,
  readFilm,
  remakeFilm,
  restoreActiveFilmSource,
  slugify,
  BEFORE_REBUILD,
  readPackageFilm,
  filmFilePath,
} from "./filmStore";
import { assertFilmFinished, assertFilmsFinished, ExportGateError, formatGateReport } from "../exportGate";
import { findClosingAsk } from "../exportGate/cta";
import { withFootage } from "../../src/dl/footageWiring";
import { renderCinemaOutput, verifyCinemaOutput, analyseAudio, contactSheet, describeVideo, FORMAT_SIZES } from "./render";
import { writeDescriptionCredits } from "../masterAudio";
import { assertVideoDeliverable } from "../deliveryGround";
import { resolveChannelDefaults } from "../channels/store";
import { approvalStyleName, requireFilmApproval } from "../filmApproval/record";
import { requireVision, voiceForVision } from "../vision/store";
import { settleFilm, settlingAnswers } from "../filmSettings";
import { recipeCanvasTheme, recipeCinemaPreset } from "../../src/styleRecipes";
import { filmEditState } from "../filmAcceptance/store";
import { boundTheme } from "../../src/projectTheme";
import { createRenderJob } from "../renderJob";
import { deliveryRoot, hasDeliveredMaster } from "../deliveredMaster";
import { createNativeRenderer } from "../nativeRenderer";
import { createRunMachine, inputNeeded, isInputNeeded, type InputNeeded } from "./runMachine";
import { loadRunState, saveRunState } from "./runState";
import {
  PRODUCTION_STAGES,
  DESIGN_MODES,
  ProductionError,
  type BrollClip,
  type ProductionFormat,
  type ProductionProgress,
  type ProductionRequest,
  type ProductionResult,
  type ProductionStage,
  type RenderedOutput,
} from "./types";

/** Called for every progress event a run emits. */
export type ProgressHandler = (event: ProductionProgress) => void;

/** Short stable hash of a stage's inputs, used to invalidate a cached stage on resume. */
function fingerprint(...parts: unknown[]): string {
  return crypto.createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

// Returns the saved controls with "cut on the beat" as the film itself has it, because the owner may have used the switch in the Studio since the last run.
function beatSwitchOf(slug: string, saved: ProductionControls | undefined): ProductionControls | undefined {
  const film = readFilm(slug);
  if (!film) return saved;
  const { cutOnBeat: _saved, ...others } = saved ?? {};
  const current: ProductionControls = wantsBeatCuts(film) ? { ...others, cutOnBeat: "on" } : others;
  return Object.keys(current).length ? current : undefined;
}

// Carries the existing film's authored soundtrack, music and legacy sfx onto a rebuilt film that lacks them.
function carryExistingSound(existing: Film | null | undefined, rebuilt: Film): void {
  existing = existing && withoutBeatTiming(existing);
  const controls = rebuilt.production;
  if (existing?.soundtrack && !existing.soundtrack.defaultScore) {
    rebuilt.soundtrack = {
      ...existing.soundtrack,
      ...(controls?.music === "off" ? { sections: [] } : {}),
      ...(controls?.sfx === "off" ? { sfx: [] } : {}),
      ...(controls?.voice === "off" ? { speech: [], speechSource: undefined, narrationPeakDb: undefined } : {}),
    };
  }
  if (controls?.music !== "off" && existing?.music && !rebuilt.music) rebuilt.music = existing.music;
  if (controls?.sfx !== "off" && existing?.sfx?.length && !rebuilt.sfx?.length) rebuilt.sfx = existing.sfx;
}

// Hashes authored design inputs so a valid SVG or spec edit also reopens downstream production.
export function designFilesFingerprint(slug: string, options: { receiveSourceFile?: string } = {}): string | null {
  const specFile = path.join(designDir(slug), "design.json");
  if (!fs.existsSync(specFile)) return null;
  const raw = fs.readFileSync(specFile, "utf8");
  try {
    const parsed = designSpecSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return fingerprint(raw);
    // Pictures are pinned by sha256 inside design.json itself, so the raw text already covers them.
    const files = [...parsed.data.assets.flatMap((a) => "file" in a && a.file !== undefined ? [a.file] : []), ...(parsed.data.background && "file" in parsed.data.background ? [parsed.data.background.file] : [])];
    const dots = "performances" in parsed.data && (parsed.data.treatment === "dots-v1" || parsed.data.assets.some((asset) => "treatment" in asset && asset.treatment === "dots-v1") || Object.values(parsed.data.shots ?? {}).some((shot) => shot.stageTreatment === "dots-v1"));
    const resources = "performances" in parsed.data ? Object.keys({ ...STAGE_RESOURCES, ...(dots ? DOT_RESOURCES : {}) }).map((file) => {
      const absolute = resolveRepoAssetPath(file);
      return [file, fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : null];
    }) : null;
    const wordsFile = path.join(packageDir(slug), "voiceover_words.json");
    const timing = "performances" in parsed.data && fs.existsSync(wordsFile) ? fs.readFileSync(wordsFile, "utf8") : null;
    const needsReceiveSource = "performances" in parsed.data && parsed.data.performances.some((performance) => performance.action === "receive-v1");
    const receiveSourceFile = needsReceiveSource ? options.receiveSourceFile ?? characterCandidates("iona").find((candidate) => fs.existsSync(candidate)) : undefined;
    const receiveSource = receiveSourceFile ? [receiveSourceFile, fs.existsSync(receiveSourceFile) ? fs.readFileSync(receiveSourceFile, "utf8") : null] : null;
    // A changed character spec (rig, material, face, parts) reopens design even when design.json is unchanged.
    const characters = parsed.data.assets.flatMap((a) => ("kind" in a && a.kind === "character" ? [a.character] : [])).map((id) => {
      const file = characterCandidates(id, packageDir(slug)).find((candidate) => fs.existsSync(candidate));
      return [id, file ? fs.readFileSync(file, "utf8") : null];
    });
    return fingerprint(raw, resources, timing, receiveSource, STAGE_RESOURCE_HASH, CEL_TREATMENT, ...(characters.length ? [characters] : []), files.map((file) => {
      const absolute = path.join(packageDir(slug), file);
      return [file, fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : null];
    }));
  } catch { return fingerprint(raw); }
}

// Hashes the look plan together with every character it names, so a character edit changes the design stage's look input.
export function lookPlanFingerprint(slug: string): string | null {
  const file = path.join(designDir(slug), "look.json");
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, "utf8");
  let ids: string[] = [];
  try {
    const plan = JSON.parse(raw) as { film?: { cast?: Array<{ character?: unknown; asset?: unknown }>; performances?: Array<{ character?: { id?: unknown } }> } };
    ids = [
      ...(plan.film?.cast ?? []).map((item) => item.character ?? (item.asset === "iona-art-v1" ? "iona" : undefined)),
      ...(plan.film?.performances ?? []).map((p) => p.character?.id),
    ].filter((id): id is string => typeof id === "string" && /^[a-z][a-z0-9-]*$/.test(id));
  } catch { return fingerprint(raw); }
  // A spec that no longer verifies still changes the key through its bytes, so a broken edit never reuses old work.
  const characters = [...new Set(ids)].sort().map((id) => {
    const candidate = characterCandidates(id, packageDir(slug)).find((c) => fs.existsSync(c));
    return [id, candidate ? crypto.createHash("sha256").update(fs.readFileSync(candidate)).digest("hex") : null];
  });
  return fingerprint(raw, characters);
}

/**
 * Expands a screenplay's visual direction into a self-contained text-to-video prompt.
 *
 * The generator sees only this string, so it has to carry the whole look: the design language's
 * dark canvas and single indigo accent, real camera motion, and an explicit ban on the text and
 * logos diffusion models like to hallucinate into a frame that already has typography over it.
 */
export function buildFootagePrompt(direction: string): string {
  const subject = direction.replace(/\b(b-?roll|footage|live action|generated video|cinematic plate)\b[:,]?\s*/gi, "").trim();
  return (
    `${subject}. Cinematic macro photography, slow deliberate camera movement, ` +
    "near-black background, deep indigo and violet key light, thin volumetric haze, " +
    "shallow depth of field, high contrast, photoreal, no text, no logos, no captions, no watermark"
  );
}

/** Negative prompt paired with every footage job. */
const FOOTAGE_NEGATIVE =
  "text, letters, words, captions, subtitles, watermark, logo, ui, interface, distorted faces, " +
  "extra limbs, low quality, blurry, oversaturated, flicker";

/** Drives one B-roll job to completion on the configured engine and fetches the clip. */
async function renderOneClip(
  engineName: string,
  request: FootageRequest,
  destPath: string,
  emit: (message: string, progress?: number) => void,
): Promise<void> {
  const engine = createEngine(engineName);
  const spec = {
    prompt: buildFootagePrompt(request.prompt),
    negativePrompt: FOOTAGE_NEGATIVE,
    seconds: request.seconds,
    width: 832,
    height: 480,
    fps: 16,
    modelProfile: "small" as const,
  };

  const handle = await engine.submit(spec);
  emit(`${request.shotId}: job ${handle.jobId} submitted`, 0);

  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, 15000));
      const status = await engine.status(handle.jobId);
      if (status.state === "failed") throw new Error(status.error || `b-roll job for ${request.shotId} failed`);
      emit(`${request.shotId}: ${status.state}`, status.progress);
      if (status.state === "done") break;
    }
    await engine.fetchOutput(handle.jobId, destPath);
  } finally {
    // Be a good citizen on a shared box: never leave a tmux session behind.
    await engine.cancel(handle.jobId).catch((error) => {
      console.warn(`Could not release B-roll job ${handle.jobId}`, error);
    });
  }
}

/** One exported video, with what its checks need: the canvas film it was drawn from (none for Cinema) and how long its story should run. */
interface ExportedOutput {
  output: RenderedOutput;
  film?: Film;
  storySec: number;
  /** True when this run's render job already held the film to the export gate. */
  gated?: boolean;
}

/**
 * Produces a complete film from a script.
 *
 * Stops with actionable authoring steps when look/design needs input, or returns probed outputs
 * after both requested formats have been rendered. stopAfter supports partial authoring runs.
 */
export async function runProduction(
  request: ProductionRequest,
  onProgress?: ProgressHandler,
): Promise<ProductionResult> {
  const startedAt = Date.now();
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
  const delivery = {
    mode, skipAgent: request.skipAgent ?? Boolean(environment.NODE_TEST_CONTEXT),
    agentTimeoutMs: request.designAgentTimeoutMs, llmCaller: request.designLlmCaller,
    judgeRunner: request.designJudgeRunner,
  };

  // B-roll is opt-in, and deliberately so: a clip costs roughly ten minutes of shared GPU
  // time. Treating an unset flag as consent meant any caller that simply did not mention
  // b-roll - a test, an MCP client, a script - silently submitted jobs to the remote box
  // and then blocked polling them.
  const wantsBroll = request.broll === true;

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
  warnings.push(...(channelDefaults?.notices ?? []));
  const cinemaPreset = approved?.recipe ? recipeCinemaPreset(approved.recipe) : undefined;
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
  // A film with settings of its own keeps a named speed there too, where a channel rule can win over it.
  const { controls, notes: ruleNotes } = settleFilm(answers, answers && request.speed !== undefined
    ? productionControlsSchema.parse({ ...askedControls, narrationRate: request.speed }) : askedControls);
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
  const machine = createRunMachine(state, saveRunState);
  warnings.push(...loaded.notices);

  let current: ProductionStage = "intake";
  let narrationResult: ProduceAudioResult | null = null;
  let primaryPlan: CinemaPlan | undefined;
  let filmResult: Film | null = null;
  let clipResults: BrollClip[] = [];
  let outputResults: RenderedOutput[] = [];

  /** Assembles the result object from whatever the run has produced so far. */
  const buildResult = (stoppedAfter?: ProductionStage): ProductionResult => ({
    status: stoppedAfter ? "stopped" : "completed",
    slug,
    title,
    packageDir: pkgDir,
    filmPath: primaryPlan?.manifestPath ?? (cinema ? path.join(pkgDir, "cinema/manifest.json") : filmFilePath(slug)),
    scriptPath: path.join(pkgDir, "script.md"),
    voiceoverPath: authoredTiming ? null : path.join(pkgDir, "voiceover.wav"),
    captionsPath: productionCaptionsOff(production) ? null : path.join(pkgDir, "captions.vtt"),
    wordsPath: authoredTiming ? null : path.join(pkgDir, "voiceover_words.json"),
    ttsBackend: narrationResult?.ttsBackend ?? "none",
    durationSec: primaryPlan?.durationSec ?? narrationResult?.totalAudioDuration ?? authoredTiming?.reduce((sum, sec) => sum + sec, 0) ?? 0,
    shotCount: primaryPlan?.shotCount ?? filmResult?.shots.length ?? 0,
    brollClips: clipResults,
    outputs: outputResults,
    stages: state.stages,
    warnings,
    ...(state.designJudge ? { designJudge: state.designJudge } : {}),
    ...(stoppedAfter ? { stoppedAfter } : {}),
  });

  /** True when the caller asked the run to end after this stage. */
  const shouldStop = (stage: ProductionStage) => request.stopAfter === stage;

  /** Maps production pipeline stages to unified trace phase categories. */
  const stageToPhase = (s: ProductionStage): string => {
    switch (s) {
      case "intake":
      case "design":
      case "assemble":
        return "authoring";
      case "narrate":
      case "render":
        return "synthesis";
      case "broll":
        return "broll";
      case "verify":
        return "validation";
      default:
        return "authoring";
    }
  };

  /** Emits one progress event, tagged with the stage that is speaking. */
  const emit = (stage: ProductionStage, status: ProductionProgress["status"], message: string, progress?: number) => {
    onProgress?.({ stage, status, message, progress, elapsedMs: Date.now() - startedAt });
    try {
      traceBus.recordStep({
        id: `prod-${slug}-${stage}`,
        phase: stageToPhase(stage),
        source: "pipeline",
        filmId: slug,
        title: `Pipeline: ${stage.toUpperCase()}`,
        description: message,
        status: status === "skipped" || status === "done" ? "done" : status === "failed" ? "failed" : "running",
        details: [
          `Elapsed: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
          `Progress: ${progress !== undefined ? `${(progress * 100).toFixed(0)}%` : status}`,
        ],
      });
    } catch (error) {
      console.warn(`Could not record production progress for ${slug} at ${stage}`, error);
    }
  };

  /**
   * Runs one stage through the run state machine, honouring resume. A stage whose recorded
   * fingerprint still matches its inputs is reused; everything else runs, and every transition
   * (including `running`) is saved before the work continues. A stage that needs authoring input
   * returns an InputNeeded value (a state, not an exception); a failure throws a ProductionError.
   */
  const runStage = async <T>(
    stage: ProductionStage,
    inputFingerprint: string,
    cached: () => T | null | Promise<T | null>,
    work: () => Promise<T | InputNeeded>,
    completedFingerprint?: () => string,
    refreshedFingerprints?: () => Array<{ stage: ProductionStage; fingerprint: string }>,
  ): Promise<T | InputNeeded> => {
    current = stage;
    const record = machine.record(stage);

    if (resume && !forced.has(stage) && record.status === "done" && record.fingerprint === inputFingerprint) {
      const reused = await cached();
      if (reused !== null) {
        machine.reuse(stage);
        emit(stage, "skipped", "reusing the result from the previous run");
        return reused;
      }
    }

    if (PRODUCTION_STAGES.indexOf(stage) <= PRODUCTION_STAGES.indexOf("design")) state.designJudge = undefined;

    // A stage that runs again invalidates every later stage, even if its output hashes identically.
    // Forced narration/design must not leave a completed assembly or render attached to old inputs.
    machine.begin(stage, inputFingerprint, owner);
    emit(stage, "running", `${stage} started`);

    try {
      const result = await work();
      if (isInputNeeded(result)) {
        machine.needInput(stage, result.message);
        emit(stage, "needs_input", result.message);
        return result;
      }
      machine.complete(stage, completedFingerprint?.() ?? inputFingerprint, refreshedFingerprints?.());
      emit(stage, "done", `${stage} complete`);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      machine.fail(stage, message);
      emit(stage, "failed", message);
      throw err instanceof ProductionError ? err : new ProductionError(stage, message, err);
    }
  };

  /** Runs a stage that can never ask for authoring input (its work returns a plain value). */
  const runPlainStage = async <T>(
    stage: ProductionStage,
    inputFingerprint: string,
    cached: () => T | null | Promise<T | null>,
    work: () => Promise<T>,
    completedFingerprint?: () => string,
    refreshedFingerprints?: () => Array<{ stage: ProductionStage; fingerprint: string }>,
  ): Promise<T> => {
    const result = await runStage<T>(stage, inputFingerprint, cached, work, completedFingerprint, refreshedFingerprints);
    if (isInputNeeded(result)) throw new ProductionError(stage, "stage returned an input request but cannot accept one");
    return result;
  };

  /**
   * The one way a run that exported video ends: every output, canvas or Cinema, long or short, passes the export gate and is
   * probed here before the run is called completed. skipVerify only drops the probe of a canvas video, never the gate.
   */
  const finishOutputs = async (identity: string, outputs: ExportedOutput[]): Promise<ProductionResult> => {
    await runPlainStage("verify", identity, () => null, async () => {
      for (const { output, film, gated } of outputs) {
        if (!film) {
          const unchecked = await verifyCinemaOutput(output, { channel: channelSlug, controls: production });
          if (unchecked.length) warnings.push(`${output.format}: the reviewer did not check ${unchecked.join(", ")}`);
        } else if (request.renderFrames) emit("verify", "running", `${output.format}: not checked by the export gate, because only frames ${request.renderFrames.join(" to ")} were rendered`);
        else if (!gated) await assertFilmFinished(film, output.format, (message) => emit("verify", "running", message));
      }
      if (request.skipVerify && outputs.every(({ film }) => film)) {
        emit("verify", "running", "the probe of the rendered video was skipped at the caller's request");
        return true;
      }
      const reviewDir = path.join(pkgDir, "review");
      await fsp.mkdir(reviewDir, { recursive: true });
      for (const { output, film, storySec } of outputs) {
        const spec = FORMAT_SIZES[output.format];
        if (output.width !== spec.width || output.height !== spec.height) {
          warnings.push(`${output.format} rendered at ${output.width}x${output.height}, expected ${spec.width}x${spec.height}`);
        }
        const audio = analyseAudio(output.path);
        const silence = { silences: audio.silences, allowSilencePauses: channelDefaults?.allowSilencePauses, silenceToleranceSec: channelDefaults?.silenceToleranceSec };
        warnings.push(...(film
          ? deliveredOutputWarnings({ film, format: output.format, durationSec: output.durationSec, narrationSec: storySec, renderFrames: request.renderFrames, ...silence })
          : cinemaOutputWarnings({ format: output.format, durationSec: output.durationSec, storySec, ...silence })));
        if (audio.channels === 0) warnings.push(`${output.format} has no audio stream`);
        if (audio.peakDb > -0.5) warnings.push(`${output.format} peaks at ${audio.peakDb.toFixed(2)} dBFS; that is clipping territory`);

        contactSheet(output.path, path.join(reviewDir, `${output.format}-sheet.jpg`), { count: 12, columns: 4 });
        emit("verify", "running", `${output.format}: peak ${audio.peakDb.toFixed(1)} dBFS, contact sheet written`);
      }
      return true;
    });
    machine.save();
    return buildResult();
  };

  /** Ends the run at a stage that needs authoring input, with the exact continuation steps. */
  const haltForInput = (needed: InputNeeded): ProductionResult => {
    filmResult = readFilm(slug);
    return { ...buildResult(), status: needed.status, nextSteps: needed.nextSteps };
  };

  try {
    // ---- intake: validate the script and park it in the package ------------------------------
    // A plain-text story is converted to the internal tagged script right here, deterministically and with no
    // agent, so the user's narration is never reformatted later; a tagged script passes through unchanged.
    const script = plainTextToTaggedScript(settings.script, { speed: request.speed ?? DEFAULT_KOKORO_SPEED });
    await runPlainStage(
      "intake",
      fingerprint(script, title, slug, ...(stageControls ? [stageControls] : [])),
      () => (fs.existsSync(path.join(pkgDir, "script.md")) ? true : null),
      async () => {
        if (!script.trim()) throw new Error("no script was provided; the pipeline has nothing to narrate");
        const sections = parseClaudeScript(script);
        if (sections.length === 0) throw new Error("the script parsed into zero sections");
        if (authoredTiming && flattenScreenplay(sections, true).length !== authoredTiming.length) {
          throw new Error(`shot timing lists ${authoredTiming.length} durations for ${sections.length} screenplay sections`);
        }
        const spokenSections = authoredTiming ? sections.filter((s) => s.beats.some((b) => b.type === "narration" && b.text.trim())) : [];
        if (spokenSections.length > 0) {
          throw new Error(
            `voice is disabled for these shots, but ${spokenSections.map((s) => `"${s.title}"`).join(", ")} carr${spokenSections.length === 1 ? "ies" : "y"} [NARRATION] text that would be dropped: ` +
            "move those words into [ON SCREEN] (or describe them in [VISUAL]), or select voice and narration timing instead",
          );
        }
        await fsp.mkdir(pkgDir, { recursive: true });
        await fsp.writeFile(path.join(pkgDir, "script.md"), script, "utf8");
        emit("intake", "running", `${sections.length} section(s) parsed`);
        // Said before the narration is recorded, because the export gate refuses the film for it at the end.
        if (!authoredTiming && production?.cta !== "off") {
          const spoken = sections.flatMap((section) => section.beats).filter((beat) => beat.type === "narration").flatMap((beat) => splitIntoSentences(beat.text));
          const ask = findClosingAsk(spoken.map((text) => ({ text })), title);
          if (ask.state === "none" || ask.state === "generic") {
            emit("intake", "running", "the script does not end by asking the viewer to act on this video; the export gate will refuse it, so add one closing sentence that names the action and the subject before you record");
          }
        }
        return true;
      },
    );
    if (shouldStop("intake")) return buildResult("intake");

    // ---- narrate: synthesize the voiceover and derive the timing spine -----------------------
    const spokenAt = production?.narrationRate === undefined
      ? { narrationRate: HOUSE_PACE.narrationRate, speed: request.speed } : narrationAt(production.narrationRate);
    const narrationFingerprint = fingerprint(
      script,
      effectiveTtsBackend ?? "auto",
      effectiveVoice ?? "default",
      spokenAt.speed ?? DEFAULT_KOKORO_SPEED,
      // The narration rate, pronunciation lexicon and voice cleanup setting all shape the final narration.
      `rate:${spokenAt.narrationRate}`,
      `lex:${lexiconFingerprint(DEFAULT_PRONUNCIATION_LEXICON)}`,
      narrationCleanupFingerprint(),
      ...(request.language && request.language !== "auto" ? [request.language] : []),
      ...(production?.cta ? [production.cta] : []),
    );
    const narrationCachePath = path.join(pkgDir, "narration.json");

    // A package that already carries narration spoken from this script (a recorded voice, or one made
    // before run-state.json existed or was copied along) is resumed as is: re-synthesizing it would
    // replace the voice and move every cue the design was timed to. With keepRecordedNarration a finished
    // narrate stage stamped by another synthesizer is kept too; an interrupted stage always runs again.
    // A deliberate re-narration is force.
    const narrateRecord = machine.record("narrate");
    const keepsRecorded = !narrateRecord.fingerprint || (request.keepRecordedNarration === true && narrateRecord.status === "done");
    const recorded = !authoredTiming && resume && !forced.has("narrate") && keepsRecorded ? readRecordedNarration(pkgDir, script) : null;
    if (recorded) {
      machine.adopt("narrate", narrationFingerprint);
      emit("narrate", "running", `using the recorded narration in the package (voiceover.wav, ${recorded.totalAudioDuration.toFixed(2)}s, ${recorded.ttsBackend}); not synthesizing it again`);
    }

    if (authoredTiming) {
      await runPlainStage("narrate", fingerprint(script, "shot-timing", authoredTiming), () => true, async () => {
        emit("narrate", "running", `using authored timing for ${authoredTiming.length} shots with voice disabled`);
        return true;
      });
    } else narrationResult = await runPlainStage<ProduceAudioResult>(
      "narrate",
      narrationFingerprint,
      () => readRecordedNarration(pkgDir, script),
      async () => {
        const take = forced.has("narrate") ? undefined : attachedRecording(pkgDir);
        if (take) {
          throw new Error(`the narration of "${slug}" is the owner's own recording (Voice Booth take ${take}), and this step would replace it with a computer voice. ` +
            "Go on with this film in the Studio. Only if the owner wants the computer voice back, run again with --force narrate; the take is kept.");
        }
        const result = await produceAudioPipeline(script, pkgDir, {
          intakeSource: settings.script,
          backend: effectiveTtsBackend,
          voice: effectiveVoice,
          language: request.language,
          ...spokenAt,
          onProgress: (done, total, label) =>
            emit("narrate", "running", `synthesizing ${done}/${total}: "${label}"`, done / total),
          onIntakeNotice: (issue) => emit("narrate", "running", issue.message),
        });
        await fsp.writeFile(narrationCachePath, JSON.stringify(result, null, 2), "utf8");
        emit(
          "narrate",
          "running",
          `${result.segments.length} segment(s), ${result.totalAudioDuration.toFixed(2)}s via ${result.ttsBackend}`,
        );
        if (result.cleanup) {
          emit("narrate", "running", `voice cleanup: ${result.cleanup.summary}`);
        }
        if (result.flowCheck) {
          emit("narrate", "running", `flow check: ${result.flowCheck.summary}`);
        }
        if (result.pronunciationCheck) {
          const check = result.pronunciationCheck;
          emit(
            "narrate",
            "running",
            check.reason
              ? `pronunciation check (${check.status}): ${check.reason}`
              : `pronunciation check (${check.status}, ${check.method}): ${check.terms.length} lexicon term(s) checked`,
          );
          for (const note of narrationLineNotes(check)) {
            emit("narrate", "running", note);
            if (/^(NOT CHECKED|CHECK THIS WORD)/.test(note)) warnings.push(note);
          }
        }
        // The end card's spoken line, once, in the voice the story was just narrated in.
        const line = DELIVERY_CONFIG.endCard.spokenLine.trim();
        const voice = narrationVoiceOf(result);
        if (!cinema && production?.cta !== "off" && DELIVERY_CONFIG.endCard.enabled && line && voice) {
          try {
            const record = await synthesizeEndCardLine(pkgDir, line, pacedVoice(voice, production));
            emit("narrate", "running", `end card line, ${record.durationSec.toFixed(2)}s`);
          } catch (err) {
            warnings.push(`end card line was not synthesized (${err instanceof Error ? err.message : String(err)}); the card stays silent`);
          }
        }
        return result;
      },
    );
    if (shouldStop("narrate")) return buildResult("narrate");
    if (cinema || (independent && formats.length === 1)) {
      const brief = await runPlainStage("look", fingerprint(formats, script, cinemaPreset?.id ?? null), () => null,
        async () => cinemaBrief(pkgDir, formats, cinemaPreset, production));
      if (shouldStop("look")) return buildResult("look");
      const plans: CinemaPlan[] = [];
      for (const format of formats) {
        const stage = format === "long" ? "design" : "reel";
        const plan = await runStage<CinemaPlan>(stage, fingerprint(format, brief), () => null,
          async () => planCinema(slug, format, format === "reel" && formats.includes("long"), cinemaPreset, production));
        if (isInputNeeded(plan)) return { ...buildResult(), status: plan.status, nextSteps: plan.nextSteps };
        plans.push(plan);
        primaryPlan ??= plan;
        // What the draft already breaks is said now, while it is cheap to fix; only a passing film is exported.
        if (plan.draftGate.checks.some((check) => check.status === "fail")) emit(stage, "running", formatGateReport(plan.draftGate));
        if (shouldStop(stage)) return buildResult(stage);
      }
      const identity = fingerprint(plans.map((plan) => plan.inputHash), outDir);
      await runPlainStage("assemble", identity, () => null, async () => plans);
      if (!exportCinema || shouldStop("assemble")) {
        // Keep matching cache entries across a draft-only pass without exposing them as new exports.
        state.outputs = previousOutputs.filter((output) => plans.some((plan) =>
          output.format === plan.format && output.cinema?.inputHash === plan.inputHash));
        machine.save();
        return buildResult("assemble");
      }
      outputResults = await runPlainStage("render", identity, () => null, async () => {
        const refused = plans.filter((plan) => plan.draftGate.checks.some((check) => check.status === "fail"));
        if (refused.length) throw new ExportGateError(refused.map((plan) => plan.draftGate));
        const outputs: RenderedOutput[] = [];
        for (const plan of plans) {
          const previous = previousOutputs.find((item) => item.format === plan.format);
          outputs.push(await renderCinemaOutput(plan, outDir, previous, Boolean(request.outDir)));
        }
        state.outputs = outputs;
        return outputs;
      });
      if (shouldStop("render")) return buildResult("render");
      return await finishOutputs(identity, outputResults.map((output, index) => ({ output, storySec: plans[index].durationSec })));
    }
    const shotDurations = authoredTiming ?? narrationResult!.shotDurations;
    const narrationSegments = narrationResult?.segments ?? [];

    // ---- look: measured beats are available before the first picture is authored -------------
    // The approved canvas recipe binds the theme; otherwise a studio project keeps the theme the user chose.
    const recipeTheme = approved?.recipe ? recipeCanvasTheme(approved.recipe) : undefined;
    const chosenTheme = recipeTheme ? { background: recipeTheme.id, accent: recipeTheme.accent } : boundTheme(readPackageFilm(slug));
    const compileOptions = {
      title, slug,
      production,
      maxFootageShots: wantsBroll ? (request.brollMaxClips ?? 4) : 0,
      maxFootageSec: request.brollSeconds ?? 8,
      ...(musicFile ? { music: { src: musicFile, volume: 0.5, duckUnderVoiceover: true } } : {}),
      // A project created in the studio carries the theme the user chose; every recompile keeps it.
      ...(chosenTheme ? { theme: chosenTheme } : {}),
    };
    // Writes a film made anew from the script. Whatever was edited in the film on disk stays, also when it was saved while this run was working; a clash stops the run and says so.
    const remake = (stage: "look" | "design", film: Film): Film => {
      carryExistingSound(readPackageFilm(slug), film);
      const made = remakeFilm(slug, film);
      if (made.kept.length > 0) emit(stage, "running", `kept what was edited in the film: ${made.kept.join(", ")}`);
      if (made.guessed) {
        warnings.push(`This film was made before AIDeos kept a record of edits, so it cannot tell an edit to the pictures from the old design, and the new design replaces both.${made.replaced.length ? ` These differ from design/design.json: ${made.replaced.join(", ")}.` : ""} The film as it was is in videos/${slug}/${BEFORE_REBUILD}.`);
      }
      return made.film;
    };
    const lookFingerprint = fingerprint(script, shotDurations, title, mode, ...(stageControls ? [stageControls] : []));
    const lookRun = await runStage<LookPlan | false>(
      "look", lookFingerprint,
      () => {
        if (mode === "templates") return false;
        const film = readFilm(slug);
        const plan = film ? readCheckedLookPlan(film).plan : undefined;
        if (plan) writeLookMd(slug);
        return plan ?? null;
      },
      async () => {
        if (mode === "templates") return false;
        const skeleton = await compileFilmFromScreenplayAsync(script, narrationSegments, shotDurations, {
          ...compileOptions, textOnly: true, maxFootageShots: 0,
        });
        filmResult = remake("look", skeleton.film);
        const outcome = await planFilmLook(slug, { ...delivery, onProgress: (message) => emit("look", "running", message) });
        if (!outcome.plan) {
          warnings.push(outcome.note, ...outcome.errors);
          return inputNeeded("needs_look", [
            `Read ${path.join(designDir(slug), "LOOK_BRIEF.md")}`,
            `Write ${path.join(designDir(slug), "look.json")}`,
            `Run aideos look check ${slug}`,
            "Re-run the same command to continue.",
          ], outcome.note);
        }
        return outcome.plan;
      },
    );
    if (isInputNeeded(lookRun)) return haltForInput(lookRun);
    const look = lookRun;
    filmResult = readFilm(slug);
    if (shouldStop("look")) return buildResult("look");

    // ---- design: the accepted plan controls treatments and invalidates changed designs -------
    const lookHash = look ? lookPlanFingerprint(slug) : null;
    const designFingerprint = () => fingerprint(script, shotDurations, musicFile ?? null,
      wantsBroll, mode, lookHash, "look-contract-v1", "default-soundtrack-v1", mode === "templates" ? null : designFilesFingerprint(slug),
      ...(stageControls ? [stageControls] : []));

    const designRun = await runStage(
      "design",
      designFingerprint(),
      () => {
        if (!state.designJudge || designAcceptance(state.designJudge) === "needs_design") return null;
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
      },
      async () => {
        const compiled = await compileFilmFromScreenplayAsync(script, narrationSegments, shotDurations, {
          ...compileOptions,
          ...(look ? { lookPlan: look } : {}),
          deviceCaller: request.deviceCaller !== undefined ? request.deviceCaller : environment.NODE_TEST_CONTEXT ? null : await defaultDeviceCaller(),
        });
        remake("design", compiled.film);
        // Every new compile becomes the build's base. A stale first-build snapshot must never
        // resurrect narration, timing or treatments from an earlier run.
        fs.mkdirSync(designDir(slug), { recursive: true });
        fs.writeFileSync(path.join(designDir(slug), "base-film.json"), JSON.stringify(compiled.film, null, 2) + "\n");
        writeVisualChoices(slug, compiled.film, compiled.shotVisuals, compiled.deviceReports);
        emit(
          "design",
          "running",
          `${compiled.film.shots.length} shots, ${compiled.film.canvas.nodes.length} nodes, ` +
            `${compiled.footage.length} shot(s) flagged for footage`,
        );
        const outcome = await designFilm(slug, {
          ...delivery, onProgress: (message) => emit("design", "running", message),
        });
        state.designJudge = outcome.judge;
        emit("design", "running", `design: ${outcome.note}`);
        if (outcome.source === "needs_design" || outcome.judge && designAcceptance(outcome.judge) === "needs_design") {
          warnings.push(outcome.note);
          if (outcome.status) warnings.push(formatBuildStatus(slug, outcome.status));
          return inputNeeded("needs_design", [
            `Read ${path.join(designDir(slug), "BRIEF.md")}`,
            `Write ${path.join(designDir(slug), "design.json")} and its visuals/*.svg assets`,
            `Run aideos design build ${slug}`,
            "Re-run the same command to continue.",
          ], outcome.note);
        }
        const designed = readFilm(slug);
        if (!designed || (mode !== "templates" && !designed.scene)) throw new Error("design did not produce a scene film");
        return { ...compiled, film: designed };
      },
      () => designFingerprint(),
    );
    if (isInputNeeded(designRun)) return haltForInput(designRun);
    const design = designRun;
    design.film = await changeFilm(slug, (film) => prepareDefaultSoundtrack(setBeatCuts(film, production?.cutOnBeat === "on"), production && !formats.includes("long") ? "reel" : "long", (message) => {
      warnings.push(message);
      emit("design", "done", message);
    }), { owner: false, generated: true });
    filmResult = design.film;
    if (shouldStop("design")) return buildResult("design");

    // The reel fingerprint includes film.json, so finish its end-card input before recording the
    // reel stage. Assembly reuses this same value when it writes the long and reel films.
    try {
      const endCardLine = await ensureEndCardVoice(slug);
      design.film = endCardLine.film;
      if (endCardLine.notice) warnings.push(`end card: ${endCardLine.notice}`);
    } catch (err) {
      warnings.push(`end card line could not be attached (${err instanceof Error ? err.message : String(err)}); the card stays silent`);
    }

    // ---- reel: same picture and voice, separate condensed narration when the long does not fit.
    const reelPlan = independent ? await planCinema(slug, "reel", true, cinemaPreset, production) : undefined;
    if (isInputNeeded(reelPlan)) return haltForInput(reelPlan);
    // Cinema edits affect the render, never the Canvas long assembly or its audio.
    const reelFingerprint = () => fingerprint(reelSourceFingerprint(slug), request.reel ?? mode, formats.includes("reel"), ...(reelPlan ? ["cinema"] : []));
    const reelRun = await runStage<Film | false>("reel", reelFingerprint(), () => {
      if (reelPlan || !formats.includes("reel")) return false;
      if (!fs.existsSync(path.join(pkgDir, "reel/status.json"))) return null;
      try { return readReelFilm(slug) ? reelForRender(slug) : null; } catch { return null; }
    }, async () => {
      if (reelPlan || !formats.includes("reel")) return false;
      const outcome = await deliverReel(slug, {
        ...delivery, mode: request.reel ?? (mode === "templates" ? "inline" : mode),
        llmCaller: request.reelLlmCaller !== undefined ? request.reelLlmCaller : request.designLlmCaller,
        synthesize: request.reelSynthesizer,
        onProgress: (message) => emit("reel", "running", message),
      });
      if (outcome.status === "needs_reel_cut") return inputNeeded(outcome.status, outcome.nextSteps, outcome.note);
      return outcome.film;
    }, () => reelFingerprint());
    if (isInputNeeded(reelRun)) return haltForInput(reelRun);
    let reelFilm = reelRun;
    if (shouldStop("reel")) return buildResult("reel");

    // ---- broll: render footage on the GPU and wire it into the film --------------------------
    // On a resume the design stage is cached, so its footage requests have to be rebuilt from
    // the film. They are rebuilt the same way the design stage builds them - same budget, same
    // headroom - because a request that differs returns a clip the assemble stage then drops.
    const footageBudget = request.brollSeconds ?? 8;
    const footageRequests = !wantsBroll
      ? []
      : design.footage.length > 0
        ? design.footage
        : readFilm(slug)?.shots
            .filter((s) => s.needsFootage)
            .map((s) => ({
              shotId: s.id,
              prompt: s.visualDirection ?? s.scriptText ?? "",
              seconds: Math.min(footageBudget, Math.max(3, s.dur + FOOTAGE_HEADROOM_SEC)),
            })) ?? [];

    const brollClips = await runPlainStage<BrollClip[]>(
      "broll",
      fingerprint(footageRequests, wantsBroll, request.brollEngine ?? "ssh-wangp"),
      () => !wantsBroll || footageRequests.length === 0 ? [] :
        state.brollClips.length > 0 && state.brollClips.every((c) => fs.existsSync(c.path)) ? state.brollClips : null,
      async () => {
        if (!wantsBroll || footageRequests.length === 0) {
          emit("broll", "running", "no footage requested");
          state.brollClips = [];
          return [];
        }
        const engineName = request.brollEngine ?? "ssh-wangp";
        const footageDir = path.join(pkgDir, "footage");
        await fsp.mkdir(footageDir, { recursive: true });

        const clips: BrollClip[] = [];
        for (const [index, job] of footageRequests.entries()) {
          const dest = path.join(footageDir, `${job.shotId}.mp4`);
          if (fs.existsSync(dest)) {
            emit("broll", "running", `${job.shotId}: reusing the clip already on disk`);
          } else {
            emit("broll", "running", `rendering clip ${index + 1}/${footageRequests.length} for ${job.shotId}`,
              index / footageRequests.length);
            await renderOneClip(engineName, job, dest, (message, progress) =>
              emit("broll", "running", message, (index + (progress ?? 0)) / footageRequests.length));
          }
          const probe = describeVideo("long", dest);
          clips.push({
            shotId: job.shotId,
            prompt: job.prompt,
            path: dest,
            // public/videos is a symlink to videos/, so this is what staticFile() resolves.
            staticPath: `videos/${slug}/footage/${job.shotId}.mp4`,
            durationSec: probe.durationSec,
            width: probe.width,
            height: probe.height,
          });
        }
        state.brollClips = clips;
        return clips;
      },
    );
    clipResults = brollClips;
    if (shouldStop("broll")) return buildResult("broll");

    // ---- assemble: wire footage in, install as the active film, validate ---------------------
    // Predict the deterministic wired output so a completed assembly is compared by its final films on resume.
    const footageForAssembly = (film: Film): Film => brollClips.reduce((current, clip) => {
      const shot = current.shots.find((candidate) => candidate.id === clip.shotId);
      if (!shot || clip.durationSec + 0.05 < shot.dur) return current;
      const inset = shot.blocks.find((block) => block.c === "AnalogyInset");
      const caption = inset && "caption" in inset ? inset.caption : shot.ch ?? "";
      return withFootage(current, clip.shotId, clip.staticPath, caption);
    }, film);
    const expectedAssembled = footageForAssembly(design.film);
    const expectedReel = reelFilm ? footageForAssembly(reelFilm) : false;
    const assemblyFingerprint = (long: Film, reel: Film | false) => fingerprint(
      withoutEndCardVoice(long), reel && withoutEndCardVoice(reel), brollClips.map((clip) => clip.staticPath),
    );
    const assembled = await runPlainStage<Film>(
      "assemble",
      assemblyFingerprint(expectedAssembled, expectedReel),
      () => readFilm(slug),
      async () => {
        for (const clip of brollClips) {
          const shot = design.film.shots.find((s) => s.id === clip.shotId);
          if (!shot) {
            warnings.push(`clip for "${clip.shotId}" has no matching shot and was not wired in`);
            continue;
          }
          if (clip.durationSec + 0.05 < shot.dur) {
            warnings.push(
              `clip for "${clip.shotId}" is ${clip.durationSec.toFixed(2)}s but its shot runs ` +
                `${shot.dur.toFixed(2)}s; the tail would render black, so the clip was dropped`,
            );
            continue;
          }
        }

        const film = await changeFilm(slug, footageForAssembly, { owner: false, generated: true });
        if (expectedReel) {
          reelFilm = writeReelFilm(slug, { ...expectedReel, endCardVoice: film.endCardVoice });
          const status = JSON.parse(fs.readFileSync(path.join(pkgDir, "reel/status.json"), "utf8")) as ReelBuildStatus;
          recordReelStatus(slug, { ...status, fingerprint: reelSourceFingerprint(slug) });
        }
        const wired = film.shots.filter((s) => s.blocks.some((b) => b.c === "AnalogyInset" && Boolean(b.src))).length;
        emit("assemble", "running", `${wired} shot(s) carry B-roll`);
        return film;
      },
      () => assemblyFingerprint(readFilm(slug)!, reelFilm || false),
      () => [{ stage: "reel", fingerprint: reelFingerprint() }],
    );
    filmResult = assembled;
    if ((reelPlan && !exportCinema) || shouldStop("assemble")) return buildResult("assemble");

    // ---- render: produce the deliverables ----------------------------------------------------
    const stageBackend = environment.AIDEOS_STAGE_BACKEND;
    const renderFingerprint = fingerprint(
      assembled,
      reelFilm,
      formats,
      brollClips.map((c) => c.staticPath),
      "master-audio-v1",
      ...(reelPlan ? ["independent-cinema"] : []),
      // Keep the existing CPU identity and distinguish explicit Vulkan renders on resume.
      ...(stageBackend === undefined || stageBackend === "cpu" ? [] : [{ stageBackend }]),
      deliver ? deliveryRoot() : outDir,
      deliver,
      // Partial renders have a separate cache identity.
      ...(request.renderFrames ? [request.renderFrames] : []),
    );

    // The native fingerprint covers the long. Check the independent reel separately.
    let reusableLong: RenderedOutput | undefined;
    // The formats whose render job ran the export gate in this run; a reused video is held to it again.
    const gated = new Set<ProductionFormat>();
    const outputs = await runPlainStage<RenderedOutput[]>(
      "render",
      renderFingerprint,
      async () => {
        const cached = state.outputs.filter((o) => formats.includes(o.format));
        if (cached.length !== formats.length || cached.some((o) => !o.cinema && !fs.existsSync(o.path))) return null;
        if (deliver && !(await Promise.all(cached.filter((output) => !output.cinema).map(hasDeliveredMaster))).every(Boolean)) return null;
        if (reelPlan) {
          reusableLong = cached.find((output) => output.format === "long");
          return null;
        }
        return cached;
      },
      async () => {
        // Keep the existing all-format deliverable preflight before producing any output.
        const nativeFormats = reelPlan ? formats.filter((format) => format !== "reel") : formats;
        assertVideoDeliverable(nativeFormats.map((format) => ({ film: format === "reel" ? reelForRender(slug) : assembled, format })));
        if (!request.renderFrames) {
          if (reelPlan?.draftGate.checks.some((check) => check.status === "fail")) throw new ExportGateError([reelPlan.draftGate]);
          await assertFilmsFinished(nativeFormats.map((format) => ({ film: format === "reel" ? reelForRender(slug) : assembled, format })),
            (message) => emit("render", "running", message));
        }
        const produced: RenderedOutput[] = [];
        for (const format of formats) {
          if (format === "long" && reusableLong) {
            produced.push(reusableLong);
            continue;
          }
          if (format === "reel" && reelPlan) {
            produced.push(await renderCinemaOutput(reelPlan, outDir, previousOutputs.find((o) => o.format === "reel"), Boolean(request.outDir)));
            continue;
          }
          const outputFilm = format === "reel" ? reelForRender(slug) : assembled;
          const outPath = request.outDir ? path.join(outDir, `${slug}-${format}.mp4`) : path.join(outDir, `${format}.mp4`);
          // The native renderer draws every format; a film it cannot draw fails this stage with the reason.
          const renderer = createNativeRenderer({ onLog: (message, progress) => emit("render", "running", message, progress) });
          const job = createRenderJob({
            film: outputFilm, format, outPath, profile: "final", frames: request.renderFrames,
            delivery: deliver ? { title: assembled.title } : undefined, noReplace: Boolean(request.outDir),
          }, renderer, { onLog: (message) => emit("render", "running", message) });
          const { output, master } = await job.run();
          gated.add(format);
          if (master.status === "skipped") warnings.push(`${format} master skipped: ${master.reason}`);
          produced.push(output);
        }
        writeDescriptionCredits(path.join(pkgDir, "renders"), [assembled, ...(reelFilm ? [reelFilm] : [])]);
        state.outputs = produced;
        return produced;
      },
    );
    outputResults = outputs;
    if (shouldStop("render")) return buildResult("render");

    return await finishOutputs(fingerprint(outputs.map((o) => [o.path, o.sizeBytes])), outputs.map((output) => {
      if (output.cinema) return { output, storySec: reelPlan?.durationSec ?? output.durationSec };
      const film = output.format === "reel" && reelFilm ? reelFilm : assembled;
      return { output, film, gated: gated.has(output.format), storySec: film.voiceover?.durationSec ?? narrationResult?.totalAudioDuration ?? film.shots.reduce((sum, shot) => sum + shot.dur, 0) };
    }));
  } catch (err) {
    throw err instanceof ProductionError
      ? err
      : new ProductionError(current, err instanceof Error ? err.message : String(err), err);
  } finally {
    // A stage this run still holds as running (an exit outside runStage) must not stay running on disk.
    machine.release(runId, "interrupted: the run ended before this stage finished");
  }
}

/**
 * The verify stage's length and silence findings for one rendered output. A full render runs the
 * narration plus the format's end card (src/dl/delivery.ts); a partial render (renderFrames) only
 * the window it was asked for. Only the story is held to having no long silence, because the end
 * card may be quiet by design.
 */
export function deliveredOutputWarnings(input: {
  film: Film;
  format: ProductionFormat;
  durationSec: number;
  narrationSec: number;
  silences: Array<{ startSec: number; durationSec: number }>;
  renderFrames?: [number, number];
  allowSilencePauses?: boolean;
  silenceToleranceSec?: number;
}): string[] {
  const { film, format, durationSec, narrationSec, silences, renderFrames, allowSilencePauses, silenceToleranceSec } = input;
  const warnings: string[] = [];
  const delivery = stageSegments(film, format);
  const cardSec = delivery.card ? delivery.card.durationInFrames / delivery.fps : 0;
  const expected = renderFrames ? (renderFrames[1] - renderFrames[0] + 1) / film.fps : narrationSec + cardSec;
  if (Math.abs(durationSec - expected) > 1.0) {
    warnings.push(
      `${format} runs ${durationSec.toFixed(2)}s but the ${film.production?.voice === "off" ? "authored timing" : "narration"}` +
        `${cardSec > 0 && !renderFrames ? ` plus the ${cardSec.toFixed(1)}s end card` : ""} is ` +
        `${expected.toFixed(2)}s${film.production?.voice === "off" ? "" : "; picture and voice are not the same length"}`,
    );
  }
  const storyEndFrame = delivery.segments[0].to;
  const storyEndSec = renderFrames
    ? Math.max(0, Math.min(renderFrames[1] + 1, storyEndFrame) - renderFrames[0]) / delivery.fps
    : storyEndFrame / delivery.fps;
  return [...warnings, ...longSilenceWarnings({ format, storyEndSec, silences, allowSilencePauses, silenceToleranceSec })];
}

interface SilenceCheck {
  format: ProductionFormat;
  silences: Array<{ startSec: number; durationSec: number }>;
  allowSilencePauses?: boolean;
  silenceToleranceSec?: number;
}

// Finds the first silence inside the story that is too long to be a pause.
function longSilenceWarnings({ format, silences, storyEndSec, allowSilencePauses, silenceToleranceSec }: SilenceCheck & { storyEndSec: number }): string[] {
  const maxSilenceSec = allowSilencePauses ? Math.max(2.5, silenceToleranceSec ?? 2.5) : 2.5;
  const longSilence = storyRanges(silences.map((s) => ({ start: s.startSec, end: s.startSec + s.durationSec })), storyEndSec)
    .map((s) => ({ startSec: s.start, durationSec: s.end - s.start }))
    .find((s) => s.durationSec > maxSilenceSec);
  return longSilence ? [`${format} has ${longSilence.durationSec.toFixed(1)}s of silence at ${longSilence.startSec.toFixed(1)}s`] : [];
}

// The verify stage's length and silence findings for a Cinema video, whose program has no end card of its own.
function cinemaOutputWarnings({ durationSec, storySec, ...silence }: SilenceCheck & { durationSec: number; storySec: number }): string[] {
  return [
    ...(Math.abs(durationSec - storySec) > 1.0 ? [`${silence.format} runs ${durationSec.toFixed(2)}s but its Cinema timeline is ${storySec.toFixed(2)}s`] : []),
    ...longSilenceWarnings({ ...silence, storyEndSec: storySec }),
  ];
}

// The film minus its derived end card line, for fingerprints of what the design produced.
function withoutEndCardVoice(film: Film): Film {
  const rest = { ...film };
  delete rest.endCardVoice;
  return rest;
}

/** Every stage name, in order. Exported so callers can render a progress UI without guessing. */
export const stages = PRODUCTION_STAGES;

/** Restores src/dl/activeFilm.ts to a previously captured body. Used when a run must not stick. */
export { readActiveFilmSource, restoreActiveFilmSource };
