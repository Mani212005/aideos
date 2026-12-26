/**
 * File Description: Reads the Aideos package version from the root package.json so the CLI, MCP server and release scripts report one version.
 * Inputs and outputs: root package.json -> validated semantic version string (AIDEOS_VERSION).
 * Used by: backend/cli.ts, backend/mcp/server.ts, scripts/releaseChangelog.ts, backend/version.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "./paths";

/** Reads and validates the `version` field from `<root>/package.json`. */
export function readPackageVersion(root: string = REPO_ROOT): string {
  const pkgPath = path.join(root, "package.json");
  const raw = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: unknown };
  if (typeof raw.version !== "string" || !raw.version.trim()) {
    throw new Error(`package.json at ${pkgPath} is missing a valid version string`);
  }
  return raw.version.trim();
}

/** The current Aideos version from package.json. */
export const AIDEOS_VERSION: string = readPackageVersion();
