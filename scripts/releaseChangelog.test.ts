/**
 * File Description: Unit tests for scripts/releaseChangelog.ts verifying git-cliff arguments, package.json/package-lock.json version sync, and release metadata checks.
 * Inputs and outputs: temporary directories with package.json, package-lock.json and docs/CHANGELOG.md -> assertions on version sync and validation.
 * Used by: bun run test, npm test, CI unit job.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../backend/paths";
import {
  CHANGELOG_AUTOGEN_HEADER,
  CHANGELOG_START_TAG,
  GIT_CLIFF_VERSION,
  gitCliffArgs,
  releaseMetadataProblems,
  setPackageVersion,
} from "./releaseChangelog";

test("gitCliffArgs pins config/cliff.toml, docs/CHANGELOG.md, optional tag and v0.5.0..HEAD range", () => {
  const args = gitCliffArgs({ root: "/repo", tag: "v0.6.0" });
  assert.deepEqual(args, [
    "--config",
    "/repo/config/cliff.toml",
    "--output",
    "/repo/docs/CHANGELOG.md",
    "--tag",
    "v0.6.0",
    `${CHANGELOG_START_TAG}..HEAD`,
  ]);
});

test("package.json pins the exact git-cliff version declared in releaseChangelog.ts", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.devDependencies?.["git-cliff"], GIT_CLIFF_VERSION);
});

test("committed docs/CHANGELOG.md carries the auto-generated header and no em dashes", () => {
  const changelogPath = path.join(REPO_ROOT, "docs/CHANGELOG.md");
  assert.ok(fs.existsSync(changelogPath), "docs/CHANGELOG.md must exist");
  const text = fs.readFileSync(changelogPath, "utf8");
  assert.ok(text.startsWith(CHANGELOG_AUTOGEN_HEADER), "docs/CHANGELOG.md must begin with the auto-generated marker");
  assert.doesNotMatch(text, /\u2014/, "docs/CHANGELOG.md must not contain em dashes");
});

test("setPackageVersion syncs package.json and package-lock.json and releaseMetadataProblems validates them", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-release-meta-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), `${JSON.stringify({ name: "aideos", version: "0.5.0" }, null, 2)}\n`);
    fs.writeFileSync(
      path.join(dir, "package-lock.json"),
      `${JSON.stringify({ name: "aideos", version: "0.5.0", packages: { "": { name: "aideos", version: "0.5.0" } } }, null, 2)}\n`,
    );

    assert.ok(releaseMetadataProblems("0.6.0", dir).some((p) => p.includes("package.json version is 0.5.0, expected 0.6.0")));
    assert.ok(releaseMetadataProblems("0.6.0", dir).some((p) => p.includes("docs/CHANGELOG.md is missing")));

    setPackageVersion("0.6.0", dir);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { version: string };
    const lock = JSON.parse(fs.readFileSync(path.join(dir, "package-lock.json"), "utf8")) as {
      version: string;
      packages: Record<string, { version: string }>;
    };
    assert.equal(pkg.version, "0.6.0");
    assert.equal(lock.version, "0.6.0");
    assert.equal(lock.packages[""].version, "0.6.0");

    fs.mkdirSync(path.join(dir, "docs"));
    fs.writeFileSync(path.join(dir, "docs/CHANGELOG.md"), `${CHANGELOG_AUTOGEN_HEADER}\n\n# Changelog\n\n## [0.6.0] - 2026-12-26\n`);
    assert.deepEqual(releaseMetadataProblems("0.6.0", dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
