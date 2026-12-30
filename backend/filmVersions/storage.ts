/**
 * File Description: Cross-platform file cloning, deduplication, free-space checks, and real disk usage accounting for Saved Versions.
 * Uses copy-on-write cloning (COPYFILE_FICLONE_FORCE) on macOS APFS and Linux Btrfs/XFS so unchanged audio and artwork take zero extra data blocks.
 * Falls back cleanly on Linux ext4 (where reflink returns ENOTSUP) to a per-film content-addressed blobs/ pool, keeping real disk usage just as low without ever risking in-place mutation of saved files.
 * Inputs and outputs: source/target file paths, version records and optional injected FS ops -> stored file entries, real byte totals, or DiskFullError.
 * Used by: backend/filmVersions/store.ts, backend/filmVersions/store.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSyncBounded } from "../proc";
import type { FilmVersionsDiskUsage, VersionFileStorage } from "./types";

/** Leave at least 256 MB free on disk so saving or restoring a version never fills the drive. */
const MIN_DISK_HEADROOM_BYTES = 256 * 1024 * 1024;

/** Binary/media files at or above this size use CoW cloning or the SHA-256 blobs/ dedup pool. */
const BLOB_THRESHOLD_BYTES = 64 * 1024;

/** Non-dot folder inside videos/<slug>/versions/ so the native preview engine can read deduplicated blobs directly. */
export const BLOBS_DIR_NAME = "blobs";

/** Metadata stored in meta.json for each file captured in a version. */
export interface StoredVersionFile {
  /** Package-relative path (POSIX slashes), e.g. "voiceover.wav" or "reel/script.md". */
  rel: string;
  size: number;
  sha256: string;
  storage: VersionFileStorage;
  /** File name inside versions/blobs/ when storage === "blob". */
  blobName?: string;
}

/** Injectable filesystem primitives for deterministic unit tests (Linux ENOTSUP fallback, disk full, mid-restore errors). */
export interface StorageDeps {
  /** Override for CoW clone (defaults to fs.copyFileSync with COPYFILE_FICLONE_FORCE). */
  cloneFileForce?: (src: string, dst: string) => void;
  /** Override for copying a stored version file back to disk during restore (defaults to fs.copyFileSync with COPYFILE_FICLONE). */
  copyOutFile?: (src: string, tmpDst: string, rel: string) => void;
  /** Override for free-space check (defaults to fs.statfsSync). */
  freeBytesOf?: (dir: string) => number | null;
  /** Minimum bytes that must stay free after the operation (defaults to MIN_DISK_HEADROOM_BYTES). */
  headroomBytes?: number;
}

/** Typed error thrown when the disk does not have enough free space to save or restore safely. */
export class DiskFullError extends Error {
  readonly status = 507 as const;
  readonly code = "disk_full" as const;
  readonly freeBytes: number | null;
  readonly neededBytes: number;

  constructor(action: "save" | "restore", neededBytes: number, freeBytes: number | null) {
    const verb = action === "restore" ? "go back to an older version" : "save a version";
    super(`Not enough space on this computer to ${verb}. Free up space and try again. Your current film was not changed.`);
    this.name = "DiskFullError";
    this.freeBytes = freeBytes;
    this.neededBytes = neededBytes;
  }
}

/** True when an OS error code indicates the filesystem does not support CoW reflinks (e.g. Linux ext4). */
function isCloneUnsupported(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "EINVAL" || code === "EXDEV" || code === "ENOSYS";
}

/** True when an OS error code indicates the drive ran out of space or quota. */
export function isDiskFullOsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOSPC" || code === "EDQUOT";
}

/** Bounded LRU cache of file SHA-256 digests keyed by resolved path and validated by size + mtimeMs. */
const FILE_HASH_CACHE = new Map<string, { size: number; mtimeMs: number; sha256: string }>();
const MAX_FILE_HASH_CACHE = 512;

/** Streams a file's SHA-256 hex digest without holding large audio/video files whole in RAM; cached by path, size and mtime unless `bypassCache` is true. */
export function sha256FileStream(filePath: string, options: { bypassCache?: boolean } = {}): string {
  const resolved = path.resolve(filePath);
  const stat = fs.statSync(resolved);
  if (!options.bypassCache) {
    const hit = FILE_HASH_CACHE.get(resolved);
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
      FILE_HASH_CACHE.delete(resolved);
      FILE_HASH_CACHE.set(resolved, hit);
      return hit.sha256;
    }
  }
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(resolved, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    for (let n = fs.readSync(fd, buf); n > 0; n = fs.readSync(fd, buf)) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  const sha256 = hash.digest("hex");
  FILE_HASH_CACHE.delete(resolved);
  FILE_HASH_CACHE.set(resolved, { size: stat.size, mtimeMs: stat.mtimeMs, sha256 });
  while (FILE_HASH_CACHE.size > MAX_FILE_HASH_CACHE) {
    FILE_HASH_CACHE.delete(FILE_HASH_CACHE.keys().next().value as string);
  }
  return sha256;
}

/** Reads available bytes for unprivileged users on the filesystem containing `dir`, or null when unsupported. */
function defaultFreeBytesOf(dir: string): number | null {
  try {
    const target = fs.existsSync(dir) ? dir : path.dirname(dir);
    const stat = fs.statfsSync(target);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

/** Refuses cleanly before writing if available disk space would drop below the headroom floor. */
export function assertDiskSpace(
  dir: string,
  estimatedNewBytes: number,
  action: "save" | "restore",
  deps: StorageDeps = {},
): number | null {
  const freeBytes = (deps.freeBytesOf ?? defaultFreeBytesOf)(dir);
  const headroom = deps.headroomBytes ?? MIN_DISK_HEADROOM_BYTES;
  const needed = Math.max(0, estimatedNewBytes) + headroom;
  if (freeBytes !== null && freeBytes < needed) {
    throw new DiskFullError(action, needed, freeBytes);
  }
  return freeBytes;
}

/**
 * Forces a copy-on-write clone without silently falling back to a byte copy.
 * On macOS under Node.js (libuv), COPYFILE_FICLONE_FORCE returns ENOSYS and COPYFILE_FICLONE
 * silently copies full blocks; `/bin/cp -c` invokes APFS `clonefile(2)` directly.
 */
function defaultCloneForce(src: string, dst: string): void {
  try {
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE_FORCE);
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (process.platform !== "darwin" || code !== "ENOSYS") throw error;
  }
  const res = spawnSyncBounded("/bin/cp", ["-c", src, dst], { encoding: "utf8", timeout: 10_000 });
  if (res.status === 0) return;
  fs.rmSync(dst, { force: true });
  const stderr = String(res.stderr ?? "");
  const err = new Error(stderr.trim() || `cp -c failed with status ${res.status}`) as NodeJS.ErrnoException;
  err.code = /no space left|disc quota|disk quota/i.test(stderr) ? "ENOSPC" : "ENOTSUP";
  throw err;
}

/**
 * Copies one source file into a staged version directory.
 * - Large files try COPYFILE_FICLONE_FORCE (or `/bin/cp -c` on macOS Node) for zero extra blocks on APFS/Btrfs/XFS.
 * - If cloning is unsupported (ext4), large files are stored once in versions/blobs/<sha256><ext> (read-only 0444).
 * - Small files clone when available, else copy directly into files/.
 */
export function storeFileInVersion(
  srcPath: string,
  rel: string,
  stagedFilesDir: string,
  blobsDir: string,
  deps: StorageDeps = {},
): StoredVersionFile {
  const stat = fs.statSync(srcPath);
  const size = stat.size;
  const sha256 = sha256FileStream(srcPath);
  const dstPath = path.join(stagedFilesDir, ...rel.split("/"));
  const cloneForce = deps.cloneFileForce ?? defaultCloneForce;

  if (size >= BLOB_THRESHOLD_BYTES) {
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    try {
      cloneForce(srcPath, dstPath);
      return { rel, size, sha256, storage: "clone" };
    } catch (error) {
      if (isDiskFullOsError(error)) throw new DiskFullError("save", size, (deps.freeBytesOf ?? defaultFreeBytesOf)(blobsDir));
      if (!isCloneUnsupported(error)) throw error;
    }

    // Fallback on filesystems without CoW cloning (e.g. Linux ext4): deduplicate into versions/blobs/.
    fs.mkdirSync(blobsDir, { recursive: true });
    const ext = path.extname(rel).toLowerCase().replace(/[^a-z0-9.]/g, "") || ".bin";
    const blobName = `${sha256}${ext}`;
    const blobPath = path.join(blobsDir, blobName);
    if (!fs.existsSync(blobPath)) {
      const tmp = path.join(blobsDir, `.${blobName}.${process.pid}.${Date.now().toString(36)}.tmp`);
      try {
        fs.copyFileSync(srcPath, tmp);
        try {
          fs.chmodSync(tmp, 0o444);
        } catch {
          // Non-fatal on filesystems that ignore POSIX mode bits.
        }
        fs.renameSync(tmp, blobPath);
      } catch (error) {
        fs.rmSync(tmp, { force: true });
        if (isDiskFullOsError(error)) throw new DiskFullError("save", size, (deps.freeBytesOf ?? defaultFreeBytesOf)(blobsDir));
        throw error;
      }
    }
    return { rel, size, sha256, storage: "blob", blobName };
  }

  // Small text/JSON/SVG files: clone if available, else copy directly into files/.
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  try {
    cloneForce(srcPath, dstPath);
    return { rel, size, sha256, storage: "clone" };
  } catch (error) {
    if (isDiskFullOsError(error)) throw new DiskFullError("save", size, (deps.freeBytesOf ?? defaultFreeBytesOf)(stagedFilesDir));
    if (!isCloneUnsupported(error)) throw error;
  }
  try {
    fs.copyFileSync(srcPath, dstPath);
    return { rel, size, sha256, storage: "copy" };
  } catch (error) {
    if (isDiskFullOsError(error)) throw new DiskFullError("save", size, (deps.freeBytesOf ?? defaultFreeBytesOf)(stagedFilesDir));
    throw error;
  }
}

/** Resolves the absolute path on disk of a stored file inside a version. */
export function resolveStoredVersionFilePath(
  versionDir: string,
  blobsDir: string,
  entry: StoredVersionFile,
): string {
  if (entry.storage === "blob" && entry.blobName) {
    return path.join(blobsDir, entry.blobName);
  }
  return path.join(versionDir, "files", ...entry.rel.split("/"));
}

/** Atomically copies a stored version file back into the live package directory. */
export function restoreFileFromVersion(
  versionDir: string,
  blobsDir: string,
  entry: StoredVersionFile,
  destPath: string,
  deps: StorageDeps = {},
): void {
  const srcPath = resolveStoredVersionFilePath(versionDir, blobsDir, entry);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Saved version file is missing on disk: ${entry.rel}`);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmp = `${destPath}.restore-${process.pid}-${Date.now().toString(36)}.tmp`;
  try {
    if (deps.copyOutFile) {
      deps.copyOutFile(srcPath, tmp, entry.rel);
    } else {
      try {
        defaultCloneForce(srcPath, tmp);
      } catch (cloneErr) {
        if (!isCloneUnsupported(cloneErr)) throw cloneErr;
        fs.copyFileSync(srcPath, tmp);
      }
    }
    // Ensure restored working files are writable even when copied from a 0444 dedup blob.
    try {
      fs.chmodSync(tmp, 0o644);
    } catch {
      // Ignore chmod issues on restricted filesystems.
    }
    fs.renameSync(tmp, destPath);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    if (isDiskFullOsError(error)) throw new DiskFullError("restore", entry.size, (deps.freeBytesOf ?? defaultFreeBytesOf)(destPath));
    throw error;
  }
}

/** Removes any files in versions/blobs/ that no remaining version references. */
export function garbageCollectBlobs(blobsDir: string, referencedBlobNames: ReadonlySet<string>): void {
  if (!fs.existsSync(blobsDir)) return;
  for (const name of fs.readdirSync(blobsDir)) {
    if (name.startsWith(".")) continue;
    if (!referencedBlobNames.has(name)) {
      const target = path.join(blobsDir, name);
      try {
        fs.chmodSync(target, 0o644);
      } catch {
        // Ignore if already writable.
      }
      fs.rmSync(target, { force: true });
    }
  }
}

/** Removes any leftover .tmp-* staging folders created by interrupted saves. */
export function cleanupStaleStaging(versionsDir: string): void {
  if (!fs.existsSync(versionsDir)) return;
  for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(".tmp-")) {
      fs.rmSync(path.join(versionsDir, entry.name), { recursive: true, force: true });
    }
  }
}

/** Computes real unique disk bytes across a film's versions without double-counting CoW clones or dedup blobs. */
export function computeRealDiskUsage(
  pkgDir: string,
  versionsDir: string,
  versionRecords: ReadonlyArray<{
    id: string;
    files: readonly StoredVersionFile[];
    overheadBytes: number;
  }>,
  deps: StorageDeps = {},
): {
  perVersionRealBytes: Map<string, number>;
  perVersionLogicalBytes: Map<string, number>;
  disk: FilmVersionsDiskUsage;
} {
  // Collect SHA-256 digests of live files so APFS/reflink clones identical to the live working tree count as 0 extra data blocks.
  const liveHashes = new Set<string>();
  const seenLivePaths = new Set<string>();
  for (const rec of versionRecords) {
    for (const file of rec.files) {
      if (file.storage !== "clone" || seenLivePaths.has(file.rel)) continue;
      seenLivePaths.add(file.rel);
      const livePath = path.join(pkgDir, ...file.rel.split("/"));
      if (fs.existsSync(livePath) && fs.statSync(livePath).isFile()) {
        try {
          liveHashes.add(sha256FileStream(livePath));
        } catch {
          // Skip unreadable files.
        }
      }
    }
  }

  const countedSharedHashes = new Set<string>();
  const perVersionRealBytes = new Map<string, number>();
  const perVersionLogicalBytes = new Map<string, number>();
  let totalRealBytes = 0;
  let totalLogicalBytes = 0;
  let sawClone = false;
  let sawBlob = false;

  for (const rec of versionRecords) {
    let verReal = rec.overheadBytes;
    let verLogical = rec.overheadBytes;
    for (const file of rec.files) {
      verLogical += file.size;
      if (file.storage === "clone") {
        sawClone = true;
        // Identical to the live file -> shares blocks via CoW (0 extra data bytes).
        if (liveHashes.has(file.sha256)) continue;
        // Identical to another version already counted -> shares blocks via CoW.
        if (countedSharedHashes.has(file.sha256)) continue;
        countedSharedHashes.add(file.sha256);
        verReal += file.size;
      } else if (file.storage === "blob") {
        sawBlob = true;
        if (countedSharedHashes.has(file.sha256)) continue;
        countedSharedHashes.add(file.sha256);
        verReal += file.size;
      } else {
        verReal += file.size;
      }
    }
    perVersionRealBytes.set(rec.id, verReal);
    perVersionLogicalBytes.set(rec.id, verLogical);
    totalRealBytes += verReal;
    totalLogicalBytes += verLogical;
  }

  const storageMode: FilmVersionsDiskUsage["storageMode"] =
    sawClone && sawBlob ? "mixed" : sawBlob ? "blobs" : "clone";

  return {
    perVersionRealBytes,
    perVersionLogicalBytes,
    disk: {
      totalRealBytes,
      totalLogicalBytes,
      freeBytes: (deps.freeBytesOf ?? defaultFreeBytesOf)(versionsDir),
      storageMode,
    },
  };
}
