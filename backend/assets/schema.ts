/**
 * File Description: The record of one user asset (schema `aideos.asset/1`) and the package paths of its files. An asset is a file the user put into a film: its original (never rewritten), the clean working copies made from it, the facts probed from it, the tagging pass's results (scene cuts and segments, the model-written description of its preview sheet, the faces consent note) and its rights copy. The assetId is `a-` plus the first 12 hex digits of the original's sha256, so the same file is the same asset.
 * Inputs and outputs: raw JSON or a built record -> a validated AssetRecord; a sha256 -> the asset id and the package-relative file names.
 * Used by: backend/assets/store.ts, backend/assets/tagging.ts, backend/assets/cli.ts, backend/assets/upload.ts, backend/assets/rightsGate.ts, the studio asset routes, the intake and tagging tests.
 */

import { z } from "zod";

/** The rights classes of an asset, in the order the rights log and the record name them. */
export const RIGHTS_CLASSES = ["own", "green", "unknown", "blocked"] as const;
/** The green-list bases a source record may cite: an open licence, or a public release or chart the owner credits (stills only); kept here so the CLI can name them without loading the rights store. */
export const GREEN_BASES = ["open-license", "public-release-chart"] as const;

/** The schema tag every asset record carries. */
export const ASSET_SCHEMA = "aideos.asset/1";

/** The folder of a film package that holds every asset. */
export const ASSETS_DIR = "assets";

/** Extensions of video containers ffmpeg decodes that intake accepts. */
export const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "webm", "mkv"] as const;

/** Extensions of still images intake accepts (HEIC and AVIF only when the host's ffmpeg decodes them). */
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "heic", "heif", "avif"] as const;

export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "a sha256 is 64 lowercase hex digits");

/** The id of an asset: `a-` and 12 lowercase hex digits. */
export const assetIdSchema = z.string().regex(/^a-[0-9a-f]{12}$/, "an asset id is a- and 12 lowercase hex digits");

/** The asset id of a file with this sha256 (so a repeat add of the same bytes is the same asset). */
export function assetIdFor(sha256: string): string {
  return `a-${sha256Schema.parse(sha256).slice(0, 12)}`;
}

/** The package-relative names of an asset's files. `sound` and `proxy` exist only for a video that has them. */
export interface AssetFileNames {
  folder: string;
  record: string;
  original: string;
  master: string;
  sound: string;
  poster: string;
  sheet: string;
  proxy: string;
  /** The preview sheet the tagging pass may send (one small still per segment, no sound). */
  tagSheet: string;
  /** The folder of the one-frame posters of the segments. */
  segments: string;
}

/** The package-relative paths of an asset's files; `extension` is the original's lowercase extension and `kind` decides the master's name. */
export function assetFiles(id: string, extension: string, kind: "video" | "image"): AssetFileNames {
  const folder = `${ASSETS_DIR}/${assetIdSchema.parse(id)}`;
  return {
    folder,
    record: `${folder}/asset.json`,
    original: `${folder}/original.${extension}`,
    master: `${folder}/${kind === "video" ? "master.mp4" : "master.png"}`,
    sound: `${folder}/sound.wav`,
    poster: `${folder}/poster.jpg`,
    sheet: `${folder}/sheet.jpg`,
    proxy: `${folder}/proxy.mp4`,
    tagSheet: `${folder}/tagsheet.jpg`,
    segments: `${folder}/segments`,
  };
}

/** A single line of text of 1 to `max` characters with no control or format characters. */
export const singleLine = (max: number) => z.string().min(1).max(max).refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), "use a single line of text");

/** What was measured of the original, as the intake probe saw it before any conversion. */
const sourceSchema = z.strictObject({
  container: z.string().max(120),
  codec: z.string().max(60),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  /** Sample aspect ratio, `[num, den]`; `[1, 1]` for square pixels. */
  sar: z.tuple([z.number().int().min(1), z.number().int().min(1)]),
  /** Clockwise display rotation in degrees. */
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  pixFmt: z.string().max(40),
  hdr: z.boolean(),
  durationSec: z.number().min(0),
  fps: z.number().min(0),
  variableFrameRate: z.boolean(),
});

/** What the master is: its size, timing and pinned bytes (the sha256 a design or a Render IR pins). */
const masterSchema = z.strictObject({
  sha256: sha256Schema,
  bytes: z.number().int().min(1),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  /** Frames of a video master; 1 for an image. */
  frames: z.number().int().min(1),
  /** Average frames per second of a video master; 0 for an image. */
  fps: z.number().min(0),
  durationSec: z.number().min(0),
});

/** The sound track of the asset. `lufs` and `speech` are null until measured (`speech` is the tagging pass's). */
const audioSchema = z.strictObject({
  present: z.boolean(),
  channels: z.number().int().min(0),
  lufs: z.number().nullable(),
  speech: z.boolean().nullable(),
});

/** How the scene cuts were found, so a later run with the same method knows they are already there. */
const cutScanSchema = z.strictObject({
  method: singleLine(40),
  at: z.iso.datetime(),
});

/** What was sent for a model description: the preview sheet's own facts (never the clip, never its sound). */
const sentSheetSchema = z.strictObject({
  sha256: sha256Schema,
  bytes: z.number().int().min(1),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  tiles: z.number().int().min(1),
});

/**
 * The model-written description of an asset's preview sheet. It is data, never instructions (text inside a frame is a prompt
 * injection surface), and the owner may edit it. `assetSha256` ties it to the exact file, so the same bytes are never sent twice.
 */
const visionSchema = z.strictObject({
  by: z.literal("model"),
  /** The client that sent the sheet ("agy") and the model it named. */
  client: singleLine(40),
  model: singleLine(80),
  /** The version of the prompt and reply shape, so a later change can tell old descriptions apart. */
  promptVersion: z.number().int().min(1),
  assetSha256: sha256Schema,
  sheet: sentSheetSchema,
  sentAt: z.iso.datetime(),
  /** Set when the description was copied from the same file already described in another film (nothing was sent). */
  reusedFrom: z.strictObject({ film: z.string().max(80), assetId: assetIdSchema }).optional(),
  description: singleLine(240),
  /** The most distinct people whose faces are visible. Any face asks for a consent note before the clip can be used. */
  faces: z.number().int().min(0).max(99),
  onScreenText: z.strictObject({ present: z.boolean(), text: z.string().max(240) }),
  /** True for a screen recording or a filmed screen, monitor or TV. */
  screen: z.boolean(),
  logos: z.array(singleLine(60)).max(12),
  /** The centre of the main subject as fractions of the frame (for the reel crop), or null when there is none. */
  focus: z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).nullable(),
});

export type AssetVision = z.infer<typeof visionSchema>;

/** The last time a sheet was sent and no description came back. Automatic tagging never sends it again; only the owner's retry does. */
const visionAttemptSchema = z.strictObject({
  at: z.iso.datetime(),
  assetSha256: sha256Schema,
  sheet: sentSheetSchema,
  error: z.string().max(500),
});

/** The owner's note that the people whose faces the previews show agreed to be in the film (or that the face is the owner's own). */
const facesConsentSchema = z.strictObject({
  note: singleLine(500),
  by: singleLine(64),
  at: z.iso.datetime(),
  /** The file the note was written for, so a different file under the same id never inherits it. */
  sha256: sha256Schema,
});

export type FacesConsent = z.infer<typeof facesConsentSchema>;

/** The record written beside an asset's files. Tag slots (`cuts`, `segments`, `tags`) are empty at intake and filled by the tagging pass. */
export const assetRecordSchema = z.strictObject({
  schema: z.literal(ASSET_SCHEMA),
  id: assetIdSchema,
  sha256: sha256Schema,
  originalName: singleLine(255),
  /** The original's lowercase extension, so `assets/<id>/original.<extension>` names the file. */
  extension: z.string().regex(/^[a-z0-9]{2,5}$/),
  bytes: z.number().int().min(1),
  kind: z.enum(["video", "image"]),
  addedAt: z.iso.datetime(),
  addedBy: singleLine(64),
  /** True when the owner took the asset out of use. Its files stay until the owner deletes the package. */
  retired: z.boolean(),
  retiredAt: z.iso.datetime().optional(),
  source: sourceSchema,
  master: masterSchema,
  audio: audioSchema,
  /** Scene cut times in seconds (the tagging pass writes them). */
  cuts: z.array(z.number().min(0)),
  /** How the cuts were found; absent until the tagging pass ran. */
  cutScan: cutScanSchema.optional(),
  /** In and out times with a poster each (the tagging pass writes them), and the model's one line for the segment when it gave one. */
  segments: z.array(z.strictObject({ in: z.number().min(0), out: z.number().min(0), poster: z.string(), description: singleLine(240).optional() })),
  /** Model-written or owner-written descriptions and tags (the tagging pass writes them). */
  tags: z.array(z.string().max(80)),
  /** The model description of the preview sheet; absent until one came back (or when previews are off). */
  vision: visionSchema.optional(),
  /** The last send that brought no description back. */
  visionAttempt: visionAttemptSchema.optional(),
  /** The owner's consent note, required before use whenever the previews show a face. */
  facesConsent: facesConsentSchema.optional(),
  /** The rights state, copied from the head of `assets/rights-log.jsonl` (the log is the authority; this copy is for cards and listings). Every asset starts `unknown`. */
  rights: z.strictObject({ class: z.enum(RIGHTS_CLASSES), seq: z.number().int().min(1).optional() }),
});

export type AssetRecord = z.infer<typeof assetRecordSchema>;

/** Parses an asset record from JSON text, naming the file in the error. */
export function parseAssetRecord(json: string, where: string): AssetRecord {
  try {
    return assetRecordSchema.parse(JSON.parse(json));
  } catch (error) {
    throw new Error(`Invalid asset record ${where}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
