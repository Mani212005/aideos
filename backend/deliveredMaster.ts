/**
 * File Description: Publishes completed MP4s to the local title library with immutable masters, revisions and evidence.
 * Inputs and outputs: A film identity and a private completed render -> a title-tagged MP4 and its delivery receipt.
 * Used by: backend/renderJob.ts for owner-facing final exports and backend/review/review.ts for slug lookup.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { rightsManifestPath } from "./assets/rightsOutputs";
import { environment } from "./env";
import { describeVideo } from "./pipeline/render";
import type { DeliveryReceipt, ProductionFormat, RenderedOutput } from "./pipeline/types";
import { RENDER_RESERVE_BYTES } from "./renderProcess";
import { sha256Hex } from "./sha256";

const run = promisify(execFile);
const MAX_TITLE_BYTES = 100; // Leaves room for a title collision suffix, the vertical suffix and a full revision digest.
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\s*\.|$)/i;
const UNSUPPORTED_LINK = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"]);

interface TitleClaim {
  filmId: string;
  title: string;
  directory: string;
}

// Resolves the one local title library, which AIDEOS_DELIVERY_DIR may move to another volume or an isolated workspace.
export function deliveryRoot(): string {
  return path.resolve(environment.AIDEOS_DELIVERY_DIR || path.join(homedir(), "Movies", "AIDeos"));
}

// Keeps the exact title in metadata and makes a display name that can travel between filesystems.
function titleStem(title: string): string {
  const cleaned = title.normalize("NFC").replace(/[<>:"/\\|?*]|\p{C}/gu, "-")
    .replace(/\s+/gu, " ").trim().replace(/^[. ]+|[. ]+$/g, "");
  const portable = cleaned && !DEVICE_NAME.test(cleaned.normalize("NFKC")) ? cleaned : `Film ${cleaned}`.trim();
  let stem = "";
  for (const char of portable) {
    if (Buffer.byteLength(stem + char) > MAX_TITLE_BYTES) break;
    stem += char;
  }
  return stem.replace(/[. ]+$/g, "");
}

// Recognizes equivalent spellings even on hosts whose filesystem allows both entries.
function portableKey(name: string): string {
  return name.normalize("NFKD").toUpperCase().toLowerCase().normalize("NFKD")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/[. ]+$/g, "");
}


// Names the evidence directory for this exact title and source film.
function filmEvidence(root: string, filmId: string, title: string): string {
  return path.join(root, ".aideos", "evidence", sha256Hex(JSON.stringify([filmId, title])));
}

// Makes a directory without accepting a symlink or replacing an existing filesystem entry.
function ensureDirectory(dir: string): void {
  try {
    fs.mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Delivery requires a directory at ${dir}`);
}

// Finds an existing portable spelling without assuming a case-insensitive filesystem.
function matchingEntry(dir: string, name: string): string | undefined {
  const key = portableKey(name);
  const matches = fs.readdirSync(dir).filter((entry) => portableKey(entry) === key);
  if (matches.length > 1) throw new Error(`Multiple delivery entries match ${path.join(dir, name)}`);
  return matches[0];
}

// Publishes an already complete file without replacing the target, even if another process wins the race.
function linkIfAbsent(source: string, target: string): boolean {
  try {
    fs.linkSync(source, target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return false;
    if (code && UNSUPPORTED_LINK.has(code)) {
      throw new Error(
        `DELIVERY_VOLUME_UNSUPPORTED: the title library at ${deliveryRoot()} cannot publish ${target} without risking a replace, ` +
        `because its volume refused a hard link (${code}). Existing files and title reservations were left unchanged. ` +
        "Set AIDEOS_DELIVERY_DIR to a folder on a local volume that supports hard links (for example ext4, btrfs or APFS) and export again.",
        { cause: error },
      );
    }
    throw error;
  }
}

// Reads a completed title reservation, or returns null when no publisher claimed that name.
function readClaim(file: string): TitleClaim | null {
  let descriptor: number;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
  try {
    if (!fs.fstatSync(descriptor).isFile()) throw new Error(`Title reservation is not a regular file: ${file}`);
    return JSON.parse(fs.readFileSync(descriptor, "utf8")) as TitleClaim;
  } finally {
    fs.closeSync(descriptor);
  }
}

// Reserves a title's directory by its portable name before any process creates the visible directory.
function claimTitle(root: string, claims: string, stage: string, filmId: string, title: string): string {
  const stem = titleStem(title);
  const identity = sha256Hex(JSON.stringify([filmId, title]));
  const candidate = path.join(stage, "title.json");
  const choices = [stem, `${stem} (${identity.slice(0, 12)})`, `${stem} (${identity})`]
    .map((directory) => ({ directory, reservation: path.join(claims, `${sha256Hex(portableKey(directory))}.json`) }));
  const reserved = choices.find(({ directory, reservation }) => {
    const claim = readClaim(reservation);
    return claim?.filmId === filmId && claim.title === title && claim.directory === directory;
  });
  for (const { directory, reservation } of reserved ? [reserved] : choices) {
    if (!matchingEntry(root, directory)) {
      fs.writeFileSync(candidate, JSON.stringify({ filmId, title, directory } satisfies TitleClaim) + "\n");
      linkIfAbsent(candidate, reservation);
      // Unlink the scratch name before writing another candidate: the linked reservation is permanent.
      fs.unlinkSync(candidate);
    }
    const claim = readClaim(reservation);
    if (claim?.filmId !== filmId || claim.title !== title || claim.directory !== directory) continue;
    const existing = matchingEntry(root, directory);
    if (existing && existing.normalize("NFC") !== directory) {
      throw new Error(`Delivery directory spelling conflicts with ${path.join(root, existing)}`);
    }
    const owned = path.join(root, directory);
    ensureDirectory(owned);
    return owned;
  }
  throw new Error(`A delivery directory could not be reserved for ${JSON.stringify(title)} in ${root}`);
}

// Creates the title library when it is missing and explains a root that delivery cannot use, before any render depends on it.
export function prepareDeliveryRoot(): string {
  const root = deliveryRoot();
  fs.mkdirSync(path.dirname(root), { recursive: true });
  const entry = fs.lstatSync(root, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink()) {
    const real = fs.realpathSync(root, { encoding: "utf8" });
    throw new Error(
      `DELIVERY_ROOT_SYMLINK: the title library ${root} is a symbolic link to ${real}. Delivery does not follow symbolic links, so nothing was written. ` +
      `Set AIDEOS_DELIVERY_DIR=${real} to use the real folder and export again.`,
    );
  }
  if (entry && !entry.isDirectory()) {
    throw new Error(`DELIVERY_ROOT_NOT_DIRECTORY: the title library ${root} exists but is not a folder. Move it or set AIDEOS_DELIVERY_DIR to another folder and export again.`);
  }
  ensureDirectory(root);
  return root;
}

// Reads a regular MP4 in chunks and refuses symlinks and special files.
export async function fileDigest(file: string, signal?: AbortSignal): Promise<string> {
  const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`Delivery target is not a regular file: ${file}`);
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false, signal })) hash.update(chunk);
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

// Hashes a regular file the same way as fileDigest, for the synchronous lookups of review and receipts.
export function fileDigestSync(file: string): string {
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (!fs.fstatSync(descriptor).isFile()) throw new Error(`Delivery target is not a regular file: ${file}`);
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(1 << 20);
    for (let read = fs.readSync(descriptor, chunk, 0, chunk.length, null); read > 0; read = fs.readSync(descriptor, chunk, 0, chunk.length, null)) {
      hash.update(chunk.subarray(0, read));
    }
    return hash.digest("hex");
  } finally {
    fs.closeSync(descriptor);
  }
}

// Reuses a cached delivery only while its master still matches the checksum and the receipt still exists.
export async function hasDeliveredMaster(output: RenderedOutput): Promise<boolean> {
  const receipt = output.delivery;
  if (!receipt || receipt.path !== output.path || !fs.lstatSync(receipt.evidencePath, { throwIfNoEntry: false })?.isFile()) return false;
  try {
    return await fileDigest(receipt.path) === receipt.sha256;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

// Installs the complete master, or tests whether an existing entry is the identical delivery.
async function installMaster(source: string, target: string, sha256: string, signal: AbortSignal): Promise<string | null> {
  signal.throwIfAborted();
  const existing = matchingEntry(path.dirname(target), path.basename(target));
  if (!existing && linkIfAbsent(source, target)) return target;
  const file = existing ? path.join(path.dirname(target), existing) : target;
  return fs.lstatSync(file).isFile() && await fileDigest(file, signal) === sha256 ? file : null;
}

// Stores a proof or receipt once, with a staging file so a crash cannot leave a half-written record.
function keepRecord(stage: string, dir: string, name: string, contents: string | Buffer): void {
  const pending = path.join(stage, name);
  const target = path.join(dir, name);
  fs.writeFileSync(pending, contents, { flag: "wx" });
  if (!linkIfAbsent(pending, target) && !fs.lstatSync(target).isFile()) {
    throw new Error(`Delivery evidence path is occupied: ${target}`);
  }
}

// Builds the first or revision filename, using the same title stem for both formats.
function deliveredFilename(stem: string, format: ProductionFormat, hash?: string): string {
  return `${stem}${format === "reel" ? " - Vertical" : ""}${hash ? ` - ${hash}` : ""}.mp4`;
}

// Publishes a probed render with its exact title in the MP4, and retains its render and mastering evidence.
export async function deliverMaster(
  filmId: string,
  title: string,
  source: string,
  format: ProductionFormat,
  signal: AbortSignal,
): Promise<RenderedOutput & { delivery: DeliveryReceipt }> {
  if (typeof title !== "string" || !title.trim() || title.includes("\0") || /\p{Surrogate}/u.test(title)) {
    throw new Error("Delivery requires a valid film title");
  }
  const root = prepareDeliveryRoot();
  const state = path.join(root, ".aideos");
  ensureDirectory(state);
  const claims = path.join(state, "titles");
  ensureDirectory(claims);
  const proofs = path.join(state, "evidence");
  ensureDirectory(proofs);
  const space = fs.statfsSync(state, { bigint: true });
  if (space.bavail * space.bsize < BigInt(RENDER_RESERVE_BYTES) + BigInt(fs.statSync(source).size)) {
    throw new Error(`RENDER_DISK_LOW: insufficient free space to deliver the MP4 and keep the 3 GiB reserve under ${root}`);
  }

  const stage = fs.mkdtempSync(path.join(state, ".delivery-"));
  try {
    const mp4 = path.join(stage, "master.mp4");
    await run("ffmpeg", ["-v", "error", "-nostdin", "-n", "-i", source, "-map", "0", "-c", "copy",
      "-metadata", `title=${title}`, "-fflags", "+bitexact", "-movflags", "+faststart", mp4],
    { signal, timeout: 300_000 });
    const facts = describeVideo(format, mp4);
    if (!facts.width || !facts.height || !Number.isFinite(facts.durationSec) || facts.durationSec <= 0) {
      throw new Error("Delivery candidate has no playable video stream");
    }
    const sha256 = await fileDigest(mp4, signal);
    signal.throwIfAborted();
    const dir = claimTitle(root, claims, stage, filmId, title);
    const stem = path.basename(dir);
    const filmProofs = filmEvidence(root, filmId, title);
    ensureDirectory(filmProofs);
    const formatProofs = path.join(filmProofs, format);
    ensureDirectory(formatProofs);
    const evidenceDir = path.join(formatProofs, sha256);
    ensureDirectory(evidenceDir);
    let target = await installMaster(mp4, path.join(dir, deliveredFilename(stem, format)), sha256, signal);
    if (!target) {
      const versions = path.join(dir, matchingEntry(dir, "Versions") ?? "Versions");
      ensureDirectory(versions);
      const revision = path.join(versions, deliveredFilename(stem, format, sha256));
      target = await installMaster(mp4, revision, sha256, signal);
      if (!target) throw new Error(`Delivery revision path is occupied: ${revision}`);
    }

    const relativePath = path.relative(root, target);
    const render = JSON.parse(fs.readFileSync(`${source}.render.json`, "utf8")) as Record<string, unknown>;
    keepRecord(stage, evidenceDir, "render.json", JSON.stringify({ ...render, output: { ...facts, path: relativePath } }, null, 2) + "\n");
    for (const [name, proof] of [["mastering.json", `${source}.master.json`], ["rights.json", rightsManifestPath(source)]]) {
      if (fs.existsSync(proof)) keepRecord(stage, evidenceDir, name, fs.readFileSync(proof));
    }
    const evidencePath = path.join(evidenceDir, "receipt.json");
    const receipt: DeliveryReceipt = { title, path: target, sha256, durationSec: facts.durationSec, evidencePath };
    keepRecord(stage, evidenceDir, "receipt.json", JSON.stringify({
      schema: "aideos.delivery/1", filmId, title, format, sha256, durationSec: facts.durationSec,
      sizeBytes: facts.sizeBytes, relativePath,
    }, null, 2) + "\n");
    const deliveredAt = new Date();
    fs.utimesSync(evidencePath, deliveredAt, deliveredAt);
    return { ...facts, path: target, delivery: receipt };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// Newest first. These are candidates for display only until the bytes have been checked.
export function* deliveryCandidates(filmId: string, title: string, format: ProductionFormat) {
  const root = deliveryRoot();
  const proofs = path.join(filmEvidence(root, filmId, title), format);
  if (!fs.existsSync(proofs)) return;
  const candidates = fs.readdirSync(proofs)
    .filter((sha256) => /^[a-f0-9]{64}$/.test(sha256))
    .map((sha256) => path.join(proofs, sha256, "receipt.json"))
    .map((receipt) => ({ receipt, modified: fs.statSync(receipt, { throwIfNoEntry: false })?.mtimeMs }))
    .filter((entry) => entry.modified !== undefined)
    .sort((a, b) => b.modified! - a.modified!);
  for (const { receipt, modified } of candidates) {
    const record = JSON.parse(fs.readFileSync(receipt, "utf8")) as { relativePath?: string; sha256?: string };
    // A receipt names the exact bytes it delivered: it only counts while the file at its path still hashes to them.
    if (typeof record.relativePath !== "string" || record.sha256 !== path.basename(path.dirname(receipt))) continue;
    const target = path.resolve(root, record.relativePath);
    if (!target.startsWith(root + path.sep) || !fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) continue;
    yield { path: target, deliveredAtMs: modified!, sha256: record.sha256 };
  }
}

// Finds the most recently delivered master for a slug review whose bytes still match its receipt, with the time of that delivery.
export function latestDeliveredMaster(filmId: string, title: string, format: ProductionFormat): { path: string; deliveredAtMs: number } | null {
  for (const candidate of deliveryCandidates(filmId, title, format)) {
    if (fileDigestSync(candidate.path) === candidate.sha256)
      return { path: candidate.path, deliveredAtMs: candidate.deliveredAtMs };
  }
  return null;
}
