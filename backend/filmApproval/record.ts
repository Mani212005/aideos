/**
 * File Description: Stores the owner's per-film channel, style recipe and music approval (videos/<slug>/approval.json)
 * and enforces it at production intake. Anyone can propose a record; only stampOwnerApproval, called from the owner's
 * interactive terminal or from their click in the Studio, marks it approved.
 * A channel that allows none of the tested recipes is proposed the legacy channel default (no recipe: the channel's own
 * lens and defaults), which the owner approves the same way. A custom-track music choice names one background-music
 * file in public/. A new proposal replaces a record that fails to read and names its problem.
 * Inputs and outputs: Film slug and channel/recipe/music selections -> package-local approval record or actionable
 * error; an approved record and a built canvas film -> the film with the approved theme and music.
 * Used by: backend/filmApproval/cli.ts, backend/filmApproval/routes.ts, backend/filmApproval/view.ts, backend/pipeline/run.ts, backend/pipeline/director.ts, backend/cli.ts (produce),
 * backend/mcp/server.ts (aideos_propose_film_approval).
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";
import { z } from "zod";
import type { DeliveryFormat } from "../../src/dl/delivery";
import type { FilmDirection } from "../../src/dl/productionControls";
import type { BackgroundPreset, Film } from "../../src/dl/schema";
import {
  findStyleRecipe, MUSIC_CHOICES, musicChoicesFor, recipeCanvasTheme, recipeDialValues, STYLE_DIALS, STYLE_RECIPE_IDS,
  type StyleRecipe,
} from "../../src/styleRecipes";
import { channelAllowedRecipes, resolveChannelDefaults } from "../channels/store";
import { DARKROOM_PRESET_IDS } from "../cinema/darkroom/presets";
import { prepareDefaultSoundtrack } from "../defaultSoundtrack";
import { writeJsonAtomic } from "../fsAtomic";
import { packageDir } from "../pipeline/filmStore";
import { LEGACY_CHANNEL_DEFAULT } from "./constants";
import { ProductionError, type ProductionRequest } from "../pipeline/types";
import { NO_CHANNEL } from "../../src/vision";
import { readVision } from "../vision/store";

/** The aideos.film-approval/1 record: the proposed choices, and the owner's receipt once approved. */
const recordSchema = z.strictObject({
  schema: z.literal("aideos.film-approval/1"),
  film: z.string(),
  revision: z.uuid(),
  channel: z.string(),
  /** A tested recipe, or null for the legacy channel default of a channel that allows none. */
  recipe: z.enum(STYLE_RECIPE_IDS).nullable(),
  /** The recipe's five dial values; absent for the legacy channel default. */
  dials: z.record(z.enum(STYLE_DIALS), z.string()).optional(),
  music: z.enum(MUSIC_CHOICES),
  /** The background-music file in public/ of a custom-track music choice. */
  musicFile: z.string().min(1).optional(),
  /** The channel's Darkroom finish captured when this film was proposed; absent on older films so they stay unchanged. */
  darkroom: z.enum(DARKROOM_PRESET_IDS).optional(),
  approval: z.strictObject({ by: z.string().trim().min(1), at: z.iso.datetime() }).optional(),
});

export type FilmApproval = z.infer<typeof recordSchema>;

// Names the style of a record: its recipe id, or the legacy channel default.
export function approvalStyleName(record: Pick<FilmApproval, "recipe">): string {
  return record.recipe ?? LEGACY_CHANNEL_DEFAULT;
}

// Locates the record in the writable film package.
export function approvalPath(slug: string): string {
  return path.join(packageDir(slug), "approval.json");
}

// Reads a record and rejects schema errors, copied film IDs and outdated dial values.
export function readFilmApproval(slug: string): FilmApproval | undefined {
  const file = approvalPath(slug);
  try {
    const record = recordSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    if (record.film !== slug) throw new Error(`belongs to film "${record.film}"`);
    if (record.recipe === null) {
      if (record.dials) throw new Error("a legacy channel default record carries no style dials");
    } else {
      const values = recipeDialValues(findStyleRecipe(record.recipe)!);
      if (STYLE_DIALS.some((dial) => record.dials?.[dial] !== values[dial])) {
        throw new Error("the recorded style dials differ from the registered recipe");
      }
    }
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Invalid approval record for "${slug}" at ${file}. ${error instanceof Error ? error.message : String(error)}`);
  }
}

// Refuses a music file that is missing, unwanted or outside public/ for the chosen music and direction.
function musicFileIssue(music: FilmApproval["music"], musicFile: string | undefined, direction: FilmDirection, style: string): string | undefined {
  if (music === "custom-track" && direction !== "canvas") {
    return `Style "${style}" uses ${direction} direction, which never plays a public/ music file, so it cannot use a custom track. ` +
      `Choose one of: ${musicChoicesFor(direction).join(", ")}.`;
  }
  if (music === "custom-track" && !musicFile) return "A custom-track music choice needs a music file (a background-music file in public/).";
  if (music !== "custom-track" && musicFile) return `A music file needs the custom-track music choice, not "${music}".`;
  if (musicFile && (path.isAbsolute(musicFile) || musicFile.split(/[\\/]/).includes(".."))) {
    return `Music file "${musicFile}" must be a file inside public/, named relative to it.`;
  }
  return undefined;
}

// Resolves choices against the live channel and disallows unsupported recipe/music combinations. A null recipe is the
// legacy channel default; an undefined recipe takes the channel's default (the legacy default when it allows none).
function resolveChoices(channel: string, recipeId: string | null | undefined, music: FilmApproval["music"], musicFile: string | undefined) {
  const channelDefaults = resolveChannelDefaults(channel);
  const allowed = channelAllowedRecipes(channelDefaults.profile);
  const recipe: StyleRecipe | null | undefined =
    recipeId === undefined ? channelDefaults.defaultRecipe : recipeId === null ? null : allowed.find((item) => item.id === recipeId);
  if (recipe === undefined) {
    throw new Error(
      `Channel "${channel}" does not allow recipe "${recipeId}". Allowed recipes: ${allowed.map((item) => item.id).join(", ") || "none"}.` +
      (allowed.length ? "" : ` Propose without a recipe to use the ${LEGACY_CHANNEL_DEFAULT} (the channel's own lens and defaults).`),
    );
  }
  if (recipe === null && allowed.length) {
    throw new Error(
      `Channel "${channel}" allows tested recipes (${allowed.map((item) => item.id).join(", ")}), so a film on it must use one; ` +
      `the ${LEGACY_CHANNEL_DEFAULT} is only for a channel that allows none.`,
    );
  }
  const direction: FilmDirection = recipe ? recipe.direction : channelDefaults.direction ?? "canvas";
  const style = recipe?.id ?? LEGACY_CHANNEL_DEFAULT;
  const fileIssue = musicFileIssue(music, musicFile, direction, style);
  if (fileIssue) throw new Error(fileIssue);
  if (!musicChoicesFor(direction).includes(music)) {
    throw new Error(`Style "${style}" uses ${direction} direction, which allows these music choices: ${musicChoicesFor(direction).join(", ")}.`);
  }
  return { channelDefaults, recipe, direction };
}

// Serializes pending/approved record updates for a film, reading the current record with the given reader.
function updateApproval(
  slug: string,
  update: (current?: FilmApproval) => FilmApproval,
  readCurrent: (slug: string) => FilmApproval | undefined = readFilmApproval,
): FilmApproval {
  const file = approvalPath(slug);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const release = lockfile.lockSync(dir, { lockfilePath: `${file}.lock` });
  try {
    const record = update(readCurrent(slug));
    writeJsonAtomic(file, record);
    return record;
  } finally {
    release();
  }
}

/** Options of a proposal: the custom track's file, and a callback told the problem of a record the proposal replaced. */
export interface ProposeOptions {
  musicFile?: string;
  onReplacedInvalid?: (problem: string) => void;
}

// Saves a pending proposal. Repeating the same selection preserves the original receipt; a record that fails to read
// (a copied film id or outdated dials) is replaced, and its problem is passed to onReplacedInvalid.
export function proposeFilmApproval(
  slug: string,
  channel: string,
  recipeId?: string,
  music: FilmApproval["music"] = "engine-score",
  options: ProposeOptions = {},
): FilmApproval {
  const { musicFile } = options;
  const { channelDefaults, recipe } = resolveChoices(channel, recipeId, music, musicFile);
  const readReplaceable = (film: string) => {
    try {
      return readFilmApproval(film);
    } catch (error) {
      options.onReplacedInvalid?.(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };
  return updateApproval(slug, (current) => {
    const recipeValue = recipe?.id ?? null;
    if (current?.channel === channel && current.recipe === recipeValue && current.music === music && current.musicFile === musicFile) return current;
    return recordSchema.parse({
      schema: "aideos.film-approval/1", film: slug, revision: randomUUID(),
      channel, recipe: recipeValue, ...(recipe ? { dials: recipeDialValues(recipe) } : {}), music, ...(musicFile ? { musicFile } : {}),
      darkroom: channelDefaults.darkroomPreset,
    });
  }, readReplaceable);
}

// Stamps precisely the revision shown at the owner confirmation prompt.
export function stampOwnerApproval(slug: string, revision: string, owner: string): FilmApproval {
  return updateApproval(slug, (record) => {
    if (!record || record.revision !== revision) throw new Error("The proposal changed. Review it and confirm again.");
    resolveChoices(record.channel, record.recipe, record.music, record.musicFile);
    return record.approval ? record : recordSchema.parse({
      ...record, approval: { by: owner, at: new Date().toISOString() },
    });
  });
}

type ApprovalRequest = Pick<ProductionRequest, "channel" | "direction" | "music" | "production">;

/** An approved film's choices as intake resolved them against the live channel. */
export type ApprovedFilm = ReturnType<typeof requireFilmApproval>;

// Stops authoring unless the owner confirmed the film's channel, recipe and music.
export function requireFilmApproval(slug: string, request: ApprovalRequest) {
  const record = readFilmApproval(slug);
  const intakeError = (message: string) => new ProductionError("intake", message);
  if (!record) {
    throw intakeError(
      `Film "${slug}" has no approved channel, style recipe or music, so authoring cannot start. ` +
      `See the tested styles with: aideos approval recipes --channel ${request.channel ?? "<channel>"}. ` +
      `Propose with: aideos approval propose ${slug} --channel ${request.channel ?? "<channel>"} [--recipe <id>] [--music engine-score|off|custom-track --music-file <file in public/>]. ` +
      `Then the owner approves it beside the chat in the Studio, or in their own terminal with: aideos approval approve ${slug}.`,
    );
  }
  const style = approvalStyleName(record);
  if (!record.approval) {
    throw intakeError(
      `Film "${slug}" is missing the owner's approval of channel "${record.channel}", style "${style}" and music "${record.music}", ` +
      `so authoring cannot start. The owner approves it beside the chat in the Studio, or in their own terminal with: aideos approval approve ${slug}.`,
    );
  }
  const wanted = readVision(slug)?.answers.channel ?? NO_CHANNEL;
  if (wanted !== NO_CHANNEL && wanted !== record.channel) {
    throw intakeError(`The owner said film "${slug}" is for channel "${wanted}", but its approval names "${record.channel}". Ask which is right. Then propose the film again, or save the answer: aideos vision ${slug} --channel ${record.channel}.`);
  }
  // The approved choices must still be valid for the live channel profile (it may have been edited since).
  let resolved: ReturnType<typeof resolveChoices>;
  try {
    resolved = resolveChoices(record.channel, record.recipe, record.music, record.musicFile);
  } catch (error) {
    throw intakeError(`Film "${slug}" has an approval that no longer fits its channel: ${error instanceof Error ? error.message : String(error)} Propose again and have the owner approve.`);
  }
  const { channelDefaults, recipe, direction } = resolved;
  if (request.channel !== undefined && request.channel !== record.channel) {
    throw intakeError(`Film "${slug}" has approved channel "${record.channel}". Propose and approve the new channel to change it.`);
  }
  if ([request.direction, request.production?.direction].some((value) => value && value !== direction)) {
    throw intakeError(`Style "${style}" uses "${direction}" direction. Propose and approve a different style to change direction.`);
  }
  if (request.music !== undefined && request.music !== record.musicFile) {
    throw intakeError(
      record.music === "custom-track"
        ? `Film "${slug}" has approved the custom track "${record.musicFile}", not "${request.music}". Propose and approve the new file to change it.`
        : `Film "${slug}" has approved music "${record.music}", which plays no music file. To use one, propose and approve: ` +
          `aideos approval propose ${slug} --channel ${record.channel} --music custom-track --music-file <file in public/>.`,
    );
  }
  const music = record.music === "off" ? "off" : "on";
  if (request.production?.music && request.production.music !== music) {
    throw intakeError(`Film "${slug}" has approved music "${record.music}". Set the music choice through aideos approval.`);
  }
  return { record, channelDefaults, recipe, direction, music, musicFile: record.musicFile } as const;
}

// Binds an approved canvas recipe's theme and the approved music to a film built outside runProduction (aideos
// produce): engine-score gets the default soundtrack the canvas pipeline uses, custom-track the approved file, off none.
export async function applyApprovedCanvasChoices(
  film: Film,
  approved: ApprovedFilm,
  format: DeliveryFormat,
  onWarning?: (message: string) => void,
): Promise<Film> {
  const theme = approved.recipe ? recipeCanvasTheme(approved.recipe) : undefined;
  const themed: Film = theme
    ? { ...film, accent: theme.accent, theme: { ...film.theme, background: theme.id as BackgroundPreset, accent: theme.accent, accentChosen: true } }
    : film;
  if (approved.record.music === "custom-track") {
    return { ...themed, music: { src: approved.record.musicFile!, volume: 0.8, duckUnderVoiceover: true } };
  }
  if (approved.record.music === "off") return themed;
  return prepareDefaultSoundtrack(themed, format, onWarning);
}
