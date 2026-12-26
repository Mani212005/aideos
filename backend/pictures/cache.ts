/**
 * File Description: The picture cache of the illustrated stage, built like the per-line voice cache (backend/voiceLines.ts). Each picture a design declares (the plate or one generated object) is kept under videos/<slug>/visuals/generated/ as `<fingerprint>.png`, the original generated file byte for byte (its provenance data and invisible watermark included), beside `<fingerprint>.json`, a small record of how it was made (prompt, date, seconds, tool, sha256, size, and when the agent gave them the model, seed, take number and the exact prompt it sent). The fingerprint is the hash of the film's one style paragraph, the object's prompt, its aspect ratio, the tool label and the cut-out settings, so a rebuild with unchanged prompts makes no request and changing one object's prompt regenerates only that object. Generation is injected: aideos never calls an image service itself (pictures are made on the captain's Mac through Codex image generation and stored with `storePicture`). Nothing here deletes or overwrites a picture: originals are kept. Storing a different image under a fingerprint that already has one is refused unless `replace` is given, and then the previous PNG and record stay beside it under sha256-suffixed names (`<fingerprint>.<sha256>.png` and `.json`) so the old pin can be restored. Every stored image is a take: the current one and each archived one form the picture's take list (`listPictureTakes`), and `selectPictureTake` makes a chosen take the current one again.
 * Inputs and outputs: a package directory, the design's `pictures` block and an optional generator -> each picture's cached file and record, newly stored pictures, and the pictures still to make.
 * Used by: backend/designSpec/build.ts, backend/cli.ts (`aideos pictures`), backend/designCheck/pictures.ts, backend/pictures/cache.test.ts.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RasterSource } from "../../src/dl/scene/types";
import { readPngHeader, sha256Hex } from "./png";
import { composePicturePrompt, type PictureAspect, type PictureRole } from "./policy";

/** Bump to make every stored picture a different fingerprint when the way prompts are composed changes. */
const CACHE_VERSION = 1;

/** Where a package keeps its generated pictures, relative to the package. */
export const PICTURE_DIR = "visuals/generated";

/** Everything that decides what a picture looks like, and so its fingerprint. */
export interface PictureRequest {
  /** The film's one style paragraph, pasted into every prompt. */
  style: string;
  /** This object's own prompt. */
  prompt: string;
  /** The words the picture shows on purpose. */
  words?: string[];
  aspect: PictureAspect;
  /** Which generator made it, e.g. "codex-imagegen" (a label, recorded and fingerprinted, never called). */
  tool: string;
  /** How the transparent background was obtained, e.g. "none", "generator-alpha" or "local-vision". */
  cutout: string;
  /** The plate (the film's ground) or an object (absent means an object). It picks the fixed rules of the prompt, not the fingerprint, so a pinned picture keeps its pin. */
  role?: PictureRole;
}

/** The record kept beside each picture. */
export interface PictureRecord {
  schema: "aideos.picture/1";
  fingerprint: string;
  /** The exact prompt the generator was given (style paragraph, object prompt and the fixed rules). */
  prompt: string;
  style: string;
  objectPrompt: string;
  /** The words the picture shows on purpose. */
  words?: string[];
  aspect: PictureAspect;
  tool: string;
  cutout: string;
  /** ISO date and time the picture was stored. */
  createdAt: string;
  /** Seconds the generation took, as the generator reported it. */
  seconds: number;
  sha256: string;
  width: number;
  height: number;
  /** The model the agent's image tool used, as it reported it (recorded only; not part of the fingerprint). */
  model?: string;
  /** The seed the agent's tool used, as text (recorded only). */
  seed?: string;
  /** Which try this is for the picture (1 for the first image, then one more for each replaced one). Records stored before takes existed have none. */
  take?: number;
  /** The exact prompt the agent gave its image tool, when it differs from the composed `prompt` (recorded only). */
  givenPrompt?: string;
}

/** What the generator or the agent reports about one stored image besides its bytes. */
export interface PictureMade {
  seconds: number;
  createdAt?: Date;
  model?: string;
  seed?: string;
  take?: number;
  givenPrompt?: string;
}

/** A picture found in the cache: its record and the package-relative path of its PNG. */
export interface CachedPicture {
  record: PictureRecord;
  /** Package-relative, e.g. "visuals/generated/<fingerprint>.png". */
  file: string;
}

/** The fingerprint of a picture: a hash of style paragraph, object prompt, aspect ratio, tool label and cut-out settings. */
export function pictureFingerprint(request: PictureRequest): string {
  return createHash("sha256")
    .update(JSON.stringify([CACHE_VERSION, request.style.trim(), request.prompt.trim(), request.aspect, request.tool.trim(), request.cutout.trim(), ...(request.words?.length ? [request.words] : [])]))
    .digest("hex")
    .slice(0, 32);
}

/** The package-relative paths of one fingerprint's PNG and record. */
export function pictureFiles(fingerprint: string): { png: string; record: string } {
  return { png: `${PICTURE_DIR}/${fingerprint}.png`, record: `${PICTURE_DIR}/${fingerprint}.json` };
}

/** Reads a cached picture, or null when its PNG or record is missing, unreadable or no longer matches (then it is made again). */
export function readCachedPicture(pkgDir: string, request: PictureRequest): CachedPicture | null {
  const fingerprint = pictureFingerprint(request);
  const files = pictureFiles(fingerprint);
  try {
    const record = JSON.parse(fs.readFileSync(path.join(pkgDir, files.record), "utf8")) as PictureRecord;
    if (record.schema !== "aideos.picture/1" || record.fingerprint !== fingerprint) return null;
    const bytes = fs.readFileSync(path.join(pkgDir, files.png));
    if (sha256Hex(bytes) !== record.sha256) return null;
    return { record, file: files.png };
  } catch {
    return null;
  }
}

/** The package-relative paths a replaced picture's PNG and record are kept under: the fingerprint's names with the replaced image's sha256 added. */
export function archivedPictureFiles(fingerprint: string, sha256: string): { png: string; record: string } {
  return { png: `${PICTURE_DIR}/${fingerprint}.${sha256}.png`, record: `${PICTURE_DIR}/${fingerprint}.${sha256}.json` };
}

/** The sha256 of the PNG already stored under a fingerprint, or null when there is none. */
export function storedPictureSha256(pkgDir: string, fingerprint: string): string | null {
  const file = path.join(pkgDir, pictureFiles(fingerprint).png);
  return fs.existsSync(file) ? sha256Hex(fs.readFileSync(file)) : null;
}

/** One stored image of a picture: the current one or an archived earlier one. */
export interface PictureTake {
  /** The take number: the record's own, or for a record stored before takes existed its place in date order. */
  take: number;
  record: PictureRecord;
  /** Package-relative PNG path (the fingerprint's own name when `current`, else the sha256-suffixed archive name). */
  file: string;
  /** True for the image under the fingerprint's own name, the one a design pins. */
  current: boolean;
}

/** Reads one record file, or null when it is missing or is not a picture record of this fingerprint. */
function readRecordFile(pkgDir: string, rel: string, fingerprint: string): PictureRecord | null {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(pkgDir, rel), "utf8")) as PictureRecord;
    return record.schema === "aideos.picture/1" && record.fingerprint === fingerprint ? record : null;
  } catch {
    return null;
  }
}

/**
 * Every stored image of one picture, oldest take first: the current image and each archived one whose PNG is still there and
 * still matches its record. A record with no take number gets its place in date order, so earlier pictures list as Try 1, Try 2.
 */
export function listPictureTakes(pkgDir: string, request: PictureRequest): PictureTake[] {
  const fingerprint = pictureFingerprint(request);
  const found: Array<Omit<PictureTake, "take">> = [];
  const current = readCachedPicture(pkgDir, request);
  if (current) found.push({ record: current.record, file: current.file, current: true });
  const dir = path.join(pkgDir, PICTURE_DIR);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  for (const name of names) {
    const match = new RegExp(`^${fingerprint}\\.([0-9a-f]{64})\\.json$`).exec(name);
    if (!match) continue;
    const record = readRecordFile(pkgDir, `${PICTURE_DIR}/${name}`, fingerprint);
    if (!record || record.sha256 !== match[1]) continue;
    const file = archivedPictureFiles(fingerprint, record.sha256).png;
    try {
      if (sha256Hex(fs.readFileSync(path.join(pkgDir, file))) !== record.sha256) continue;
    } catch {
      continue;
    }
    if (!found.some((t) => t.record.sha256 === record.sha256)) found.push({ record, file, current: false });
  }
  found.sort((a, b) => a.record.createdAt.localeCompare(b.record.createdAt) || a.record.sha256.localeCompare(b.record.sha256));
  return found.map((entry, index) => ({ ...entry, take: entry.record.take ?? index + 1 }));
}

/** The take number a new image gets when the caller names none: one more than the highest take stored. */
function nextPictureTake(takes: PictureTake[]): number {
  return takes.reduce((max, t) => Math.max(max, t.take), 0) + 1;
}

/** Writes a file inside a package atomically (a temporary file in the same folder, then one rename). */
function writeAtomic(pkgDir: string, rel: string, data: string | Uint8Array): void {
  const target = path.join(pkgDir, rel);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, target);
}

/**
 * Makes an earlier take of a picture the current one, so the design can pin it: the image now under the fingerprint's own name is
 * first kept under its sha256-suffixed names (when it is not already), then the chosen take's PNG and record are copied over the
 * fingerprint's own names. Nothing is deleted. Returns the take now current; throws when the picture has no such take.
 */
export function selectPictureTake(pkgDir: string, request: PictureRequest, take: number): PictureTake {
  const takes = listPictureTakes(pkgDir, request);
  const chosen = takes.find((t) => t.take === take);
  if (!chosen) throw new Error(`this picture has no take ${take} (takes: ${takes.map((t) => t.take).join(", ") || "none"})`);
  if (chosen.current) return chosen;
  const fingerprint = pictureFingerprint(request);
  const files = pictureFiles(fingerprint);
  const now = takes.find((t) => t.current);
  if (now) {
    const archived = archivedPictureFiles(fingerprint, now.record.sha256);
    if (!fs.existsSync(path.join(pkgDir, archived.png))) writeAtomic(pkgDir, archived.png, fs.readFileSync(path.join(pkgDir, files.png)));
    if (!fs.existsSync(path.join(pkgDir, archived.record))) writeAtomic(pkgDir, archived.record, fs.readFileSync(path.join(pkgDir, files.record)));
  }
  const source = archivedPictureFiles(fingerprint, chosen.record.sha256);
  writeAtomic(pkgDir, files.png, fs.readFileSync(path.join(pkgDir, source.png)));
  writeAtomic(pkgDir, files.record, fs.readFileSync(path.join(pkgDir, source.record)));
  const after = listPictureTakes(pkgDir, request).find((t) => t.take === take && t.current);
  if (!after) throw new Error(`take ${take} could not be made current; its files are still under ${PICTURE_DIR}/${fingerprint}.${chosen.record.sha256}.*`);
  return after;
}

/**
 * Stores one generated picture under its fingerprint: the PNG exactly as the generator returned it (never
 * re-encoded, so its provenance metadata and watermark stay) and its record, each written atomically.
 * Refuses bytes that are not a PNG. Storing the same bytes again changes nothing. Storing a different image
 * where one is already stored throws unless `options.replace` is set; then the previous PNG (and its record,
 * when it has one) are first kept as `<fingerprint>.<previous sha256>.png|json`, so the approved original
 * is never lost and its pin can be restored by copying those files back. Bytes already stored as an earlier take
 * become the current image again under that take's own number and record (never a new number). Returns the stored record with its take number (a record stored before takes existed gets its place in date order).
 */
export function storePicture(
  pkgDir: string,
  request: PictureRequest,
  png: Uint8Array,
  made: PictureMade,
  options: { replace?: boolean } = {},
): PictureRecord & { take: number } {
  const header = readPngHeader(png);
  if (made.take !== undefined && (!Number.isInteger(made.take) || made.take < 1)) throw new Error(`take must be a whole number from 1, got ${made.take}`);
  if (!Number.isFinite(made.seconds) || made.seconds < 0) throw new Error(`seconds must be a non-negative number, got ${made.seconds}`);
  const fingerprint = pictureFingerprint(request);
  const files = pictureFiles(fingerprint);
  const previousSha = storedPictureSha256(pkgDir, fingerprint);
  const sha256 = sha256Hex(png);
  const recordPath = path.join(pkgDir, files.record);
  if (previousSha === sha256) {
    const kept = listPictureTakes(pkgDir, request).find((t) => t.current);
    if (kept) return { ...kept.record, take: kept.take };
  }
  if (previousSha !== null && previousSha !== sha256 && !options.replace) {
    throw new Error(
      `${files.png} already holds a different image (sha256 ${previousSha}); the new one is sha256 ${sha256}. Originals are never overwritten: rerun with --replace to store the new image and keep the previous one as ${archivedPictureFiles(fingerprint, previousSha).png}, or change the picture's prompt to give it a new fingerprint.`,
    );
  }
  const takes = listPictureTakes(pkgDir, request);
  const stored = takes.find((t) => t.record.sha256 === sha256);
  if (stored) {
    if (made.take !== undefined && made.take !== stored.take) throw new Error(`this exact image (sha256 ${sha256}) is already take ${stored.take} of this picture; a take is a different try, so it is not stored again as take ${made.take}`);
    const chosen = selectPictureTake(pkgDir, request, stored.take);
    return { ...chosen.record, take: chosen.take };
  }
  if (made.take !== undefined) {
    const taken = takes.find((t) => t.take === made.take);
    if (taken) throw new Error(`take ${made.take} of this picture already holds a different image (sha256 ${taken.record.sha256}); use the next free take (${nextPictureTake(takes)}) or leave --take out`);
  }
  if (previousSha !== null && previousSha !== sha256) {
    const archived = archivedPictureFiles(fingerprint, previousSha);
    const archivedPng = path.join(pkgDir, archived.png);
    const archivedRecord = path.join(pkgDir, archived.record);
    if (!fs.existsSync(archivedPng)) fs.copyFileSync(path.join(pkgDir, files.png), archivedPng);
    if (fs.existsSync(recordPath) && !fs.existsSync(archivedRecord)) fs.copyFileSync(recordPath, archivedRecord);
  }
  const record: PictureRecord & { take: number } = {
    schema: "aideos.picture/1",
    fingerprint,
    prompt: composePicturePrompt(request.style, request.prompt, request.role ?? "object", request.words),
    style: request.style.trim(),
    objectPrompt: request.prompt.trim(),
    ...(request.words?.length ? { words: request.words } : {}),
    aspect: request.aspect,
    tool: request.tool.trim(),
    cutout: request.cutout.trim(),
    createdAt: (made.createdAt ?? new Date()).toISOString(),
    seconds: Math.round(made.seconds * 100) / 100,
    sha256,
    width: header.width,
    height: header.height,
    take: made.take ?? nextPictureTake(takes),
    ...(made.model?.trim() ? { model: made.model.trim() } : {}),
    ...(made.seed?.trim() ? { seed: made.seed.trim() } : {}),
    ...(made.givenPrompt?.trim() ? { givenPrompt: made.givenPrompt.trim() } : {}),
  };
  const dir = path.join(pkgDir, PICTURE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  writeAtomic(pkgDir, files.png, png);
  writeAtomic(pkgDir, files.record, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** Makes one picture: the composed prompt in, the PNG bytes as the generator returned them out. */
export type PictureGenerator = (request: { prompt: string; aspect: PictureAspect; tool: string }) => Promise<{ png: Uint8Array; seconds: number }>;

/** One picture the design declares, by id. */
export interface DeclaredPicture {
  id: string;
  prompt: string;
  /** The words the picture shows on purpose. */
  words?: string[];
  aspect: PictureAspect;
  cutout: string;
  /** The approved image's sha256: the design pins it once the picture is looked at and approved. */
  sha256?: string;
  /** The generator that really made this picture, overriding the film-wide label (recorded and fingerprinted). */
  tool?: string;
}

/** The design's `pictures` block: one style paragraph and one default tool label for the whole film (a picture may name its own). */
export interface DeclaredPictures {
  style: string;
  tool: string;
  items: DeclaredPicture[];
}

/** The state of every declared picture after one pass. */
export interface PicturePass {
  /** Ready pictures as scene raster sources, keyed by picture id (src is package-relative here). */
  ready: Record<string, { file: string; record: PictureRecord }>;
  /** Pictures stored in this pass (a request was made for each). */
  generated: string[];
  /** Pictures served from the cache (no request). */
  reused: string[];
  /** Pictures with no cached file and no generator to make them. */
  missing: Array<{ id: string; fingerprint: string; prompt: string; aspect: PictureAspect }>;
}

/** The request of one declared picture; `plateId` names the design's plate (its `background.picture`), which gets the ground rules. */
export function requestFor(pictures: DeclaredPictures, item: DeclaredPicture, plateId?: string): PictureRequest {
  return { style: pictures.style, prompt: item.prompt, ...(item.words?.length ? { words: item.words } : {}), aspect: item.aspect, tool: item.tool ?? pictures.tool, cutout: item.cutout, role: item.id === plateId ? "plate" : "object" };
}

/**
 * Brings every declared picture into the cache: a cached one is reused with no request, a missing one is
 * made by `generate` when one is given and stored the moment it arrives (so a run that fails part way keeps
 * what it finished), and is otherwise reported as missing with its fingerprint and composed prompt.
 */
export async function ensurePictures(pkgDir: string, pictures: DeclaredPictures, generate?: PictureGenerator, plateId?: string): Promise<PicturePass> {
  const pass: PicturePass = { ready: {}, generated: [], reused: [], missing: [] };
  for (const item of pictures.items) {
    const request = requestFor(pictures, item, plateId);
    const cached = readCachedPicture(pkgDir, request);
    if (cached) {
      pass.ready[item.id] = cached;
      pass.reused.push(item.id);
      continue;
    }
    const prompt = composePicturePrompt(pictures.style, item.prompt, request.role ?? "object", item.words);
    if (!generate) {
      pass.missing.push({ id: item.id, fingerprint: pictureFingerprint(request), prompt, aspect: item.aspect });
      continue;
    }
    const made = await generate({ prompt, aspect: item.aspect, tool: request.tool });
    const record = storePicture(pkgDir, request, made.png, { seconds: made.seconds });
    pass.ready[item.id] = { file: pictureFiles(record.fingerprint).png, record };
    pass.generated.push(item.id);
  }
  return pass;
}

/** The scene raster source of a ready picture, with its src made repo-relative under the package's repo path. */
export function rasterSourceOf(packageRepoPath: string, ready: { file: string; record: PictureRecord }): RasterSource {
  return { src: `${packageRepoPath}/${ready.file}`, width: ready.record.width, height: ready.record.height, sha256: ready.record.sha256 };
}

/**
 * Resolves every declared picture to its pinned, cached file for a design build, without making any request:
 * a picture with no cached image, an unpinned one or one whose cached image is not the pinned one is an error
 * that says exactly what to do. `packageRepoPath` is the package as the scene names it ("videos/<slug>").
 */
export function resolvePinnedPictures(pkgDir: string, pictures: DeclaredPictures, packageRepoPath: string): { sources: Record<string, RasterSource>; errors: string[] } {
  const sources: Record<string, RasterSource> = {};
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const item of pictures.items) {
    if (seen.has(item.id)) {
      errors.push(`picture "${item.id}" is declared twice`);
      continue;
    }
    seen.add(item.id);
    const request = requestFor(pictures, item);
    const fingerprint = pictureFingerprint(request);
    const cached = readCachedPicture(pkgDir, request);
    if (!cached) {
      errors.push(`picture "${item.id}" has no image for its current prompt yet (fingerprint ${fingerprint}): make it and store it with \`aideos pictures add ${path.basename(packageRepoPath)} ${item.id} <file.png> --seconds <s>\`, then pin its sha256 in design.json`);
      continue;
    }
    if (!item.sha256) {
      errors.push(`picture "${item.id}" is not approved yet: look at ${packageRepoPath}/${cached.file} and pin it with "sha256": "${cached.record.sha256}"`);
      continue;
    }
    if (item.sha256 !== cached.record.sha256) {
      errors.push(`picture "${item.id}" is pinned to ${item.sha256} but its prompt now gives ${cached.record.sha256} (${packageRepoPath}/${cached.file}); look at it and pin the new sha256, or restore the approved prompt`);
      continue;
    }
    sources[item.id] = rasterSourceOf(packageRepoPath, cached);
  }
  return { sources, errors };
}
