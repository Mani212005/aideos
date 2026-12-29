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

import { prepareDefaultSoundtrack } from "../defaultSoundtrack";
import { setBeatCuts } from "../beatTiming/record";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import type { Film } from "../../src/dl/schema";
import type { ProduceAudioResult } from "../audio";
import { splitIntoSentences } from "../narrationFlow";
import { DEFAULT_KOKORO_SPEED } from "../tts";
import { productionCaptionsOff } from "../../src/dl/productionControls";
import { ensureEndCardVoice } from "../endCard/voice";
import { readRecordedNarration } from "./recordedNarration";
import { OWN_RECORDING } from "../voiceOfChoice";
import { planCinema, type CinemaPlan } from "./cinema";
import { parseClaudeScript, plainTextToTaggedScript } from "../scriptIntake";
import { traceBus } from "../agentBridge";
import { flattenScreenplay } from "./design";
import {
  changeFilm,
  readActiveFilmSource,
  readFilm,
  restoreActiveFilmSource,
  readPackageFilm,
  filmFilePath,
} from "./filmStore";
import { findClosingAsk } from "../exportGate/cta";
import { assembleFilm, assemblyFingerprintParts, wireFootageClips } from "./assembleStage";
import { checkCachedBroll, renderBrollClips, resolveFootageRequests } from "./brollStage";
import { runCinemaBranch } from "./cinemaStage";
import { checkCachedDesign, designFingerprintParts, lookPlanFingerprint, runDesignStage } from "./designStage";
import { checkCachedLook, lookFingerprint, runLookStage } from "./lookStage";
import { findAdoptableNarration, narrateFingerprint, runNarrateStage } from "./narrateStage";
import { checkCachedReel, reelFingerprintParts, runReelStage } from "./reelStage";
import { checkCachedRender, renderFilmOutputs, renderFingerprintParts } from "./renderStage";
import { settleProductionRequest } from "./settleRequest";
import { verifyOutputs, type ExportedOutput } from "./verifyStage";
import { boundTheme } from "../../src/projectTheme";
import { createRunMachine, isInputNeeded, stageFingerprint, type InputNeeded } from "./runMachine";
import { saveRunState } from "./runState";
import {
  PRODUCTION_STAGES,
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
  const {
    title, slug, pkgDir, outDir, deliver, resume, forced, mode, delivery, wantsBroll,
    runId, owner, state, previousOutputs, channelSlug, channelDefaults, cinemaPreset,
    recipeTheme, musicFile, intakeScript, cinema, formats, exportCinema, independent,
    production, stageControls, authoredTiming, effectiveTtsBackend, effectiveVoice,
    warnings,
  } = settleProductionRequest(request);
  const machine = createRunMachine(state, saveRunState);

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
      const verifyWarnings = await verifyOutputs({
        outputs, pkgDir, channelSlug, production,
        allowSilencePauses: channelDefaults?.allowSilencePauses,
        silenceToleranceSec: channelDefaults?.silenceToleranceSec,
        renderFrames: request.renderFrames,
        skipVerify: request.skipVerify,
        onProgress: (message) => emit("verify", "running", message),
      });
      warnings.push(...verifyWarnings);
      return true;
    });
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
    const script = plainTextToTaggedScript(intakeScript, { speed: request.speed ?? DEFAULT_KOKORO_SPEED });
    await runPlainStage(
      "intake",
      stageFingerprint(script, title, slug, ...(stageControls ? [stageControls] : [])),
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
    const narrationFingerprint = narrateFingerprint({
      script, ttsBackend: effectiveTtsBackend, voice: effectiveVoice,
      narrationRate: production?.narrationRate, speed: request.speed,
      language: request.language, cta: production?.cta,
    });
    const recorded = findAdoptableNarration({
      pkgDir, script, record: machine.record("narrate"),
      hasAuthoredTiming: Boolean(authoredTiming), resume, forced: forced.has("narrate"),
      keepRecordedNarration: request.keepRecordedNarration,
    });
    if (recorded) {
      machine.adopt("narrate", narrationFingerprint);
      emit("narrate", "running", `using the recorded narration in the package (voiceover.wav, ${recorded.totalAudioDuration.toFixed(2)}s, ${recorded.ttsBackend}); not synthesizing it again`);
    }

    if (authoredTiming) {
      await runPlainStage("narrate", stageFingerprint(script, "shot-timing", authoredTiming), () => true, async () => {
        emit("narrate", "running", `using authored timing for ${authoredTiming.length} shots with voice disabled`);
        return true;
      });
    } else narrationResult = await runPlainStage<ProduceAudioResult>(
      "narrate",
      narrationFingerprint,
      () => readRecordedNarration(pkgDir, script),
      async () => {
        const narrated = await runNarrateStage({
          slug, pkgDir, script, intakeSource: intakeScript,
          ttsBackend: effectiveTtsBackend, voice: effectiveVoice,
          language: request.language, speed: request.speed,
          production, cinema,
          onProgress: (message, progress) => emit("narrate", "running", message, progress),
        });
        warnings.push(...narrated.warnings);
        return narrated.result;
      },
    );
    if (shouldStop("narrate")) return buildResult("narrate");
    if (cinema || (independent && formats.length === 1)) {
      return await runCinemaBranch({
        slug, pkgDir, outDir, customOutDir: Boolean(request.outDir), script, formats,
        cinemaPreset, channelDarkroom: channelDefaults?.darkroomPreset, production, exportCinema, previousOutputs,
        shouldStop, runStage, runPlainStage,
        onProgress: (stage, message) => emit(stage, "running", message),
        onPrimaryPlan: (plan) => { primaryPlan = plan; },
        saveCachedOutputs: (outputs) => { state.outputs = outputs; machine.save(); },
        setRenderedOutputs: (outputs) => { state.outputs = outputs; outputResults = outputs; },
        buildResult, finishOutputs,
      });
    }
    const shotDurations = authoredTiming ?? narrationResult!.shotDurations;
    const narrationSegments = narrationResult?.segments ?? [];

    // ---- look: measured beats are available before the first picture is authored -------------
    // The approved canvas recipe binds the theme; otherwise a studio project keeps the theme the user chose.
    const chosenTheme = recipeTheme ?? boundTheme(readPackageFilm(slug));
    const compileOptions = {
      title, slug,
      production,
      maxFootageShots: wantsBroll ? (request.brollMaxClips ?? 4) : 0,
      maxFootageSec: request.brollSeconds ?? 8,
      ...(musicFile ? { music: { src: musicFile, volume: 0.5, duckUnderVoiceover: true } } : {}),
      // A project created in the studio carries the theme the user chose; every recompile keeps it.
      ...(chosenTheme ? { theme: chosenTheme } : {}),
    };
    const ownRecording = narrationResult?.ttsBackend === OWN_RECORDING;
    const lookRun = await runStage(
      "look",
      lookFingerprint({ script, shotDurations, title, mode, stageControls }),
      () => checkCachedLook({ slug, mode }),
      async () => {
        const result = await runLookStage({
          slug, script, shotDurations, narrationSegments, mode, compileOptions,
          delivery, ownRecording, onProgress: (message) => emit("look", "running", message),
        });
        warnings.push(...result.warnings);
        if (result.film) filmResult = result.film;
        if ("inputNeeded" in result) return result.inputNeeded;
        return result.plan;
      },
    );
    if (isInputNeeded(lookRun)) return haltForInput(lookRun);
    const look = lookRun;
    filmResult = readFilm(slug);
    if (shouldStop("look")) return buildResult("look");

    // ---- design: the accepted plan controls treatments and invalidates changed designs -------
    const lookHash = look ? lookPlanFingerprint(slug) : null;
    const designFingerprint = () => stageFingerprint(...designFingerprintParts({
      slug, script, shotDurations, musicFile, wantsBroll, mode, lookHash, stageControls,
    }));

    const designRun = await runStage(
      "design",
      designFingerprint(),
      () => checkCachedDesign({ slug, mode, savedDesignJudge: state.designJudge }),
      async () => {
        const result = await runDesignStage({
          slug, script, shotDurations, narrationSegments, mode, look, compileOptions,
          delivery, ownRecording, deviceCaller: request.deviceCaller,
          onProgress: (message) => emit("design", "running", message),
        });
        warnings.push(...result.warnings);
        state.designJudge = result.designJudge;
        if ("inputNeeded" in result) return result.inputNeeded;
        return { film: result.film, footage: result.footage };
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
    const reelPlan = independent ? await planCinema(slug, "reel", true, cinemaPreset, production, channelDefaults?.darkroomPreset) : undefined;
    if (isInputNeeded(reelPlan)) return haltForInput(reelPlan);
    const reelTarget = { slug, includesReel: formats.includes("reel"), hasCinemaReelPlan: Boolean(reelPlan) };
    // Cinema edits affect the render, never the Canvas long assembly or its audio.
    const reelFingerprint = () => stageFingerprint(...reelFingerprintParts({ ...reelTarget, reelMode: request.reel ?? mode }));
    const reelRun = await runStage<Film | false>(
      "reel", reelFingerprint(),
      () => checkCachedReel({ ...reelTarget, pkgDir }),
      () => runReelStage({
        ...reelTarget, designMode: mode, reelMode: request.reel,
        skipAgent: delivery.skipAgent, agentTimeoutMs: delivery.agentTimeoutMs,
        llmCaller: request.reelLlmCaller !== undefined ? request.reelLlmCaller : request.designLlmCaller,
        synthesize: request.reelSynthesizer, onProgress: (message) => emit("reel", "running", message),
      }),
      () => reelFingerprint(),
    );
    if (isInputNeeded(reelRun)) return haltForInput(reelRun);
    let reelFilm = reelRun;
    if (shouldStop("reel")) return buildResult("reel");

    // ---- broll: render footage on the GPU and wire it into the film --------------------------
    const footageRequests = resolveFootageRequests({
      slug, wantsBroll, designFootage: design.footage, maxFootageSec: compileOptions.maxFootageSec,
    });
    const brollEngine = request.brollEngine ?? "ssh-wangp";
    const brollClips = await runPlainStage<BrollClip[]>(
      "broll",
      stageFingerprint(footageRequests, wantsBroll, brollEngine),
      () => checkCachedBroll({ wantsBroll, footageRequests, savedClips: state.brollClips }),
      async () => {
        const clips = await renderBrollClips({
          slug, pkgDir, wantsBroll, footageRequests, engineName: brollEngine,
          onProgress: (message, progress) => emit("broll", "running", message, progress),
        });
        state.brollClips = clips;
        return clips;
      },
    );
    clipResults = brollClips;
    if (shouldStop("broll")) return buildResult("broll");

    // ---- assemble: wire footage in, install as the active film, validate ---------------------
    // Predict the deterministic wired output so a completed assembly is compared by its final films on resume.
    const expectedAssembled = wireFootageClips(design.film, brollClips);
    const expectedReel = reelFilm ? wireFootageClips(reelFilm, brollClips) : false;
    const assemblyFingerprint = (long: Film, reel: Film | false) => stageFingerprint(...assemblyFingerprintParts(long, reel, brollClips));
    const assembled = await runPlainStage<Film>(
      "assemble",
      assemblyFingerprint(expectedAssembled, expectedReel),
      () => readFilm(slug),
      async () => {
        const result = await assembleFilm({
          slug, pkgDir, designFilm: design.film, expectedReel, brollClips,
          onProgress: (message) => emit("assemble", "running", message),
        });
        warnings.push(...result.warnings);
        if (result.reelFilm) reelFilm = result.reelFilm;
        return result.film;
      },
      () => assemblyFingerprint(readFilm(slug)!, reelFilm || false),
      () => [{ stage: "reel", fingerprint: reelFingerprint() }],
    );
    filmResult = assembled;
    if ((reelPlan && !exportCinema) || shouldStop("assemble")) return buildResult("assemble");

    // ---- render: produce the deliverables ----------------------------------------------------
    const renderFingerprint = stageFingerprint(...renderFingerprintParts({
      assembled, reelFilm, formats, brollClips, reelPlan, outDir, deliver, renderFrames: request.renderFrames,
    }));

    // The native fingerprint covers the long. Check the independent reel separately.
    let reusableLong: RenderedOutput | undefined;
    // The formats whose render job ran the export gate in this run; a reused video is held to it again.
    const gated = new Set<ProductionFormat>();
    const outputs = await runPlainStage<RenderedOutput[]>(
      "render",
      renderFingerprint,
      async () => {
        const checked = await checkCachedRender({ savedOutputs: state.outputs, formats, deliver, reelPlan });
        reusableLong = checked.reusableLong;
        return checked.cached;
      },
      async () => {
        const rendered = await renderFilmOutputs({
          slug, pkgDir, assembled, reelFilm, reelPlan, formats, outDir,
          customOutDir: Boolean(request.outDir), deliver, renderFrames: request.renderFrames,
          reusableLong, previousOutputs, onProgress: (message, progress) => emit("render", "running", message, progress),
        });
        warnings.push(...rendered.warnings);
        for (const format of rendered.gated) gated.add(format);
        state.outputs = rendered.outputs;
        return rendered.outputs;
      },
    );
    outputResults = outputs;
    if (shouldStop("render")) return buildResult("render");

    return await finishOutputs(stageFingerprint(outputs.map((o) => [o.path, o.sizeBytes])), outputs.map((output) => {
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

/** Every stage name, in order. Exported so callers can render a progress UI without guessing. */
export const stages = PRODUCTION_STAGES;

/** Restores src/dl/activeFilm.ts to a previously captured body. Used when a run must not stick. */
export { readActiveFilmSource, restoreActiveFilmSource };
