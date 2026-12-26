/**
 * File Description: The asset store of a film package. `addAsset` takes one user file (a video or an image) into `assets/<assetId>/` as a write-once original (byte for byte, never rewritten) beside its master, sound.wav, poster, contact sheet, 540p proxy and asset.json record; the same bytes are the same asset, so a repeat add is a no-op. Everything is built in a staging folder and published by one rename, so a refused or interrupted add leaves nothing behind. Limits (2 GB or 10 minutes per file, 10 GB per package) and free disk are checked first, and nothing the user owns is ever deleted: `retireAsset` only sets `retired: true` in the record.
 * Inputs and outputs: a package directory and a source file -> the asset record (and whether it was created now); a package -> its asset records; an asset id -> the retired record. Refuses with an AssetRefusal that names the reason. `updateAssetRecord` is the one locked way to change a stored record.
 * Used by: backend/assets/cli.ts (aideos assets add|list|retire), backend/assets/upload.ts (the studio route), backend/assets/rights.ts, backend/assets/tagging.ts, the intake tests.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import { frameTiming, probeFrameTimes, probeMedia, type MediaFacts } from "../media/probe";
import { buildImageMaster, buildVideoMaster, hostFilters, planVideoMaster, verifyVideoMaster, type HostFilters } from "./master";
import { AssetRefusal, ASSET_LIMITS, checkFileBytes, formatBytes, freeDiskBytes, type AssetLimits } from "./limits";
import { buildContactSheet, buildPoster, buildProxy } from "./previews";
import { ASSETS_DIR, assetFiles, assetIdFor, assetIdSchema, assetRecordSchema, IMAGE_EXTENSIONS, parseAssetRecord, VIDEO_EXTENSIONS, type AssetRecord } from "./schema";
import { buildSound, measureLoudness } from "./sound";

/** What the caller may set when adding an asset. Every field has a default for real use; tests and the studio pass their own. */
export interface AddAssetOptions {
  limits?: AssetLimits;
  /** Who added it: "cli", "studio" or an agent name. */
  addedBy?: string;
  /** The name to record for the original (the studio passes the uploaded file's name); defaults to the source file's own name. */
  originalName?: string;
  /** Move the source into the store instead of copying it (the studio's own temporary upload file). */
  consume?: boolean;
  /** The clock, for a deterministic record in tests. */
  now?: () => Date;
  /** Free bytes of the disk holding a directory (injected by tests). */
  freeBytes?: (dir: string) => number;
  /** The host's ffmpeg filters (injected by tests). */
  host?: HostFilters;
}

/** The outcome of adding one file. */
export interface AddAssetResult {
  record: AssetRecord;
  /** False when the same bytes were already in the package and nothing was written. */
  created: boolean;
}

/** Rough bytes the derived files of a video need per second of picture: a 1080p CRF 18 master, the proxy and 48 kHz stereo sound. */
const DERIVED_BYTES_PER_SECOND = 3_000_000 + 500_000 + 48_000 * 2 * 2;
/** Bytes any intake needs beyond its estimate: the sheet, the poster and container overhead. */
const DERIVED_FIXED_BYTES = 32 * 1024 * 1024;

/** The `assets/` folder of a package. */
export function assetsDir(pkg: string): string {
  return path.join(pkg, ASSETS_DIR);
}

// Sums the bytes of every file under a folder (zero when it does not exist). Symlinks are counted as the link, never followed.
function folderBytes(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? folderBytes(full) : fs.lstatSync(full).size;
  }
  return total;
}

/** The bytes all the files under a package's `assets/` folder hold, retired assets included (a retired asset's files stay). */
export function packageAssetBytes(pkg: string): number {
  return folderBytes(assetsDir(pkg));
}

/** The sha256 of a file, read as a stream so a 2 GB original never sits in memory and the event loop stays free. */
export async function hashFile(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

// Cleans a file name for the record: no control characters, at most 255 characters, never empty.
function recordName(name: string): string {
  const clean = path.basename(name.replace(/\\/g, "/")).replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(-255);
  return clean || "unnamed";
}

/** The lowercase extension of a file name when intake accepts it (a video or an image), else a refusal that lists the accepted ones. */
export function acceptedExtension(name: string): { extension: string; kind: "video" | "image" } {
  const extension = path.extname(name).slice(1).toLowerCase();
  if ((VIDEO_EXTENSIONS as readonly string[]).includes(extension)) return { extension, kind: "video" };
  if ((IMAGE_EXTENSIONS as readonly string[]).includes(extension)) return { extension, kind: "image" };
  throw new AssetRefusal("unsupported-type", `"${recordName(name)}" is not a video or image intake accepts (videos: ${VIDEO_EXTENSIONS.join(", ")}; images: ${IMAGE_EXTENSIONS.join(", ")})`);
}

// Reads a stored asset record by id, or null when the id is malformed or the asset's folder has no record.
export function readAsset(pkg: string, id: string): AssetRecord | null {
  if (!assetIdSchema.safeParse(id).success) return null;
  const file = path.join(pkg, assetFiles(id, "mp4", "video").record);
  if (!fs.existsSync(file)) return null;
  return parseAssetRecord(fs.readFileSync(file, "utf8"), file);
}

// Checks what the probe found against the file's name and decides which kind of asset it is; refuses audio-only, undecodable and mislabeled files.
function classify(facts: MediaFacts, kind: "video" | "image", extension: string, name: string, limits: AssetLimits): void {
  const imageContainer = /(^|,)(image2|[a-z0-9]+_pipe|gif)(,|$)/.test(facts.container.formatName);
  if (!facts.video) {
    if (facts.audio.length > 0) throw new AssetRefusal("audio-only", `"${name}" has sound but no picture; audio-only files are not supported yet`);
    throw new AssetRefusal("undecodable", `"${name}" has no video or image stream ffmpeg can read`);
  }
  if (kind === "video" && imageContainer) throw new AssetRefusal("unsupported-type", `"${name}" is named .${extension} but ffmpeg reads it as a still image (${facts.container.formatName})`);
  if (kind === "image" && !imageContainer && !["heic", "heif", "avif"].includes(extension)) {
    throw new AssetRefusal("unsupported-type", `"${name}" is named .${extension} but ffmpeg reads it as a video container (${facts.container.formatName})`);
  }
  if (kind === "video") {
    const seconds = Math.max(facts.container.durationSec, facts.video.durationSec ?? 0);
    if (seconds > limits.maxVideoSeconds) {
      throw new AssetRefusal("too-long", `"${name}" is ${Math.round(seconds)} seconds long; the limit is ${Math.round(limits.maxVideoSeconds / 60)} minutes per file`);
    }
  }
}

// Refuses an intake the package or the disk cannot hold, before any work is done.
function checkRoom(pkg: string, originalBytes: number, copyBytes: number, seconds: number, limits: AssetLimits, freeBytes: (dir: string) => number): void {
  const current = packageAssetBytes(pkg);
  if (current + originalBytes > limits.maxPackageBytes) {
    throw new AssetRefusal("package-full", `this film's assets hold ${formatBytes(current)}; adding ${formatBytes(originalBytes)} would pass the ${formatBytes(limits.maxPackageBytes)} limit per film`);
  }
  const needed = copyBytes + Math.ceil(seconds * DERIVED_BYTES_PER_SECOND) + DERIVED_FIXED_BYTES + limits.diskReserveBytes;
  const free = freeBytes(assetsDir(pkg));
  if (free < needed) {
    throw new AssetRefusal("disk-full", `not enough free disk: this needs about ${formatBytes(needed)} (including ${formatBytes(limits.diskReserveBytes)} kept free) and ${formatBytes(free)} is free`);
  }
}

// Whether a file sits under a folder (so a sum over that folder already counts it).
function isInside(dir: string, file: string): boolean {
  const relative = path.relative(path.resolve(dir), path.resolve(file));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

// Moves a file to a new path, falling back to copy then remove across disks (only used for the caller's own temporary upload).
function moveFile(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.rmSync(from, { force: true });
  }
}

/**
 * Adds one video or image to a film package as an asset. The original is stored byte for byte; the master, sound, poster, contact
 * sheet, proxy and record are built beside it in a staging folder and published together by one rename. The same bytes added
 * again change nothing. Throws an AssetRefusal (with a stable code) for a file or package that cannot take it.
 */
export async function addAsset(pkg: string, source: string, options: AddAssetOptions = {}): Promise<AddAssetResult> {
  const limits = options.limits ?? ASSET_LIMITS;
  const freeBytes = options.freeBytes ?? freeDiskBytes;
  const now = options.now ?? (() => new Date());
  if (!fs.existsSync(pkg) || !fs.statSync(pkg).isDirectory()) throw new AssetRefusal("bad-package", `the film package ${pkg} does not exist`);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(source);
  } catch {
    throw new AssetRefusal("missing", `there is no file at ${source}`);
  }
  const name = recordName(options.originalName ?? source);
  if (!stats.isFile()) throw new AssetRefusal("not-a-file", `${name} is not a regular file`);
  if (stats.size === 0) throw new AssetRefusal("empty", `${name} is empty`);
  checkFileBytes(stats.size, limits);
  const { extension, kind } = acceptedExtension(name);

  const sha256 = await hashFile(source);
  const id = assetIdFor(sha256);
  const finalDir = path.join(pkg, assetFiles(id, extension, kind).folder);
  const stored = readAsset(pkg, id);
  if (stored) {
    if (stored.sha256 !== sha256) throw new AssetRefusal("conflict", `asset ${id} already holds a different file (sha256 ${stored.sha256})`);
    return { record: stored, created: false };
  }
  if (fs.existsSync(finalDir)) throw new AssetRefusal("conflict", `${path.relative(pkg, finalDir)} exists without a readable asset.json; look at it before adding this file again`);

  let facts: MediaFacts;
  try {
    facts = probeMedia(source);
  } catch (error) {
    throw new AssetRefusal("undecodable", `ffmpeg cannot read ${name}: ${error instanceof Error ? error.message.replace(/^ffprobe could not read [^:]*: /, "") : String(error)}`);
  }
  classify(facts, kind, extension, name, limits);
  const video = facts.video as NonNullable<MediaFacts["video"]>;
  const seconds = kind === "video" ? Math.max(facts.container.durationSec, video.durationSec ?? 0) : 0;
  const inFlight = options.consume === true && isInside(assetsDir(pkg), source);
  checkRoom(pkg, inFlight ? 0 : stats.size, options.consume ? 0 : stats.size, seconds, limits, freeBytes);
  const plan = kind === "video" ? planVideoMaster(video, limits, options.host ?? hostFilters()) : null;

  const root = assetsDir(pkg);
  fs.mkdirSync(root, { recursive: true });
  const staging = fs.mkdtempSync(path.join(root, ".incoming-"));
  try {
    const names = assetFiles(id, extension, kind);
    const at = (relative: string) => path.join(staging, path.basename(relative));
    if (options.consume) moveFile(source, at(names.original));
    else fs.copyFileSync(source, at(names.original), fs.constants.COPYFILE_EXCL);
    if (fs.statSync(at(names.original)).size !== stats.size) throw new AssetRefusal("interrupted", `${name} changed while it was being added; add it again`);

    let master: AssetRecord["master"];
    let audio: AssetRecord["audio"] = { present: false, channels: 0, lufs: null, speech: null };
    let variableFrameRate = false;
    if (plan) {
      await buildVideoMaster(at(names.original), at(names.master), video, plan);
      const verified = verifyVideoMaster(at(names.master), plan, limits.maxMasterEdge);
      variableFrameRate = frameTiming(probeFrameTimes(at(names.original))).variableFrameRate;
      master = { sha256: await hashFile(at(names.master)), bytes: fs.statSync(at(names.master)).size, width: verified.width, height: verified.height, frames: verified.frames, fps: verified.fps, durationSec: verified.durationSec };
      const track = facts.audio[0];
      if (track) {
        await buildSound(at(names.original), at(names.sound), track, video.startSec);
        audio = { present: true, channels: Math.min(2, Math.max(1, track.channels)), lufs: await measureLoudness(at(names.sound)), speech: null };
      }
      await buildPoster(at(names.master), at(names.poster), verified.durationSec, true);
      await buildContactSheet(at(names.master), at(names.sheet), verified.durationSec, true);
      await buildProxy(at(names.master), at(names.proxy));
    } else {
      const made = await buildImageMaster(at(names.original), at(names.master), video.hasAlpha, video.width, video.height, limits);
      master = { sha256: await hashFile(at(names.master)), bytes: fs.statSync(at(names.master)).size, width: made.width, height: made.height, frames: 1, fps: 0, durationSec: 0 };
      await buildPoster(at(names.master), at(names.poster), 0, false);
      await buildContactSheet(at(names.master), at(names.sheet), 0, false);
    }

    const record = assetRecordSchema.parse({
      schema: "aideos.asset/1",
      id,
      sha256,
      originalName: name,
      extension,
      bytes: stats.size,
      kind,
      addedAt: now().toISOString(),
      addedBy: options.addedBy ?? "cli",
      retired: false,
      source: {
        container: facts.container.formatName,
        codec: video.codec,
        width: video.width,
        height: video.height,
        sar: video.sar,
        rotation: video.rotation ?? 0,
        pixFmt: video.pixFmt,
        hdr: video.hdr,
        durationSec: kind === "video" ? seconds : 0,
        fps: kind === "video" ? video.fps : 0,
        variableFrameRate,
      },
      master,
      audio,
      cuts: [],
      segments: [],
      tags: [],
      rights: { class: "unknown" },
    });
    fs.writeFileSync(at(names.record), `${JSON.stringify(record, null, 2)}\n`);
    // The staging folder lives under assets/, so this sum already counts the files just built.
    if (packageAssetBytes(pkg) > limits.maxPackageBytes) {
      throw new AssetRefusal("package-full", `this film's assets already pass the ${formatBytes(limits.maxPackageBytes)} limit per film`);
    }
    try {
      fs.renameSync(staging, finalDir);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      const raced = readAsset(pkg, id);
      if (raced && raced.sha256 === sha256) return { record: raced, created: false };
      throw new AssetRefusal("conflict", `asset ${id} appeared while this file was being added and is not the same file`);
    }
    return { record, created: true };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** Lists a package's assets (retired ones only when asked), oldest first, with a line for every folder whose record cannot be read. */
export function listAssets(pkg: string, options: { includeRetired?: boolean } = {}): { assets: AssetRecord[]; problems: string[] } {
  const root = assetsDir(pkg);
  const assets: AssetRecord[] = [];
  const problems: string[] = [];
  const names = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")) : [];
  for (const entry of names) {
    try {
      const record = readAsset(pkg, entry.name);
      if (!record) problems.push(`${ASSETS_DIR}/${entry.name} has no asset.json`);
      else if (options.includeRetired || !record.retired) assets.push(record);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  assets.sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id));
  return { assets, problems };
}

// Sleeps this thread for a few milliseconds (a short wait for a record lock another writer holds).
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Changes one asset's record under its own lock: reads the record fresh, hands it to `change`, and writes the result by a
 * temporary file and one rename, so a reader never sees half a record and two writers (tagging, rights, retire) never drop each
 * other's fields. `change` returns the next record, or null to leave it as it is. Throws `unknown-asset` for an id the package does not hold.
 */
export function updateAssetRecord(pkg: string, id: string, change: (record: AssetRecord) => AssetRecord | null): AssetRecord {
  if (!readAsset(pkg, id)) throw new AssetRefusal("unknown-asset", `this film has no asset ${id}`);
  const lockTarget = path.join(pkg, assetFiles(id, "mp4", "video").record);
  const lockfilePath = path.join(path.dirname(lockTarget), ".record.lock");
  let release: (() => void) | null = null;
  for (let attempt = 0; release === null; attempt += 1) {
    try {
      release = lockfile.lockSync(lockTarget, { realpath: false, lockfilePath, stale: 10_000 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED") throw error;
      if (attempt >= 100) throw new AssetRefusal("busy", `another command is changing asset ${id} right now; try again in a moment`);
      pause(20);
    }
  }
  try {
    const record = readAsset(pkg, id);
    if (!record) throw new AssetRefusal("unknown-asset", `this film has no asset ${id}`);
    const changed = change(record);
    if (changed === null) return record;
    const next = assetRecordSchema.parse(changed);
    const file = path.join(pkg, assetFiles(id, record.extension, record.kind).record);
    const temp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`);
    fs.renameSync(temp, file);
    return next;
  } finally {
    release();
  }
}

/** Marks an asset retired (out of use). Its files stay where they are; asking again changes nothing. Throws `unknown-asset` for an id the package does not hold. */
export function retireAsset(pkg: string, id: string, now: () => Date = () => new Date()): AssetRecord {
  return updateAssetRecord(pkg, id, (record) => (record.retired ? null : { ...record, retired: true, retiredAt: now().toISOString() }));
}
