/**
 * File Description: The auto-prompt entry point. Turns a raw user prompt into a finished, produced
 * film with no screenplay in hand to start from. An LLM plays creative director: it drafts a Claude
 * screenplay (backend/filmGuide.ts and the screenplay brief below are its instructions) from the prompt, the draft is validated against
 * the same screenplay grammar backend/scriptIntake.ts already parses, and a rejected draft is retried
 * with the specific reason fed back to the model. Once a screenplay passes, it is handed to
 * runProduction (./run.ts) unchanged, so a prompted film goes through the identical audio-first,
 * design-compiled, invariant-checked pipeline a hand-written screenplay does. The plan is always
 * model-driven: nothing here falls back to a canned or templated screenplay. The owner's approval of the film's
 * channel, approach and music is checked before the first draft, so no model call is spent on a film that
 * cannot be authored yet.
 * Inputs and outputs: creative prompt -> drafted, validated screenplay and produced film.
 * Used by: backend/cli.ts, backend/pipeline/director.test.ts.
 */

import fs from "fs";
import path from "path";
import { screenplayCaller } from "../aideosConfig";
import { savedProductionControls } from "./runState";
import { existingCinemaManifestFps, settleFilm, settlingAnswers } from "../filmSettings";
import type { ProductionControls } from "../../src/dl/productionControls";
import { parseClaudeScript } from "../scriptIntake";
import { stripCodeFence } from "../modelReply";
import { packageDir, slugify } from "./filmStore";
import { filmGuide } from "../filmGuide";
import { GATE_RULES } from "../exportGate/rules";
import { HOUSE_PACE } from "../../src/dl/pacingProfile";
import { runProduction, type ProgressHandler } from "./run";
import type { DesignLlmCaller } from "./deliveryTypes";
import type { ProductionRequest, ProductionResult } from "./types";
import { buildChannelDirectorNote, resolveChannelDefaults } from "../channels/store";
import { requireFilmApproval } from "../filmApproval/record";
import { filmContextText } from "../filmContext";
import { requireVision } from "../vision/store";

/** Drafts (or redrafts, given the reason the prior attempt was rejected) a screenplay for a prompt. */
export type GenerateScreenplayFn = (prompt: string, rejectionReason?: string) => Promise<string>;

// Says how many words a second a film's narration speaks, to turn a wished length into words.
function wordsPerSec(narrationRate: number = HOUSE_PACE.narrationRate): number {
  const atHousePace = (HOUSE_PACE.wpmTarget[0] + HOUSE_PACE.wpmTarget[1]) / 2 / 60;
  return Number((atHousePace * narrationRate / HOUSE_PACE.narrationRate).toFixed(1));
}

/** What the screenplay parser and the export gate need, so a draft never fails after its narration is recorded. */
function screenplayBrief({ cta, tempo, narrationRate }: ProductionControls): string {
  const { opening, pace } = GATE_RULES;
  const refusals = [
    ...(tempo === "free" ? [] : [
      `- ${opening.minEvents} visible changes and one strong sound in the first ${opening.windowSec} seconds.`,
      `- a visible change at least every ${pace.maxGapSec.reel} seconds in a tall film, or every ${pace.maxGapSec.long} seconds in a wide one. A slow drift does not count.`,
    ]),
    ...(cta === "off" ? [] : [`- a last spoken sentence that asks the viewer to do something and names this film's subject. It starts with the request itself, such as "Try", "Send" or "Tell me".`]),
  ];
  return `
## This screenplay

Write to the length the owner asks for. The narrator speaks about ${wordsPerSec(narrationRate)} words a second.

Write only the screenplay, in Markdown, with no code fence around it:
- "# <title>", once.
- "## <chapter>" for each turn of the story.
- Under it beats, each a tag and its text on one line:
  - [VISUAL] what we see happen, what it is made of, and the spoken word it lands on. Write important sounds here too.
  - [NARRATION] the words spoken. Every chapter has at least one.
  - [ON SCREEN] words we read, only where reading adds something. Optional.

Leave out times, camera data and JSON. They come later, from the recorded voice.
${refusals.length ? `
The export check refuses a film without:
${refusals.join("\n")}
` : ""}`;
}

/** Assembles the system instruction the screenplay-drafting model is given: the guide plus the output grammar it must produce. */
export function buildDirectorSystemInstruction(controls: ProductionControls = {}, shotCount?: number): string {
  if (shotCount === undefined) return `${filmGuide()}\n${screenplayBrief(controls)}`;
  return `${filmGuide()}\n\nWrite a Markdown title and exactly ${shotCount} sections with headers "## SHOT <number> - <title>". Each section uses [VISUAL] to describe what we see happen and may use [ON SCREEN] for its visible words. Voice is disabled. Use no [NARRATION] beats. The shot lengths are supplied externally. Return only the screenplay.`;
}

/** The real screenplay generator: asks the writer to write the film from the prompt. */
async function defaultGenerateScreenplay(
  write: DesignLlmCaller,
  prompt: string,
  rejectionReason?: string,
  shotCount?: number,
  cinema = false,
  ownerNote?: string,
  controls: ProductionControls = {},
): Promise<string> {
  const userPrompt = rejectionReason
    ? `${prompt}\n\nYour previous draft was rejected: ${rejectionReason}\nWrite a corrected screenplay from scratch, not a patch.`
    : prompt;
  const systemInstruction = buildDirectorSystemInstruction(controls, shotCount);
  const direction = cinema ? "\nThis film is cut from shots. A visible change here is a cut, a physical contact or a camera move." : "";
  const ownerBrief = ownerNote ? `\n\n${ownerNote}` : "";
  return write(userPrompt, systemInstruction + direction + ownerBrief);
}

/** Names why a drafted screenplay is unusable, or null when it is fine to produce. */
function screenplayIssue(text: string, shotCount?: number): string | null {
  if (!text.trim()) return "the draft was empty";
  const sections = parseClaudeScript(text);
  if (sections.length === 0) return "no screenplay sections (## headers with beats) were found";
  if (shotCount !== undefined) {
    if (sections.length !== shotCount) return `the shot timing expects ${shotCount} sections, and the draft has ${sections.length}`;
    if (sections.some((s) => s.beats.some((b) => b.type === "narration"))) return "voice is disabled for these shots";
    return null;
  }
  if (!sections.some((s) => s.beats.some((b) => b.type === "narration"))) {
    return "no section carries a [NARRATION] beat, so there is nothing for the narrator to speak";
  }
  return null;
}

/** Pulls the film's title off the screenplay's "# Title" line, falling back to the prompt itself. */
function titleFromScreenplay(screenplay: string, prompt: string): string {
  return screenplay.match(/^#\s+(.+)$/m)?.[1]?.trim() || prompt.slice(0, 60).trim();
}

export interface DraftScreenplayOptions {
  cinema?: boolean;
  shotCount?: number;
  /** What the owner wants from this film and its channel, appended to the LLM system instruction. */
  ownerNote?: string;
  /** The film's settings: the closing request, the pace and the speed the draft is written for. */
  controls?: ProductionControls;
  /** The text model that writes the drafts. Defaults to Claude Code (screenplayCaller). */
  writer?: DesignLlmCaller;
  /** Overrides the real LLM call; tests inject a fake here instead of reaching the network. */
  generateScreenplay?: GenerateScreenplayFn;
  /** How many drafts to attempt before giving up. Defaults to 3. */
  maxAttempts?: number;
}

export interface DraftedScreenplay {
  screenplay: string;
  title: string;
  /** How many drafts it took to produce a usable screenplay. */
  attempts: number;
}

// Finds the writer once, so a missing one stops the run before the first draft.
function defaultGenerator(options: DraftScreenplayOptions = {}): GenerateScreenplayFn {
  const write = options.writer ?? screenplayCaller();
  return (text, reason) => defaultGenerateScreenplay(write, text, reason, options.shotCount, options.cinema, options.ownerNote, options.controls);
}

/**
 * Drafts a screenplay from a raw prompt, retrying with the specific rejection reason fed back to
 * the model until a usable draft appears or maxAttempts is exhausted.
 */
export async function draftScreenplay(
  prompt: string,
  options?: DraftScreenplayOptions,
): Promise<DraftedScreenplay> {
  if (!prompt.trim()) throw new Error("a director prompt cannot be empty");

  const generate = options?.generateScreenplay ?? defaultGenerator(options);
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);

  let rejectionReason: string | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const rawOutput = await generate(prompt, rejectionReason);
    const screenplay = stripCodeFence(rawOutput);
    const issue = screenplayIssue(screenplay, options?.shotCount);
    if (!issue) return { screenplay, title: titleFromScreenplay(screenplay, prompt), attempts: attempt };
    rejectionReason = issue;
  }

  throw new Error(
    `the director could not produce a usable screenplay for "${prompt}" after ${maxAttempts} attempt(s): ${rejectionReason}`,
  );
}

export interface DirectorRequest extends Omit<ProductionRequest, "script" | "title"> {
  /** The user's raw idea; the only input the director strictly needs. */
  prompt: string;
  /** Overrides the title the screenplay drafts for itself. */
  title?: string;
  generateScreenplay?: GenerateScreenplayFn;
  /** The text model that writes the drafts. Defaults to Claude Code (screenplayCaller). */
  writer?: DesignLlmCaller;
  maxAttempts?: number;
}

export interface DirectorResult extends ProductionResult {
  prompt: string;
  screenplay: string;
  draftAttempts: number;
}

/**
 * The auto-prompt path end to end: drafts a screenplay from the prompt, then produces it through
 * the real pipeline. Returns only once runProduction does, so a caller holding a DirectorResult
 * holds the same guarantees a hand-written screenplay's ProductionResult carries.
 */
export async function runDirector(
  request: DirectorRequest,
  onProgress?: ProgressHandler,
): Promise<DirectorResult> {
  const { prompt, generateScreenplay, writer, maxAttempts, title: titleOverride, ...productionOptions } = request;

  // The approval names the film, so a gated run fixes its slug before drafting: the prompt cannot rename it later.
  const knownSlug = request.slug?.trim() || slugify(titleOverride || prompt);
  const gatedSlug = request.exemptFromOwnerApproval === true ? undefined : knownSlug;
  const vision = gatedSlug ? requireVision(gatedSlug) : undefined;
  const approved = gatedSlug ? requireFilmApproval(gatedSlug, request) : undefined;
  const channelDefaults = approved?.channelDefaults ?? (request.channel ? resolveChannelDefaults(request.channel) : undefined);
  const ownerNote = [gatedSlug && filmContextText(gatedSlug), channelDefaults && buildChannelDirectorNote(channelDefaults.profile)].filter(Boolean).join("\n\n");
  // A resumed run goes on with the controls it was saved with, so the draft must follow them too.
  const startOver = request.resume === false;
  const { controls: production } = settleFilm(
    settlingAnswers(knownSlug, vision, startOver),
    request.production ?? (startOver ? undefined : savedProductionControls(knownSlug)),
    { resumeSlug: startOver ? undefined : knownSlug, manifestFps: existingCinemaManifestFps(knownSlug) },
  );
  const timing = production?.timeSource;
  const cinema = approved ? approved.direction === "cinema" :
    (request.direction ?? production?.direction ?? channelDefaults?.direction) === "cinema";
  const slug = gatedSlug ?? (cinema ? knownSlug : request.slug);
  const pkg = slug ? packageDir(slug) : undefined;
  const promptPath = pkg && path.join(pkg, cinema ? "cinema/director-prompt.txt" : "director-prompt.txt");
  const screenplayPath = pkg && path.join(pkg, "script.md");
  const existingScript = screenplayPath && fs.existsSync(screenplayPath) ? fs.readFileSync(screenplayPath, "utf8") : undefined;
  const samePrompt = Boolean(promptPath && fs.existsSync(promptPath) && fs.readFileSync(promptPath, "utf8") === prompt);
  // Never overwrite the owner's own saved script.md from a director prompt.
  if (existingScript && !screenplayIssue(existingScript) && !samePrompt) {
    throw new Error(`videos/${slug}/script.md already holds a saved script; the director will not overwrite the owner's words. Use aideos film --script-file or choose a new slug.`);
  }
  // Reuse the approved narration while the director authors the missing program.
  const saved = request.resume !== false && !request.force?.includes("intake") && samePrompt ? existingScript : undefined;
  const drafted = saved && !screenplayIssue(saved) ?
    { screenplay: saved, title: titleFromScreenplay(saved, prompt), attempts: 0 } :
    await draftScreenplay(prompt, { generateScreenplay, writer, maxAttempts, cinema, ownerNote, controls: production,
    shotCount: timing?.kind === "shots" ? timing.seconds.length : undefined });
  const title = titleOverride?.trim() || drafted.title;

  const result = await runProduction({ ...productionOptions, slug, script: drafted.screenplay, title }, onProgress);
  const writePromptPath = path.join(packageDir(result.slug), cinema ? "cinema/director-prompt.txt" : "director-prompt.txt");
  if (!saved) {
    fs.mkdirSync(path.dirname(writePromptPath), { recursive: true });
    fs.writeFileSync(writePromptPath, prompt);
  }

  return { ...result, prompt, screenplay: drafted.screenplay, draftAttempts: drafted.attempts };
}
