/**
 * File Description: The auto-prompt entry point. Turns a raw user prompt into a finished, produced
 * film with no screenplay in hand to start from. An LLM plays creative director: it drafts a Claude
 * screenplay (docs/DIRECTOR_GUIDE.md is its brief) from the prompt, the draft is validated against
 * the same screenplay grammar backend/scriptIntake.ts already parses, and a rejected draft is retried
 * with the specific reason fed back to the model. Once a screenplay passes, it is handed to
 * runProduction (./run.ts) unchanged, so a prompted film goes through the identical audio-first,
 * design-compiled, invariant-checked pipeline a hand-written screenplay does. The plan is always
 * model-driven: nothing here falls back to a canned or templated screenplay. The owner's approval of the film's
 * channel, style recipe and music is checked before the first draft, so no model call is spent on a film that
 * cannot be authored yet.
 * Inputs and outputs: creative prompt -> drafted, validated screenplay and produced film.
 * Used by: backend/cli.ts, backend/pipeline/director.test.ts.
 */

import fs from "fs";
import path from "path";
import { generateText } from "../modelClient";
import { parseClaudeScript } from "../scriptIntake";
import { stripCodeFence } from "../modelReply";
import { ROOT, packageDir, slugify } from "./filmStore";
import { runProduction, type ProgressHandler } from "./run";
import type { ProductionRequest, ProductionResult } from "./types";
import { buildChannelDirectorNote, resolveChannelDefaults } from "../channels/store";
import { requireFilmApproval } from "../filmApproval/record";
import { filmContextText } from "../filmContext";
import { requireVision } from "../vision/store";

/** Drafts (or redrafts, given the reason the prior attempt was rejected) a screenplay for a prompt. */
export type GenerateScreenplayFn = (prompt: string, rejectionReason?: string) => Promise<string>;

/** Format instructions appended to the director's guide so the model's output parses cleanly. */
const SCREENPLAY_FORMAT_SPEC = `
Write the screenplay as a Claude-style screenplay in markdown:
- Start with a single "# <Film Title>" line naming the film.
- Follow it with several "## <Section Title>" headers, each opening one chapter of the argument.
- Under each section, write one or more beats as bracket tags, each on its own line followed by its
  text: [VISUAL] a one-line direction for what changes on the one persistent scene stage, including
  an inset or SVG parts when a device is needed; [ON SCREEN] a short on-screen phrase (optional);
  [NARRATION] the sentence(s) the narrator speaks for the beat.
- Every section must carry at least one [NARRATION] beat: that is the only text a viewer ever hears.
- The last [NARRATION] sentence of the film asks the viewer to act on this video: begin it with the action
  ("Try", "Send", "Tell me", "Follow for") and name the subject in the same sentence. It is spoken, so an
  [ON SCREEN] line or the end card does not replace it, and a line that would fit any video ("like and
  subscribe") is refused. The export gate checks this in the recorded audio.
- Open fast: the first 3 seconds need two visible changes and one hit, so give the first section two or
  more short beats and make the first [VISUAL] an action that lands with a sound.
- Never let the picture rest: something clearly changes at least every 3 seconds in a short and every 5
  seconds in a long film, so write a [VISUAL] for each change and split a beat that holds longer.
- Do not include timestamps, camera moves, shot durations, or JSON. The production pipeline measures
  the narration audio and derives all of that automatically; the screenplay only supplies the story.
- Output ONLY the screenplay markdown. No preamble, no commentary, no surrounding code fence.
`;

/** Reads docs/DIRECTOR_GUIDE.md so the director's creative brief has exactly one source of truth. */
function readDirectorGuide(): string {
  return fs.readFileSync(path.join(ROOT, "docs", "DIRECTOR_GUIDE.md"), "utf8");
}

/** Assembles the system instruction the screenplay-drafting model is given: the director's guide plus the output grammar it must produce. */
export function buildDirectorSystemInstruction(): string {
  return `${readDirectorGuide()}\n\n${SCREENPLAY_FORMAT_SPEC}`;
}

/** The real screenplay generator: asks the configured LLM to write the film from the prompt. */
async function defaultGenerateScreenplay(
  prompt: string,
  rejectionReason?: string,
  shotCount?: number,
  cinema = false,
  ownerNote?: string,
): Promise<string> {
  const userPrompt = rejectionReason
    ? `${prompt}\n\nYour previous draft was rejected: ${rejectionReason}\nWrite a corrected screenplay from scratch, not a patch.`
    : prompt;
  const systemInstruction = shotCount === undefined ? buildDirectorSystemInstruction() :
    `${readDirectorGuide()}\n\nWrite a Markdown title and exactly ${shotCount} sections with headers "## SHOT <number> - <title>". Each section uses [VISUAL] to describe a change on the same stage and may use [ON SCREEN] for its visible words. Voice is disabled. Use no [NARRATION] beats. The shot lengths are supplied externally. Return only the screenplay.`;
  const direction = cinema ? "\nFor Cinema, use shot-specific grounds and concrete visual metaphors linked by editorial bridges. Open with a 10 to 16 word factual hook. Put a cut or a physical contact, each with its own sound, at least every 3 seconds in a reel and every 5 seconds in a long film." : "";
  const ownerBrief = ownerNote ? `\n\n${ownerNote}` : "";
  return generateText(userPrompt, { systemInstruction: systemInstruction + direction + ownerBrief, temperature: 0.6 });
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

/**
 * Drafts a screenplay from a raw prompt, retrying with the specific rejection reason fed back to
 * the model until a usable draft appears or maxAttempts is exhausted.
 */
export async function draftScreenplay(
  prompt: string,
  options?: DraftScreenplayOptions,
): Promise<DraftedScreenplay> {
  if (!prompt.trim()) throw new Error("a director prompt cannot be empty");

  const generate = options?.generateScreenplay ??
    ((text: string, reason?: string) => defaultGenerateScreenplay(text, reason, options?.shotCount, options?.cinema, options?.ownerNote));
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
  const { prompt, generateScreenplay, maxAttempts, title: titleOverride, ...productionOptions } = request;

  // The approval names the film, so a gated run fixes its slug before drafting: the prompt cannot rename it later.
  const gatedSlug = request.exemptFromOwnerApproval === true ? undefined : request.slug?.trim() || slugify(titleOverride || prompt);
  if (gatedSlug) requireVision(gatedSlug);
  const approved = gatedSlug ? requireFilmApproval(gatedSlug, request) : undefined;
  const channelDefaults = approved?.channelDefaults ?? (request.channel ? resolveChannelDefaults(request.channel) : undefined);
  const ownerNote = [gatedSlug && filmContextText(gatedSlug), channelDefaults && buildChannelDirectorNote(channelDefaults.profile)].filter(Boolean).join("\n\n");
  const timing = request.production?.timeSource;
  const cinema = approved ? approved.direction === "cinema" :
    (request.direction ?? request.production?.direction ?? channelDefaults?.direction) === "cinema";
  const slug = gatedSlug ?? (cinema ? request.slug?.trim() || slugify(titleOverride || prompt) : request.slug);
  const dir = cinema && slug ? packageDir(slug) : undefined;
  const promptPath = dir && path.join(dir, "cinema/director-prompt.txt");
  const screenplayPath = dir && path.join(dir, "script.md");
  // Reuse the approved narration while the director authors the missing program.
  const saved = request.resume !== false && !request.force?.includes("intake") &&
    promptPath && fs.existsSync(promptPath) && fs.readFileSync(promptPath, "utf8") === prompt &&
    screenplayPath && fs.existsSync(screenplayPath) ? fs.readFileSync(screenplayPath, "utf8") : undefined;
  const drafted = saved && !screenplayIssue(saved) ?
    { screenplay: saved, title: titleFromScreenplay(saved, prompt), attempts: 0 } :
    await draftScreenplay(prompt, { generateScreenplay, maxAttempts, cinema, ownerNote,
    shotCount: timing?.kind === "shots" ? timing.seconds.length : undefined });
  const title = titleOverride?.trim() || drafted.title;

  const result = await runProduction({ ...productionOptions, slug, script: drafted.screenplay, title }, onProgress);
  if (promptPath && !saved) {
    fs.mkdirSync(path.dirname(promptPath), { recursive: true });
    fs.writeFileSync(promptPath, prompt);
  }

  return { ...result, prompt, screenplay: drafted.screenplay, draftAttempts: drafted.attempts };
}
