/**
 * File Description: Stores the owner's per-film channel, style recipe and music approval (videos/<slug>/approval.json)
 * and enforces it at production intake. Anyone can propose a record; only stampOwnerApproval, called from the owner's
 * interactive terminal, marks it approved.
 * Inputs and outputs: Film slug and channel/recipe/music selections -> package-local approval record or actionable error.
 * Used by: backend/filmApproval/cli.ts, backend/pipeline/run.ts, backend/pipeline/director.ts, backend/cli.ts (produce),
 * backend/mcp/server.ts (aideos_propose_film_approval).
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";
import { z } from "zod";
import {
  findStyleRecipe, MUSIC_CHOICES, musicChoicesFor, recipeDialValues, STYLE_DIALS, STYLE_RECIPE_IDS,
} from "../../src/styleRecipes";
import { channelAllowedRecipes, resolveChannelDefaults } from "../channels/store";
import { writeJsonAtomic } from "../designSpec/buildRecord";
import { packageDir } from "../pipeline/filmStore";
import { ProductionError, type ProductionRequest } from "../pipeline/types";

/** The aideos.film-approval/1 record: the proposed choices, and the owner's receipt once approved. */
const recordSchema = z.strictObject({
  schema: z.literal("aideos.film-approval/1"),
  film: z.string(),
  revision: z.uuid(),
  channel: z.string(),
  recipe: z.enum(STYLE_RECIPE_IDS),
  dials: z.record(z.enum(STYLE_DIALS), z.string()),
  music: z.enum(MUSIC_CHOICES),
  approval: z.strictObject({ by: z.string().trim().min(1), at: z.iso.datetime() }).optional(),
});

export type FilmApproval = z.infer<typeof recordSchema>;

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
    const values = recipeDialValues(findStyleRecipe(record.recipe)!);
    if (STYLE_DIALS.some((dial) => record.dials[dial] !== values[dial])) {
      throw new Error("the recorded style dials differ from the registered recipe");
    }
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Invalid approval record for "${slug}" at ${file}. ${error instanceof Error ? error.message : String(error)}`);
  }
}

// Resolves choices against the live channel and disallows unsupported recipe/music combinations.
function resolveChoices(channel: string, recipeId?: string, music: FilmApproval["music"] = "engine-score") {
  const channelDefaults = resolveChannelDefaults(channel);
  const allowed = channelAllowedRecipes(channelDefaults.profile);
  const recipe = recipeId ? allowed.find((item) => item.id === recipeId) : channelDefaults.defaultRecipe;
  if (!recipe) {
    throw new Error(`Channel "${channel}" ${recipeId ? `does not allow recipe "${recipeId}"` : "has no tested default recipe"}. Allowed recipes: ${allowed.map((item) => item.id).join(", ") || "none"}.`);
  }
  if (!musicChoicesFor(recipe).includes(music)) {
    throw new Error(`Recipe "${recipe.id}" requires one of these music choices: ${musicChoicesFor(recipe).join(", ")}.`);
  }
  return { channelDefaults, recipe };
}

// Serializes pending/approved record updates for a film.
function updateApproval(slug: string, update: (current?: FilmApproval) => FilmApproval): FilmApproval {
  const file = approvalPath(slug);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const release = lockfile.lockSync(dir, { lockfilePath: `${file}.lock` });
  try {
    const record = update(readFilmApproval(slug));
    writeJsonAtomic(file, record);
    return record;
  } finally {
    release();
  }
}

// Saves a pending proposal. Repeating the same selection preserves the original receipt.
export function proposeFilmApproval(slug: string, channel: string, recipeId?: string, music: FilmApproval["music"] = "engine-score"): FilmApproval {
  const { recipe } = resolveChoices(channel, recipeId, music);
  return updateApproval(slug, (current) => {
    if (current?.channel === channel && current.recipe === recipe.id && current.music === music) return current;
    return {
      schema: "aideos.film-approval/1", film: slug, revision: randomUUID(),
      channel, recipe: recipe.id, dials: recipeDialValues(recipe), music,
    };
  });
}

// Stamps precisely the revision shown at the owner confirmation prompt.
export function stampOwnerApproval(slug: string, revision: string, owner: string): FilmApproval {
  return updateApproval(slug, (record) => {
    if (!record || record.revision !== revision) throw new Error("The proposal changed. Review it and confirm again.");
    resolveChoices(record.channel, record.recipe, record.music);
    return record.approval ? record : recordSchema.parse({
      ...record, approval: { by: owner, at: new Date().toISOString() },
    });
  });
}

type ApprovalRequest = Pick<ProductionRequest, "channel" | "direction" | "music" | "production">;

// Stops authoring unless the owner confirmed the film's channel, recipe and music.
export function requireFilmApproval(slug: string, request: ApprovalRequest) {
  const record = readFilmApproval(slug);
  const intakeError = (message: string) => new ProductionError("intake", message);
  if (!record) {
    throw intakeError(
      `Film "${slug}" has no approved channel, style recipe or music, so authoring cannot start. ` +
      `See the tested styles with: aideos approval recipes --channel ${request.channel ?? "<channel>"}. ` +
      `Propose with: aideos approval propose ${slug} --channel ${request.channel ?? "<channel>"} [--recipe <id>] [--music engine-score|off]. ` +
      `Then the owner confirms in their own terminal with: aideos approval approve ${slug}.`,
    );
  }
  if (!record.approval) {
    throw intakeError(
      `Film "${slug}" is missing the owner's approval of channel "${record.channel}", style "${record.recipe}" and music "${record.music}", ` +
      `so authoring cannot start. The owner confirms in their own terminal with: aideos approval approve ${slug}.`,
    );
  }
  // The approved choices must still be valid for the live channel profile (it may have been edited since).
  let resolved: ReturnType<typeof resolveChoices>;
  try {
    resolved = resolveChoices(record.channel, record.recipe, record.music);
  } catch (error) {
    throw intakeError(`Film "${slug}" has an approval that no longer fits its channel: ${error instanceof Error ? error.message : String(error)} Propose again and have the owner approve.`);
  }
  const { channelDefaults, recipe } = resolved;
  if (request.channel !== undefined && request.channel !== record.channel) {
    throw intakeError(`Film "${slug}" has approved channel "${record.channel}". Propose and approve the new channel to change it.`);
  }
  if ([request.direction, request.production?.direction].some((direction) => direction && direction !== recipe.direction)) {
    throw intakeError(`Style "${recipe.id}" uses "${recipe.direction}" direction. Propose and approve a different style to change direction.`);
  }
  const music = record.music === "off" ? "off" : "on";
  if (request.music !== undefined || (request.production?.music && request.production.music !== music)) {
    throw intakeError(`Film "${slug}" has approved music "${record.music}". Set the music choice through aideos approval.`);
  }
  return { record, channelDefaults, recipe, music } as const;
}
