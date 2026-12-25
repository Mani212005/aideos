/**
 * File Description: The record of one user asset (schema `aideos.asset/1`) and the package paths of its files. An asset is a file the user put into a film: its original (never rewritten), the clean working copies made from it, the facts probed from it, and empty slots for the later passes (scene cuts, descriptions, rights). The assetId is `a-` plus the first 12 hex digits of the original's sha256, so the same file is the same asset.
 * Inputs and outputs: raw JSON or a built record -> a validated AssetRecord; a sha256 -> the asset id and the package-relative file names.
 * Used by: backend/assets/store.ts, backend/assets/cli.ts, backend/assets/upload.ts, the studio asset routes, the intake tests.
 */

import { z } from "zod";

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

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "a sha256 is 64 lowercase hex digits");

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
  /** In and out times with a poster each (the tagging pass writes them). */
  segments: z.array(z.strictObject({ in: z.number().min(0), out: z.number().min(0), poster: z.string() })),
  /** Model-written or owner-written descriptions and tags (the tagging pass writes them). */
  tags: z.array(z.string().max(80)),
  /** The rights state, copied from the head of `assets/rights-log.jsonl` (the log is the authority; this copy is for cards and listings). Every asset starts `unknown`, which never renders. */
  rights: z.strictObject({ class: z.enum(["own", "green", "unknown", "blocked"]), seq: z.number().int().min(1).optional() }),
});

export type AssetRecord = z.infer<typeof assetRecordSchema>;

/** Parses an asset record from JSON text, naming the file in the error. */
export function parseAssetRecord(json: string, where: string): AssetRecord {
  try {
    return assetRecordSchema.parse(JSON.parse(json));
  } catch (error) {
    throw new Error(`Invalid asset record ${where}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
