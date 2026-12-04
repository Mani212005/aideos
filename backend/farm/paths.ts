/**
 * File Description: Resolves the farm's queue, store and logs under the farm root, and cache and attempts under a host-local root.
 * Inputs and outputs: optional farm and host root directories -> the absolute paths of the farm's parts.
 * Used by: scripts/farm.ts and backend/farm/loadTest.ts.
 */

import { environment } from "../env";

import os from "node:os";
import path from "node:path";

export interface FarmPaths {
  root: string;
  queueFile: string;
  storeDir: string;
  cacheDir: string;
  /** The temp root for the workers on this host. */
  workRoot: string;
  logsDir: string;
}

/** The farm root from an explicit value, the environment, or the home directory. */
export function farmRoot(explicit?: string, env: NodeJS.ProcessEnv = environment): string {
  return path.resolve(explicit ?? env.AIDEOS_FARM_DIR ?? path.join(os.homedir(), ".aideos", "farm"));
}

/** Keeps the existing one-root layout unless a separate host root is supplied. */
export function farmPaths(root: string = farmRoot(), hostRoot: string = root): FarmPaths {
  const base = path.resolve(root);
  const host = path.resolve(hostRoot);
  return {
    root: base,
    queueFile: path.join(base, "queue.sqlite"),
    storeDir: path.join(base, "store"),
    cacheDir: path.join(host, "cache"),
    workRoot: path.join(host, "work"),
    logsDir: path.join(base, "logs"),
  };
}
