/**
 * File Description: Stores the owner's per-film channel, approach and music approval (videos/<slug>/approval.json)
 * and enforces it at production intake. Anyone can propose a record; only stampOwnerApproval, called from the owner's
 * interactive terminal or from their click in the Studio, marks it approved.
 * Fixed style presets are gone: the agent freely proposes drawn ("canvas", where painted pictures, SVG drawings and
 * native 3D scenes can mix) or 3D stage ("cinema") in plain words with a reason, and the owner's own words or the
 * channel win. Older approval.json files that recorded a legacy style preset remain valid and approved without asking
 * the owner again.
 * Inputs and outputs: Film slug and channel/approach/music selections -> package-local approval record or actionable
 * error.
 * Used by: backend/filmApproval/cli.ts, backend/filmApproval/routes.ts, backend/filmApproval/view.ts, backend/pipeline/run.ts, backend/pipeline/settleRequest.ts, backend/pipeline/director.ts, backend/mcp/server.ts (aideos_propose_film_approval).
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";
import { z } from "zod";
import { filmDirectionSchema, type FilmDirection } from "../../src/dl/productionControls";
import { MUSIC_CHOICES, musicChoicesFor } from "../../src/styleRecipes";
import { resolveChannelDefaults } from "../channels/store";
import { DARKROOM_PRESET_IDS } from "../cinema/darkroom/presets";
import { writeJsonAtomic } from "../fsAtomic";
import { packageDir } from "../pipeline/filmStore";
import { ProductionError, type ProductionRequest } from "../pipeline/types";
import { NO_CHANNEL } from "../../src/vision";
import { readVision } from "../vision/store";

/** Maps removed style preset ids found in older approval.json files to the direction they rendered through. */
const LEGACY_RECIPE_DIRECTION: Readonly<Record<string, FilmDirection>> = {
  "swiss-poster": "cinema",
  "obsidian-blueprint": "cinema",
  "editorial-ivory": "cinema",
  "canvas-smooth-dark": "canvas",
};

/** The aideos.film-approval/1 record: the proposed choices, and the owner's receipt once approved. */
const recordSchema = z.strictObject({
  schema: z.literal("aideos.film-approval/1"),
  film: z.string(),
  revision: z.uuid(),
  channel: z.string(),
  /** Free per-film engine approach ("canvas" for drawn/mixed painted+SVG+3D scenes, or "cinema" for 3D stage shots). Optional on legacy preset records. */
  direction: filmDirectionSchema.optional(),
  /** Plain-word reason for the proposed approach. */
  reason: z.string().trim().min(1).max(400).optional(),
  /** Short plain-word description of what the film is about. */
  about: z.string().trim().min(1).max(400).optional(),
  /** Legacy preset id accepted on read from older approval.json files so existing approvals stay valid; never written on new proposals. */
  recipe: z.string().nullable().optional(),
  /** Legacy dials accepted on read from older approval.json files; ignored and never written on new proposals. */
  dials: z.record(z.string(), z.string()).optional(),
  music: z.enum(MUSIC_CHOICES),
  /** The background-music file in public/ of a custom-track music choice. */
  musicFile: z.string().min(1).optional(),
  /** The channel's Darkroom finish captured when this film was proposed; absent on older films so they stay unchanged. */
  darkroom: z.enum(DARKROOM_PRESET_IDS).optional(),
  approval: z.strictObject({ by: z.string().trim().min(1), at: z.iso.datetime() }).optional(),
});

export type FilmApproval = z.infer<typeof recordSchema>;

// Resolves the production direction from a new or legacy approval record and the live channel default.
export function approvalDirection(
  record: Pick<FilmApproval, "direction" | "recipe">,
  channelDirection?: FilmDirection,
): FilmDirection {
  if (record.direction) return record.direction;
  if (record.recipe && record.recipe in LEGACY_RECIPE_DIRECTION) return LEGACY_RECIPE_DIRECTION[record.recipe];
  return channelDirection ?? "canvas";
}

// Plain label describing the film's proposed engine approach without listing a fixed style menu.
export function approvalApproachLabel(direction: FilmDirection): string {
  return direction === "cinema"
    ? "3D stage (Cinema shots)"
    : "Drawn (painted pictures, SVG drawings, and 3D scenes can mix)";
}

// Locates the record in the writable film package.
export function approvalPath(slug: string): string {
  return path.join(packageDir(slug), "approval.json");
}

// Reads a record and rejects schema errors and copied film IDs while keeping legacy preset records valid.
export function readFilmApproval(slug: string): FilmApproval | undefined {
  const file = approvalPath(slug);
  try {
    const record = recordSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    if (record.film !== slug) throw new Error(`belongs to film "${record.film}"`);
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Invalid approval record for "${slug}" at ${file}. ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

// Refuses a music file that is missing, unwanted or outside public/ for the chosen music and direction.
function musicFileIssue(music: FilmApproval["music"], musicFile: string | undefined, direction: FilmDirection): string | undefined {
  if (music === "custom-track" && direction !== "canvas") {
    return `Approach "${direction}" never plays a public/ music file, so it cannot use a custom track. ` +
      `Choose one of: ${musicChoicesFor(direction).join(", ")}.`;
  }
  if (music === "custom-track" && !musicFile) return "A custom-track music choice needs a music file (a background-music file in public/).";
  if (music !== "custom-track" && musicFile) return `A music file needs the custom-track music choice, not "${music}".`;
  if (musicFile && (path.isAbsolute(musicFile) || musicFile.split(/[\\/]/).includes(".."))) {
    return `Music file "${musicFile}" must be a file inside public/, named relative to it.`;
  }
  return undefined;
}

// Resolves choices against the live channel and disallows unsupported direction/music combinations.
function resolveChoices(
  channel: string,
  requestedDirection: FilmDirection | undefined,
  music: FilmApproval["music"],
  musicFile: string | undefined,
) {
  const channelDefaults = resolveChannelDefaults(channel);
  const direction: FilmDirection = requestedDirection ?? channelDefaults.direction ?? "canvas";
  const fileIssue = musicFileIssue(music, musicFile, direction);
  if (fileIssue) throw new Error(fileIssue);
  if (!musicChoicesFor(direction).includes(music)) {
    throw new Error(`Approach "${direction}" allows these music choices: ${musicChoicesFor(direction).join(", ")}.`);
  }
  return { channelDefaults, direction };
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

/** Options of a proposal: approach, plain-word reason and summary, custom track file, and invalid-record callback. */
export interface ProposeOptions {
  direction?: FilmDirection;
  reason?: string;
  about?: string;
  musicFile?: string;
  onReplacedInvalid?: (problem: string) => void;
}

// Saves a pending proposal. Repeating the same selection preserves the original receipt; a record that fails to read
// (for example a copied film id) is replaced, and its problem is passed to onReplacedInvalid.
export function proposeFilmApproval(
  slug: string,
  channel: string,
  music: FilmApproval["music"] = "engine-score",
  options: ProposeOptions = {},
): FilmApproval {
  const { musicFile } = options;
  const reason = options.reason?.trim() || undefined;
  const about = options.about?.trim() || undefined;
  const { channelDefaults, direction } = resolveChoices(channel, options.direction, music, musicFile);
  const readReplaceable = (film: string) => {
    try {
      return readFilmApproval(film);
    } catch (error) {
      options.onReplacedInvalid?.(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };
  return updateApproval(slug, (current) => {
    const currentDirection = current ? approvalDirection(current, channelDefaults.direction) : undefined;
    if (
      current?.channel === channel &&
      currentDirection === direction &&
      current.reason === reason &&
      current.about === about &&
      current.music === music &&
      current.musicFile === musicFile
    ) {
      return current;
    }
    return recordSchema.parse({
      schema: "aideos.film-approval/1",
      film: slug,
      revision: randomUUID(),
      channel,
      direction,
      ...(reason ? { reason } : {}),
      ...(about ? { about } : {}),
      music,
      ...(musicFile ? { musicFile } : {}),
      darkroom: channelDefaults.darkroomPreset,
    });
  }, readReplaceable);
}

// Stamps precisely the revision shown at the owner confirmation prompt.
export function stampOwnerApproval(slug: string, revision: string, owner: string): FilmApproval {
  return updateApproval(slug, (record) => {
    if (!record || record.revision !== revision) throw new Error("The proposal changed. Review it and confirm again.");
    const channelDefaults = resolveChannelDefaults(record.channel);
    const direction = approvalDirection(record, channelDefaults.direction);
    resolveChoices(record.channel, direction, record.music, record.musicFile);
    return record.approval ? record : recordSchema.parse({
      ...record, approval: { by: owner, at: new Date().toISOString() },
    });
  });
}

type ApprovalRequest = Pick<ProductionRequest, "channel" | "direction" | "music" | "production">;

// Stops authoring unless the owner confirmed the film's channel, approach and music.
export function requireFilmApproval(slug: string, request: ApprovalRequest) {
  const record = readFilmApproval(slug);
  const intakeError = (message: string) => new ProductionError("intake", message);
  if (!record) {
    throw intakeError(
      `Film "${slug}" has no approved channel, approach or music, so authoring cannot start. ` +
      `Propose with: aideos approval propose ${slug} --channel ${request.channel ?? "<channel>"} [--direction canvas|cinema] [--reason "<why>"] [--about "<what the film is about>"] [--music engine-score|off|custom-track --music-file <file in public/>]. ` +
      `Then the owner approves it beside the chat in the Studio, or in their own terminal with: aideos approval approve ${slug}.`,
    );
  }
  const liveChannel = resolveChannelDefaults(record.channel);
  const direction = approvalDirection(record, liveChannel.direction);
  if (!record.approval) {
    throw intakeError(
      `Film "${slug}" is missing the owner's approval of channel "${record.channel}", approach "${direction}" and music "${record.music}", ` +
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
    resolved = resolveChoices(record.channel, direction, record.music, record.musicFile);
  } catch (error) {
    throw intakeError(`Film "${slug}" has an approval that no longer fits its channel: ${error instanceof Error ? error.message : String(error)} Propose again and have the owner approve.`);
  }
  const { channelDefaults } = resolved;
  if (request.channel !== undefined && request.channel !== record.channel) {
    throw intakeError(`Film "${slug}" has approved channel "${record.channel}". Propose and approve the new channel to change it.`);
  }
  if ([request.direction, request.production?.direction].some((value) => value && value !== direction)) {
    throw intakeError(`Film "${slug}" uses "${direction}" direction. Propose and approve a different approach to change direction.`);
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
  return { record, channelDefaults, direction, music, musicFile: record.musicFile } as const;
}
