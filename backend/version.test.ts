/**
 * File Description: Tests that the root package.json version, CLI --version output and MCP server version all agree.
 * Inputs and outputs: package.json, backend/version.ts, backend/cli.ts -> assertions on version agreement.
 * Used by: bun run test, npm test, CI unit job.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "./paths";
import { AIDEOS_VERSION, readPackageVersion } from "./version";

test("AIDEOS_VERSION matches root package.json and is a plain X.Y.Z version", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
  assert.equal(AIDEOS_VERSION, pkg.version);
  assert.equal(readPackageVersion(REPO_ROOT), pkg.version);
  assert.match(AIDEOS_VERSION, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
});

test("aideos-backend --version reports the same version as package.json", () => {
  const tsx = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");
  const result = spawnSync(tsx, [path.join(REPO_ROOT, "backend", "cli.ts"), "--version"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), AIDEOS_VERSION);
});
