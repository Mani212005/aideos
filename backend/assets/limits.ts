/**
 * File Description: The intake limits of user assets and the refusal error every intake step throws. A file over 2 GB or 10 minutes, a package over 10 GB, or a disk without room for the work is refused with a stable code and a plain reason; nothing is ever deleted to make room.
 * Inputs and outputs: a number of bytes or seconds -> a refusal (AssetRefusal) or nothing; the free bytes of a directory's disk.
 * Used by: backend/assets/store.ts, backend/assets/upload.ts, backend/assets/cli.ts, backend/studioRequest.ts, the intake tests.
 */

import fs from "node:fs";

const GIB = 1024 ** 3;

/** The size, length and disk limits of intake. A caller (a test, a studio setting) may pass its own. */
export interface AssetLimits {
  /** The largest original, in bytes. */
  maxFileBytes: number;
  /** The longest video, in seconds. */
  maxVideoSeconds: number;
  /** The most bytes all the files of one package's `assets/` folder may hold, retired assets included. */
  maxPackageBytes: number;
  /** Free disk left after an intake finishes, in bytes. */
  diskReserveBytes: number;
  /** The longest edge of a video master, in pixels. */
  maxMasterEdge: number;
  /** The longest edge of an image master, in pixels. */
  maxImageEdge: number;
}

/** The limits of the first version of user assets: 2 GB or 10 minutes per file, 10 GB per package, 1 GiB of disk left free. */
export const ASSET_LIMITS: AssetLimits = {
  maxFileBytes: 2 * GIB,
  maxVideoSeconds: 10 * 60,
  maxPackageBytes: 10 * GIB,
  diskReserveBytes: 1 * GIB,
  maxMasterEdge: 1920,
  maxImageEdge: 4096,
};

/** The most bytes the studio route reads from one asset upload: the per-file limit plus a little slack for the request's own framing. */
export const ASSET_UPLOAD_BODY_LIMIT_BYTES = ASSET_LIMITS.maxFileBytes + 1024 * 1024;

/** Why an intake step said no. Each code is stable, so the CLI, the studio and the tests tell the reasons apart. */
export type AssetRefusalCode =
  | "missing"
  | "not-a-file"
  | "empty"
  | "too-large"
  | "too-long"
  | "package-full"
  | "disk-full"
  | "unsupported-type"
  | "undecodable"
  | "audio-only"
 
  | "bad-rotation"
  | "no-zscale"
  | "master-invalid"
  | "conflict"
  | "unknown-asset"
  | "bad-package"
  | "interrupted"
  | "bad-rights"
  | "rights-log-damaged"
  | "busy";

/** A refusal of intake: the file or the package cannot take this asset, for the reason in the message. */
export class AssetRefusal extends Error {
  readonly code: AssetRefusalCode;

  /** Builds a refusal with its stable code and a message a person can act on. */
  constructor(code: AssetRefusalCode, reason: string) {
    super(reason);
    this.name = "AssetRefusal";
    this.code = code;
  }
}

/** Formats a byte count for a refusal message ("2.0 GB", "512 MB"). */
export function formatBytes(bytes: number): string {
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(0, Math.round(bytes / 1024))} KB`;
}

/** Free bytes on the disk that holds `dir` (the nearest existing parent when `dir` does not exist yet). */
export function freeDiskBytes(dir: string): number {
  let at = dir;
  while (!fs.existsSync(at)) {
    const parent = at.slice(0, Math.max(at.lastIndexOf("/"), at.lastIndexOf("\\")));
    if (!parent || parent === at) break;
    at = parent;
  }
  const stats = fs.statfsSync(at);
  return Number(stats.bavail) * Number(stats.bsize);
}

/** Refuses a size over the per-file cap, naming both sizes. */
export function checkFileBytes(bytes: number, limits: AssetLimits): void {
  if (bytes > limits.maxFileBytes) {
    throw new AssetRefusal("too-large", `the file is ${formatBytes(bytes)}; the limit is ${formatBytes(limits.maxFileBytes)} per file`);
  }
}
