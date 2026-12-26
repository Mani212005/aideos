/**
 * File Description: Command-line interface for producing, directing, look planning, designing (including the illustrated stage's picture cache), reviewing, rendering Aideos films, adding user assets and checking characters.
 * Every authoring command (produce, film, direct) needs the owner's approved channel, style recipe and music first;
 * `aideos approval` proposes and confirms them.
 * Inputs and outputs: CLI arguments and subcommands -> runs production pipeline, review, or inspection commands.
 * Used by: bin/aideos (which leaves the channel banner of a backend command to this process), npm run backend (entry point), backend/pipeline/pipeline.test.ts.
 */

import { REPO_ROOT as repositoryRoot } from "./paths";

import { Command, Option } from "commander";
import fs from "fs/promises";
import path from "path";
import { execFileSyncBounded } from "./proc";
import dotenv from "dotenv";
import type { Film } from "../src/dl/schema";
import { productionControlsSchema } from "../src/dl/productionControls";
import { draftStopAfter, type DesignMode, type ProductionFormat, type ProductionProgress, type ProductionStage, type ProductionRequest, type RenderedOutput } from "./pipeline/types";
import type { DirectorRequest } from "./pipeline/director";
import type { TtsBackendName } from "./tts";
import type { VcdLanguagePreference } from "./vcdClient";
import { registerAllCheckCommands, rewriteAllCheckArgv } from "./allCheck/cli";
import { registerVerdictCommands } from "./lessons/cli";
import { registerVoicePolish } from "./audio/voiceBooth/cli";
import { registerAudioCommands } from "./audioLibrary/cli";
import { registerBeatCommand } from "./beatTiming/cli";
import { registerCharacterCommands } from "./characters/commands";
import { registerReelCommands } from "./reelCut/cli";
import { registerCompareCommands } from "./compare/cli";
import { registerStudyCommands } from "./study/cli";
import { registerPictureCommands } from "./pictures/commands";
import { registerBlockingCommands } from "./blocking/commands";
import { registerAssetCommands } from "./assets/cli";
import { registerClipCommands } from "./clips/commands";
import { registerCinemaCommands } from "./cinema/cli";
import { registerGateCommand } from "./exportGate/cli";
import { registerChannelCommands } from "./channels/cli";
import { registerYoutubeCommands } from "./youtube/cli";
import { registerFilmApprovalCommands } from "./filmApproval/cli";
import { registerToolboxCommand } from "./toolbox/cli";
import { registerVisionCommand } from "./vision/cli";
import { environment } from "./env";
import { channelBanner, releaseChannel } from "./releaseChannel";

// bin/aideos leaves the channel banner of a backend command to this process, so a call starts one Node process instead
// of two. It names the checkout in AIDEOS_CHANNEL_BANNER, which is cleared here so no child process prints it again.
const channelBannerRoot = environment.AIDEOS_CHANNEL_BANNER;
if (channelBannerRoot) {
  delete environment.AIDEOS_CHANNEL_BANNER;
  console.error(channelBanner(releaseChannel(channelBannerRoot), environment.NO_COLOR !== undefined));
}

dotenv.config({ quiet: true });

/** Resolved from the module, not the shell, so the CLI works from any cwd. */
const ROOT = repositoryRoot;
const GENERATED_PATH = path.join(ROOT, "src/dl/films/generated.ts");
const ACTIVE_FILM_PATH = path.join(ROOT, "src/dl/activeFilm.ts");

const program = new Command();
registerReelCommands(program);
registerPictureCommands(program);
registerBlockingCommands(program);
registerAssetCommands(program);
registerClipCommands(program);
program
  .name("aideos-backend")
  .description("Generate and render Aideos films from natural language")
  .version("1.0.0");



/** The npm launcher for this platform (Windows installs it as npm.cmd, which a direct spawn needs spelled out). */
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

/** The longest one format render may run (ms) before it is killed: two hours, far past any real film. */
const RENDER_TIMEOUT_MS = 2 * 60 * 60_000;

const FORMATS = {
  long: { script: "render", label: "long (1920x1080) -> the title library" },
  reel: { script: "render:reel", label: "reel (1080x1920) -> the title library" },
} as const;

/** Keeps the hand-written explanation that makes this file readable. */
const activeFilmModule = () =>
  `import { generatedFilm } from "./films/generated";
import type { Film } from "./schema";

/**
 * Which film renders. One line, so swapping the subject of the whole pipeline
 * is a one-word change rather than a search through the components.
 */
export const ACTIVE_FILM: Film = generatedFilm;
`;

/**
 * Written from the *parsed* film, so the defaults the schema applies are on the
 * page. The raw tool arguments omit them, and a module annotated `Film` that
 * leaves out `w`, `dashed` or `stage` typechecks only by accident.
 */
const generatedModule = (film: Film) =>
  `import type { Film } from "../schema";

/**
 * Generated by \`npm run backend -- produce\`. Regenerating overwrites it.
 *
 * Pure data - the only import is a type, so the validator can load this in
 * plain Node with no React, no fonts and no browser.
 */
export const generatedFilm: Film = ${JSON.stringify(film, null, 2)};
`;

program
  .command("produce")
  .description("Produce an audio-first Aideos film from a narration script")
  .addOption(new Option("--direction <mode>", "creative direction (default canvas)").choices(["canvas", "cinema"]))
  .option("--channel <slug>", "apply defaults from a local channel profile (~/.aideos/channels/<slug>)")
  .option("--slug <slug>", "film package to create or resume; its approval record lives there (derived from the script when omitted)")
  .option("--final-export", "render and review the Cinema draft")
  .requiredOption("--script <script>", "Narration script text")
  .option("--out <dir>", "Output directory for generated files", "public")
  .option("--tts <backend>", "speech synthesizer (vcd for My voice, the voice of choice [default]; kokoro, google, say, tone only with the captain's word)")
  .option("--voice <voice>", "voice id for the chosen synthesizer")
  .option("--language <lang>", "narration language for My voice (auto, en, or hi)")
  .option("--music <src>", "background music file in public/; must match the film's approved custom track (used when omitted)")
  .option("--sfx", "Automatically place transition sound effects at segment boundaries")
  .addOption(
    new Option("--format <format>", "which composition to render")
      .choices(["long", "reel", "both", "none"])
      .default("none"),
  )
  .action(
    async (options: {
      script: string;
      slug?: string;
      channel?: string;
      direction?: ProductionRequest["direction"];
      finalExport?: boolean;
      out: string;
      tts?: TtsBackendName;
      voice?: string;
      language?: VcdLanguagePreference;
      music?: string;
      sfx?: boolean;
      format: "long" | "reel" | "both" | "none";
    }) => {
      if (!options.script || options.script.trim().length === 0) {
        throw new Error("A shot with no narration is not allowed mid-script in v1");
      }

      // The owner says what the film should be, then approves its channel, style and music, before it is authored.
      const { slugify, filmFileRevision, replaceFilmFile } = await import("./pipeline/filmStore");
      const slug = options.slug?.trim() || slugify(options.script.slice(0, 30).trim());
      const { requireFilmApproval, applyApprovedCanvasChoices } = await import("./filmApproval/record");
      const { requireVision, voiceForVision } = await import("./vision/store");
      const vision = requireVision(slug);
      const approved = requireFilmApproval(slug, {
        channel: options.channel, direction: options.direction, music: options.music,
      });
      const channelDefaults = approved.channelDefaults;
      const effectiveDirection = approved.direction;

      if (effectiveDirection === "cinema") {
        const { runProduction } = await import("./pipeline/run");
        const result = await runProduction({
          script: options.script, title: options.script.slice(0, 30).trim(), slug,
          channel: approved.record.channel,
          direction: "cinema", finalExport: options.finalExport, ttsBackend: options.tts,
          voice: options.voice, language: options.language,
          formats: options.format === "both" ? ["long", "reel"] : options.format === "none" ? undefined : [options.format],
          outDir: options.out === "public" ? undefined : options.out,
        }, (event) => console.log(formatProgress(event)));
        console.log(result.status, result.filmPath);
        for (const step of result.nextSteps ?? []) console.log(step);
        for (const output of result.outputs) printProductionOutput(output);
        if (result.status === "needs_cinema") process.exitCode = 3;
        return;
      }
      const voice = voiceForVision(vision, {
        named: { backend: options.tts, voice: options.voice },
        fromChannel: { backend: channelDefaults.ttsBackend, voice: channelDefaults.voice },
        silent: false,
      });
      if (voice.notice) console.log(voice.notice);
      const { settleFilm, settlingAnswers } = await import("./filmSettings");
      const { controls: production, notes } = settleFilm(settlingAnswers(slug, vision), undefined);
      for (const note of notes) console.log(note);
      const { produceAudioPipeline, buildFilmFromAudioResult } = await import("./audio");
      const { narrationAt } = await import("../src/dl/pacingProfile");
      const { runPreRenderSyncGate } = await import("./ideation/segmentSync");
      const outDir = path.resolve(ROOT, options.out);
      const filmJsonPath = path.join(outDir, "film.json");
      const filmBefore = filmFileRevision(filmJsonPath);
      console.log(`[Audio-First Pipeline] Synthesizing script into audio timing spine...`);

      const audioResult = await produceAudioPipeline(options.script, outDir, {
        backend: voice.backend,
        voice: voice.voice,
        language: options.language,
        ...(production?.narrationRate === undefined ? {} : narrationAt(production.narrationRate)),
      });
      console.log(
        `[Audio-First Pipeline] Concatenated ${audioResult.segments.length} segment(s) into voiceover.wav (${audioResult.totalAudioDuration.toFixed(2)}s total duration)`,
      );

      // Build transition SFX track if requested
      const sfxTrack = options.sfx
        ? audioResult.segments.slice(1).map((seg) => ({
            timeSec: Number(seg.startOffset.toFixed(3)),
            src: "transition.wav",
            volume: 0.8,
          }))
        : undefined;

      const title = options.script.slice(0, 30).trim() || "Produced Film";
      // The approved recipe's theme and the approved music (default soundtrack, custom track or none) bind the film.
      const film = await applyApprovedCanvasChoices(
        { ...buildFilmFromAudioResult(title, audioResult, { sfx: sfxTrack }), ...(production ? { production } : {}) },
        approved,
        options.format === "reel" ? "reel" : "long",
        (message) => console.warn(message),
      );

      console.log(`[Phase 3 - Semantic Sync] Running pre-render sync gate...`);
      const syncResult = await runPreRenderSyncGate(film, audioResult.segments);

      console.log(`[Sync Gate Verdicts]`);
      syncResult.verdicts.forEach((v: any, idx: number) => {
        console.log(
          `  Shot ${v.shotId} (Segment ${idx + 1}): [${v.status.toUpperCase()}] narration="${v.segmentText.slice(0, 35)}..." -> visualDirection="${v.visualDirection.slice(0, 45)}..."`,
        );
      });

      // Save segment->shot mapping artifact
      const mappingArtifactPath = path.join(outDir, "segment_shot_mapping.json");
      await fs.writeFile(
        mappingArtifactPath,
        JSON.stringify(syncResult.segmentShotMappings, null, 2),
        "utf-8",
      );
      console.log(`Saved segment->shot mapping artifact to ${mappingArtifactPath}`);

      replaceFilmFile(filmJsonPath, JSON.stringify(film, null, 2), filmBefore);
      console.log(`Saved film JSON to ${filmJsonPath}`);

      await fs.writeFile(GENERATED_PATH, generatedModule(film), "utf-8");
      console.log(`Saved generated film to ${GENERATED_PATH}`);

      const previousActive = await fs.readFile(ACTIVE_FILM_PATH, "utf-8").catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      await fs.writeFile(ACTIVE_FILM_PATH, activeFilmModule(), "utf-8");
      console.log(`Updated activeFilm.ts to use generatedFilm.`);

      console.log(`Validating...`);
      try {
        execFileSyncBounded(NPM, ["run", "validate"], { stdio: "inherit", cwd: ROOT, shell: process.platform === "win32" });
        console.log(`Validation successful.`);
      } catch {
        if (previousActive !== null) {
          await fs.writeFile(ACTIVE_FILM_PATH, previousActive, "utf-8");
        }
        throw new Error("Validation failed.");
      }

      if (options.format !== "none") {
        const formats =
          options.format === "both" ? (["long", "reel"] as const) : ([options.format] as const);
        for (const key of formats) {
          console.log(`Rendering ${FORMATS[key].label}...`);
          try {
            const extraArgs = ["--", "--channel", approved.record.channel];
            execFileSyncBounded(NPM, ["run", FORMATS[key].script, ...extraArgs], { stdio: "inherit", cwd: ROOT, timeout: RENDER_TIMEOUT_MS, shell: process.platform === "win32" });
          } catch {
            throw new Error(`Render failed for the ${key} format.`);
          }
        }
        console.log(`Render complete.`);
      }
    },
  );

/** Renders a progress event as one readable CLI line. */
function formatProgress(event: ProductionProgress): string {
  const seconds = (event.elapsedMs / 1000).toFixed(0).padStart(4);
  const pct = event.progress !== undefined ? ` ${Math.round(event.progress * 100)}%` : "";
  return `[${seconds}s] ${event.stage.padEnd(9)} ${event.status.padEnd(8)}${pct} ${event.message}`;
}

// Reads the optional per-film controls before starting production.
async function readProductionControlsFile(file: string | undefined) {
  if (!file) return undefined;
  return productionControlsSchema.parse(JSON.parse(await fs.readFile(path.resolve(ROOT, file), "utf8")));
}

export interface FilmCliOptions {
  script?: string;
  scriptFile?: string;
  title?: string;
  slug?: string;
  channel?: string;
  formats?: string;
  direction?: ProductionRequest["direction"];
  production?: string;
  cutOnBeat?: boolean;
  out?: string;
  broll?: boolean;
  brollEngine: string;
  brollClips: string;
  brollSeconds: string;
  tts?: TtsBackendName;
  voice?: string;
  language?: VcdLanguagePreference;
  speed?: string;
  music?: string;
  resume: boolean;
  force?: string;
  stopAfter?: ProductionStage;
  finalExport?: boolean;
  skipVerify?: boolean;
  bespoke?: boolean;
  design: DesignMode;
  designTimeout: string;
}

// Builds the production request from screenplay text and CLI options.
export function buildFilmProductionRequest(
  script: string,
  options: FilmCliOptions,
): ProductionRequest {
  const title =
    options.title ??
    script.match(/^#\s+(.+)$/m)?.[1]?.trim() ??
    "Untitled Aideos Film";

  return {
    script,
    title,
    slug: options.slug,
    channel: options.channel,
    formats: options.formats?.split(",").map((f) => f.trim()).filter(Boolean) as ProductionFormat[] | undefined,
    outDir: options.out,
    direction: options.direction,
    cutOnBeat: options.cutOnBeat ? "on" : undefined,
    deliver: options.finalExport,
    broll: Boolean(options.broll),
    brollEngine: options.brollEngine,
    brollMaxClips: Number(options.brollClips),
    brollSeconds: Number(options.brollSeconds),
    ttsBackend: options.tts,
    voice: options.voice,
    language: options.language,
    speed: options.speed !== undefined ? Number(options.speed) : undefined,
    music: options.music,
    resume: options.resume,
    force: options.force?.split(",").map((s) => s.trim()) as ProductionStage[] | undefined,
    stopAfter: draftStopAfter(options.stopAfter, options.finalExport),
    skipVerify: options.skipVerify,
    bespoke: options.bespoke,
    design: options.design,
    designAgentTimeoutMs: Number(options.designTimeout) * 60_000,
  };
}

// Prints the owner's receipt for a delivered master, or technical facts for an explicit render output.
function printProductionOutput(output: RenderedOutput): void {
  if (output.cinema) console.log(`  ${output.format} Cinema evidence: ${path.relative(ROOT, output.cinema.evidence)}`);
  if (output.delivery) {
    console.log(`  ${output.format}: ${JSON.stringify(output.delivery)}`);
    return;
  }
  console.log(
    `  ${output.format}: ${path.relative(ROOT, output.path)} ` +
    `(${output.width}x${output.height}, ${output.durationSec.toFixed(2)}s, ${(output.sizeBytes / 1024 / 1024).toFixed(1)} MB)`,
  );
}

program
  .command("film")
  .description(
    "One call from a script to a draft film (narration, design, GPU b-roll); --final-export also renders and verifies the mp4s",
  )
  .option("--script <text>", "narration script or Claude screenplay as a literal string")
  .option("--script-file <path>", "path to a screenplay markdown file")
  .option("--title <title>", "film title; also the source of the package slug")
  .option("--slug <slug>", "package slug under videos/ (lowercase letters, digits, dashes)")
  .option("--channel <slug>", "apply defaults from a local channel profile (~/.aideos/channels/<slug>)")
  .option("--formats <list>", "comma-separated formats (Canvas defaults to long,reel and Cinema to long)")
  .addOption(new Option("--direction <mode>", "creative direction (default canvas)").choices(["canvas", "cinema"]))
  .option("--production <path>", "per-film production controls as a JSON file")
  .option("--cut-on-beat", "move scene cuts onto the beat of the music where the voice leaves room (off by default)")
  .option("--out <dir>", "where the finished mp4s land instead of the title library (never replaces an existing file)")
  .option("--broll", "generate b-roll footage on the GPU and wire it into the film")
  .option("--broll-engine <name>", "which VideoEngine renders b-roll", "ssh-wangp")
  .option("--broll-clips <n>", "maximum number of b-roll clips", "4")
  .option("--broll-seconds <n>", "length of each b-roll clip in seconds", "8")
  .option("--tts <backend>", "pin the speech synthesizer (vcd for My voice, the voice of choice [default]; kokoro, google, say, tone only with the captain's word)")
  .option("--voice <voice>", "voice id for the chosen synthesizer")
  .option("--language <lang>", "narration language for My voice (auto, en, or hi)")
  .option("--speed <n>", "narration pace multiplier; below 1 slows delivery")
  .option("--music <src>", "background music filename inside public/")
  .option("--no-resume", "ignore cached stage results and run everything again")
  .option("--force <stages>", "comma-separated stages to re-run even when resuming")
  .option("--stop-after <stage>", "stop cleanly after this stage")
  .option("--final-export", "render and verify the final mp4s; without it the run stops after assemble (a draft)")
  .option("--skip-verify", "skip the closing frame and audio inspection pass")
  .option("--design <mode>", "look and design delivery: inline, agent, server, templates", "inline")
  .option("--no-bespoke", "alias for --design templates")
  .option("--design-timeout <minutes>", "how long to wait for the connected agent's design", "20")
  .action(
    async (options: FilmCliOptions) => {
      const script = options.scriptFile
        ? await fs.readFile(path.resolve(ROOT, options.scriptFile), "utf-8")
        : options.script;
      if (!script) throw new Error("pass either --script or --script-file");

      const { runProduction } = await import("./pipeline/run");
      const result = await runProduction(
        {
          ...buildFilmProductionRequest(script, options),
          production: await readProductionControlsFile(options.production),
        },
        (event) => console.log(formatProgress(event)),
      );

      if (result.status === "needs_cinema" || result.status === "needs_look" || result.status === "needs_design" || result.status === "needs_reel_cut") {
        console.log(`\n${result.status}: ${result.title} (${result.slug})`);
        for (const step of result.nextSteps ?? []) console.log(`  ${step}`);
        for (const warning of result.warnings) console.log(`  ${warning}`);
        process.exitCode = 3;
        return;
      }
      console.log(`\n${result.title} (${result.slug})`);
      console.log(`  ${result.shotCount} shots · ${result.durationSec.toFixed(2)}s · ${result.voiceoverPath === null ? "voice disabled" : `narrated by ${result.ttsBackend}`}`);
      console.log(`  film manifest: ${path.relative(ROOT, result.filmPath)}`);
      for (const clip of result.brollClips) {
        console.log(`  b-roll ${clip.shotId}: ${path.relative(ROOT, clip.path)} (${clip.durationSec.toFixed(2)}s)`);
      }
      for (const output of result.outputs) printProductionOutput(output);
      if (result.warnings.length > 0) {
        console.log(`\n  ${result.warnings.length} warning(s):`);
        for (const warning of result.warnings) console.log(`    - ${warning}`);
      }
      if (result.stoppedAfter && !options.stopAfter) {
        console.log(`\n  draft only: stopped after the ${result.stoppedAfter} stage; pass --final-export to render the mp4s`);
      } else if (result.stoppedAfter) {
        console.log(`\n  stopped after the ${result.stoppedAfter} stage, as requested`);
      }
    },
  );

program
  .command("end-card")
  .description("Re-stamp the legacy end-card setting. Use production controls for a per-film CTA choice.")
  .argument("<slug>", "film package slug")
  .argument("<state>", "on (off is no longer allowed)")
  .action(async (slug: string, state: string) => {
    if (state === "off") {
      throw new Error(
        "The end card is compulsory in the default production settings. " +
        "Use cta: \"off\" in the film's production controls for an explicit cardless production, or change the shared wording or length in aideos.config.json (endCard).",
      );
    }
    if (state !== "on") throw new Error('end-card state must be "on"; the end card cannot be turned off');
    const { readStoredFilm, writeFilm } = await import("./pipeline/filmStore");
    const stored = readStoredFilm(slug);
    if (!stored) throw new Error(`film "${slug}" was not found`);
    writeFilm(slug, { ...stored.film, endCard: { ...stored.film.endCard, enabled: true } }, { owner: true, baseRev: stored.rev });
    console.log(`End card on for ${slug}`);
  });

export interface DirectCliOptions {
  title?: string;
  slug?: string;
  channel?: string;
  formats?: string;
  direction?: ProductionRequest["direction"];
  production?: string;
  cutOnBeat?: boolean;
  out?: string;
  broll?: boolean;
  brollEngine: string;
  brollClips: string;
  brollSeconds: string;
  tts?: TtsBackendName;
  voice?: string;
  language?: VcdLanguagePreference;
  speed?: string;
  music?: string;
  maxAttempts: string;
  resume: boolean;
  force?: string;
  stopAfter?: ProductionStage;
  finalExport?: boolean;
  skipVerify?: boolean;
  bespoke?: boolean;
  design: DesignMode;
  designTimeout: string;
}

// Builds the director request from creative prompt and CLI options.
export function buildDirectorRequest(
  prompt: string,
  options: DirectCliOptions,
): DirectorRequest {
  return {
    prompt,
    title: options.title,
    slug: options.slug,
    channel: options.channel,
    formats: options.formats?.split(",").map((f) => f.trim()).filter(Boolean) as ProductionFormat[] | undefined,
    outDir: options.out,
    direction: options.direction,
    cutOnBeat: options.cutOnBeat ? "on" : undefined,
    deliver: options.finalExport,
    broll: Boolean(options.broll),
    brollEngine: options.brollEngine,
    brollMaxClips: Number(options.brollClips),
    brollSeconds: Number(options.brollSeconds),
    ttsBackend: options.tts,
    voice: options.voice,
    language: options.language,
    speed: options.speed !== undefined ? Number(options.speed) : undefined,
    music: options.music,
    maxAttempts: Number(options.maxAttempts),
    resume: options.resume,
    force: options.force?.split(",").map((s) => s.trim()) as ProductionStage[] | undefined,
    stopAfter: draftStopAfter(options.stopAfter, options.finalExport),
    skipVerify: options.skipVerify,
    bespoke: options.bespoke,
    design: options.design,
    designAgentTimeoutMs: Number(options.designTimeout) * 60_000,
  };
}

program
  .command("direct")
  .description(
    "Auto-prompt: an LLM director drafts a screenplay from your prompt, then produces a draft film; --final-export also renders the mp4s",
  )
  .argument("<prompt>", "what the film should explain, as plain language")
  .option("--title <title>", "film title; overrides the one the director drafts for itself")
  .option("--slug <slug>", "package slug under videos/ (lowercase letters, digits, dashes)")
  .option("--channel <slug>", "apply defaults from a local channel profile (~/.aideos/channels/<slug>)")
  .option("--formats <list>", "comma-separated formats (Canvas defaults to long,reel and Cinema to long)")
  .addOption(new Option("--direction <mode>", "creative direction (default canvas)").choices(["canvas", "cinema"]))
  .option("--production <path>", "per-film production controls as a JSON file")
  .option("--cut-on-beat", "move scene cuts onto the beat of the music where the voice leaves room (off by default)")
  .option("--out <dir>", "where the finished mp4s land instead of the title library (never replaces an existing file)")
  .option("--broll", "generate b-roll footage on the GPU and wire it into the film")
  .option("--broll-engine <name>", "which VideoEngine renders b-roll", "ssh-wangp")
  .option("--broll-clips <n>", "maximum number of b-roll clips", "4")
  .option("--broll-seconds <n>", "length of each b-roll clip in seconds", "8")
  .option("--tts <backend>", "pin the speech synthesizer (vcd for My voice, the voice of choice [default]; kokoro, google, say, tone only with the captain's word)")
  .option("--voice <voice>", "voice id for the chosen synthesizer")
  .option("--language <lang>", "narration language for My voice (auto, en, or hi)")
  .option("--speed <n>", "narration pace multiplier; below 1 slows delivery")
  .option("--music <src>", "background music filename inside public/")
  .option("--max-attempts <n>", "how many screenplay drafts the director may attempt", "3")
  .option("--no-resume", "ignore cached stage results and run everything again")
  .option("--force <stages>", "comma-separated stages to re-run even when resuming")
  .option("--stop-after <stage>", "stop cleanly after this stage")
  .option("--final-export", "render and verify the final mp4s; without it the run stops after assemble (a draft)")
  .option("--skip-verify", "skip the closing frame and audio inspection pass")
  .option("--design <mode>", "look and design delivery: inline, agent, server, templates", "inline")
  .option("--no-bespoke", "alias for --design templates")
  .option("--design-timeout <minutes>", "how long to wait for the connected agent's design", "20")
  .action(
    async (
      prompt: string,
      options: DirectCliOptions,
    ) => {
      const { runDirector } = await import("./pipeline/director");
      const result = await runDirector(
        { ...buildDirectorRequest(prompt, options), production: await readProductionControlsFile(options.production) },
        (event) => console.log(formatProgress(event)),
      );

      if (result.status === "needs_cinema" || result.status === "needs_look" || result.status === "needs_design" || result.status === "needs_reel_cut") {
        console.log(`\n${result.status}: ${result.title} (${result.slug})`);
        for (const step of result.nextSteps ?? []) console.log(`  ${step}`);
        for (const warning of result.warnings) console.log(`  ${warning}`);
        process.exitCode = 3;
        return;
      }
      console.log(`\n${result.title} (${result.slug})`);
      console.log(
        `  drafted in ${result.draftAttempts} attempt(s) · ${result.shotCount} shots · ` +
          `${result.durationSec.toFixed(2)}s · narrated by ${result.ttsBackend}`,
      );
      console.log(`  screenplay: ${path.relative(ROOT, result.scriptPath)}`);
      console.log(`  film manifest: ${path.relative(ROOT, result.filmPath)}`);
      for (const clip of result.brollClips) {
        console.log(`  b-roll ${clip.shotId}: ${path.relative(ROOT, clip.path)} (${clip.durationSec.toFixed(2)}s)`);
      }
      for (const output of result.outputs) printProductionOutput(output);
      if (result.warnings.length > 0) {
        console.log(`\n  ${result.warnings.length} warning(s):`);
        for (const warning of result.warnings) console.log(`    - ${warning}`);
      }
      if (result.stoppedAfter && !options.stopAfter) {
        console.log(`\n  draft only: stopped after the ${result.stoppedAfter} stage; pass --final-export to render the mp4s`);
      } else if (result.stoppedAfter) {
        console.log(`\n  stopped after the ${result.stoppedAfter} stage, as requested`);
      }
    },
  );

program
  .command("mcp")
  .description("Serve the production pipeline as an MCP server over stdio")
  .action(async () => {
    const { startMcpServer } = await import("./mcp/server");
    await startMcpServer();
  });

program
  .command("engine-test")
  .description("Render one clip through a VideoEngine (smoke test for the GPU render loop)")
  .argument("<prompt>", "Text-to-video prompt for the clip")
  .option("--engine <name>", "which engine to drive", "null")
  .option("--seconds <seconds>", "clip duration in seconds", "5")
  .option("--seed <seed>", "optional integer seed")
  .option("--out <dir>", "where to write the fetched clip", "out/gpu-test")
  .action(
    async (prompt: string, options: { engine: string; seconds: string; seed?: string; out: string }) => {
      const { createEngine } = await import("./engine");
      const engine = createEngine(options.engine);
      const spec = {
        prompt,
        seconds: Number(options.seconds),
        width: 832,
        height: 480,
        fps: 16,
        ...(options.seed !== undefined ? { seed: Number(options.seed) } : {}),
        modelProfile: "small" as const,
      };
      console.log(`[${engine.name}] submitting job: "${prompt}"`);
      const handle = await engine.submit(spec);
      console.log(`[${engine.name}] job ${handle.jobId} submitted; polling status...`);
      // Poll until terminal state. Renders run under tmux remotely, so a dropped
      // local process never kills the GPU work; re-running resumes at poll stage.
      for (;;) {
        await new Promise((r) => setTimeout(r, 15000));
        const st = await engine.status(handle.jobId);
        const pct = st.progress !== undefined ? ` (${Math.round(st.progress * 100)}%)` : "";
        console.log(`[${engine.name}] ${st.state}${pct}`);
        if (st.state === "failed") throw new Error(st.error || "job failed");
        if (st.state === "done") break;
      }
      const dest = path.join(ROOT, options.out, `${handle.jobId}.mp4`);
      await engine.fetchOutput(handle.jobId, dest);
      console.log(`[${engine.name}] clip saved to ${dest}`);
    },
  );

program
  .command("look-brief")
  .description("Write videos/<film>/design/LOOK_BRIEF.md: everything a designer needs to plan the film look")
  .argument("<film>", "film id under videos/")
  .action(async (film: string) => {
    const { writeLookBrief } = await import("./lookPlan/brief");
    console.log(writeLookBrief(film));
  });

program
  .command("look-check")
  .description("Check videos/<film>/design/look.json against the look plan schema and semantic rules")
  .argument("<film>", "film id under videos/")
  .option("--json", "print the report as JSON for an agent to consume")
  .action(async (film: string, options: { json?: boolean }) => {
    const { checkLookPlanById, formatLookReport } = await import("./lookPlan/check");
    const { writeLookMd } = await import("./lookPlan/render");
    const report = checkLookPlanById(film);
    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatLookReport(report));
    }
    if (report.ok) {
      try {
        const mdPath = writeLookMd(film);
        if (!options.json) {
          console.log(`[look-check] generated ${mdPath}`);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[look-check] warning: failed to write LOOK.md: ${msg}`);
      }
    } else {
      process.exitCode = 1;
    }
  });

program
  .command("design-brief")
  .description("Write videos/<film>/design/BRIEF.md: everything a designer needs to design the film")
  .argument("<film>", "film id under videos/")
  .action(async (film: string) => {
    const { writeDesignBrief } = await import("./designSpec/brief");
    console.log(writeDesignBrief(film));
  });

program
  .command("design-build")
  .description("Compile videos/<film>/design/design.json into the film; writes it only when the design check passes, then completes the compulsory music and sound effects with the default soundtrack")
  .argument("<film>", "film id under videos/")
  .option("--source <who>", "who made the design: agent, server-model or hand-built", "hand-built")
  .option("--request <id>", "open design or motion request answered by this build")
  .action(async (film: string, options: { source: string; request?: string }) => {
    const { buildDesign, formatBuildStatus } = await import("./designSpec/build");
    const source = options.source as "agent" | "server-model" | "hand-built";
    if (!["agent", "server-model", "hand-built"].includes(source)) throw new Error(`unknown --source "${options.source}"`);
    const status = buildDesign(film, source, options.request ? { requestId: options.request } : {});
    if (status.state === "passed") {
      const { prepareDefaultSoundtrack } = await import("./defaultSoundtrack");
      const { changeFilm, readFilm } = await import("./pipeline/filmStore");
      if (readFilm(film)) {
        const scored = await changeFilm(film, (current) => prepareDefaultSoundtrack(current, "long"), { owner: false });
        // Say now, not at render time, what delivery would refuse the film for.
        const { undeliverable } = await import("./deliveryGround");
        const gaps = (scored.production?.formats ?? (["long", "reel"] as const)).flatMap((format) => undeliverable(scored, format));
        if (gaps.length > 0) {
          console.error(`Warning: the film was written but is not deliverable yet, and delivery will refuse it:\n${gaps.map((gap) => `  - ${gap.message}`).join("\n")}`);
        }
      }
    }
    console.log(formatBuildStatus(film, status));
    if (status.state !== "passed") process.exitCode = 1;
  });

program
  .command("design-check")
  .description("Check films against the design standard layer (schema, scene, art, palette, continuity, audio lock, honest data)")
  .argument("[films...]", "film ids under videos/; omit with --all to check every film")
  .option("--all", "check every film under videos/")
  .option("--stills", "also render review stills of each passing film into .frames/<id>/")
  .option("--json", "print the reports as JSON for an agent to consume")
  .action(async (films: string[], options: { all?: boolean; stills?: boolean; json?: boolean }) => {
    const { checkFilmDesignById, formatDesignReport } = await import("./designCheck/designCheck");
    const { readdirSync, existsSync } = await import("node:fs");
    const { getVideosDir } = await import("./videoPackageLoader");
    const videosDir = getVideosDir();
    const ids = options.all ? readdirSync(videosDir).filter((d) => existsSync(path.join(videosDir, d, "film.json"))) : films;
    if (ids.length === 0) throw new Error("name at least one film id, or pass --all");
    const reports = ids.map((id) => checkFilmDesignById(id));
    if (options.json) console.log(JSON.stringify(reports, null, 2));
    else for (const r of reports) console.log(formatDesignReport(r));
    if (options.stills) {
      const { renderFilmReviewStills } = await import("./designCheck/stills");
      for (const r of reports.filter((rep) => rep.ok)) {
        console.log(`[design-check] review stills for ${r.filmId}: ${await renderFilmReviewStills(r.filmId)}`);
      }
    }
    if (reports.some((r) => !r.ok)) process.exitCode = 1;
  });

program
  .command("review")
  .description("Review a rendered video against the good-video rubric: measurable checks on the mp4 (and film data), evidence frames, exit 1 when a gate fails")
  .argument("<target>", "a film slug under videos/ or the path of an mp4")
  .option("--format <format>", "review long or reel; default reviews every rendered format")
  .option("--film <film.json>", "film data to read the camera, persistence and geometry from (a slug review finds it itself)")
  .option("--words <file>", "word timings (voiceover_words.json) or narration text, for audio sync, caption matching and grounding")
  .option("--evidence <file>", "path to a SHA-256-verified cinema-evidence.json sidecar with declared edits and caption rectangles")
  .option("--direction <direction>", "creative direction mode for review: canvas (default) or cinema")
  .option("--channel <slug>", "apply silence tolerance and rubric defaults from a local channel profile (~/.aideos/channels/<slug>)")
  .option("--out <dir>", "where review.json and the review/ evidence frames are written")
  .option("--no-ocr", "skip the OCR pass (no caption, readability, overlap or grounding checks)")
  .option("--pacing-profile <profile>", "opt-in narration pace window for reel reviews: reel-fast allows up to 240 words per minute (default: 145 to 215)")
  .option("--json", "print the report as JSON on stdout (progress goes to stderr)")
  .action(async (target: string, options: { format?: string; film?: string; words?: string; evidence?: string; direction?: string; channel?: string; out?: string; ocr: boolean; pacingProfile?: string; json?: boolean }) => {
    const { reviewFormats, formatReview } = await import("./review/review");
    try {
      if (options.format !== undefined && options.format !== "long" && options.format !== "reel") throw new Error("--format must be long or reel");
      if (options.direction !== undefined && options.direction !== "canvas" && options.direction !== "cinema") throw new Error("--direction must be canvas or cinema");
      if (options.pacingProfile !== undefined && options.pacingProfile !== "default" && options.pacingProfile !== "reel-fast") throw new Error("--pacing-profile must be default or reel-fast");
      const reports = await reviewFormats({
        target, format: options.format,
        film: options.film,
        words: options.words,
        evidence: options.evidence,
        direction: options.direction as "canvas" | "cinema" | undefined,
        channel: options.channel,
        outDir: options.out,
        skipOcr: !options.ocr,
        pacingProfile: options.pacingProfile as "default" | "reel-fast" | undefined,
        onProgress: (m) => console.error(`[review] ${m}`),
      });
      console.log(options.json ? JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2) : reports.map(formatReview).join("\n\n"));
      if (reports.some((report) => !report.passed)) process.exitCode = 1;
    } catch (err) {
      // A tool error is not a gate failure: exit 2 so callers can tell "could not review" from "reviewed and failed".
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 2;
    }
  });

program
  .command("gemini-review")
  .description("Review a rendered mp4 video or run pairwise comparison using Gemini 3.8 Flash against the 12-criterion quality rubric")
  .argument("<video>", "Path to rendered mp4 video file")
  .option("--pairwise <other>", "Optional second mp4 video to run cross-review pairwise comparison against")
  .option("--film <path>", "Optional path to film.json for camera track and boundary facts")
  .option("--no-facts", "Skip deterministic facts extraction (OCR, audio loudness, ffprobe)")
  .option("--json", "Print output report as raw JSON")
  .action(async (video: string, options: { pairwise?: string; film?: string; facts: boolean; json?: boolean }) => {
    const { reviewVideo, reviewPairwise, formatReviewSummary } = await import("./geminiReview");

    if (options.pairwise) {
      const logMsg = `Starting pairwise review: Video A (${video}) vs Video B (${options.pairwise})...`;
      if (options.json) console.error(logMsg);
      else console.log(logMsg);
      const report = await reviewPairwise(video, options.pairwise, {
        onProgress: (msg) => options.json ? console.error(`  ${msg}`) : console.log(`  ${msg}`),
      });

      if (options.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        const formatScore = (n: number) => typeof n === "number" ? n.toFixed(1) : String(n ?? "N/A");
        console.log("");
        console.log("=== PAIRWISE CROSS-REVIEW RESULTS ===");
        console.log(`Video A: ${report.videoA.path}`);
        console.log(`  Rating by its watcher: ${formatScore(report.videoA.ratingByWatcher)}`);
        console.log(`  Rating by other agent: ${formatScore(report.videoA.ratingByOther)}`);
        console.log(`  FINAL SCORE: ${formatScore(report.videoA.finalRating)}`);
        console.log("");
        console.log(`Video B: ${report.videoB.path}`);
        console.log(`  Rating by its watcher: ${formatScore(report.videoB.ratingByWatcher)}`);
        console.log(`  Rating by other agent: ${formatScore(report.videoB.ratingByOther)}`);
        console.log(`  FINAL SCORE: ${formatScore(report.videoB.finalRating)}`);
        console.log("");
        console.log(`WINNER: ${report.winner}`);
      }
      return;
    }

    const logMsg = `Reviewing video with Gemini 3.8 Flash: ${video}...`;
    if (options.json) console.error(logMsg);
    else console.log(logMsg);
    const report = await reviewVideo(video, {
      filmPath: options.film,
      skipFacts: !options.facts,
      onProgress: (msg) => options.json ? console.error(`  ${msg}`) : console.log(`  ${msg}`),
    });

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log("\n" + formatReviewSummary(report));
    }

    if (report.verdict !== "ACCEPT") {
      process.exitCode = 1;
    }
  });

registerAllCheckCommands(program);
registerCharacterCommands(program);
registerAudioCommands(program);
registerBeatCommand(program);
registerVoicePolish(program);
registerStudyCommands(program);
registerCompareCommands(program);
registerVerdictCommands(program);
registerCinemaCommands(program);
registerGateCommand(program);
registerChannelCommands(program);
registerYoutubeCommands(program);
registerFilmApprovalCommands(program);
registerToolboxCommand(program);
registerVisionCommand(program);

export { program };

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename)
) {
  // parseAsync, so a rejected action surfaces as a one-line CLI error rather than
  // an unhandled rejection with a raw stack trace, and exits non-zero.
  program.parseAsync(rewriteAllCheckArgv(process.argv)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
