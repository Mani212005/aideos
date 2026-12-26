/**
 * File Description: Unit tests for scripts/check_pr_title.mjs verifying accepted Conventional Commit PR titles and rejected malformed titles.
 * Inputs and outputs: valid and invalid PR title strings -> assertions on validatePrTitle results and CLI exit status.
 * Used by: bun run test, npm test, CI unit job.
 */

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "../backend/paths";
import { ALLOWED_PR_TYPES, validatePrTitle } from "./check_pr_title.mjs";

test("validatePrTitle accepts standard repo PR title formats", () => {
  for (const title of [
    "feat(studio): cut on the beat of the music, off by default",
    "fix(store): never let one writer silently erase another's edit",
    "perf(preview): mix audio on a dedicated worker",
    "ci: fail when a test skips because a tool is missing",
    "docs: add contributing and security guides",
    "chore(deps): bump actions/checkout from 4 to 5",
    "refactor(backend)!: replace legacy film loader",
    "test: add property tests for camera rounding",
    "style(native): format Rust crates with cargo fmt",
    "build(native): pin skia-safe 0.157.0",
    "revert: revert temporary debug logging",
  ]) {
    const res = validatePrTitle(title);
    assert.equal(res.ok, true, `expected valid title: ${title} (${res.ok ? "" : res.reason})`);
  }
  assert.ok(ALLOWED_PR_TYPES.includes("feat"));
  assert.ok(ALLOWED_PR_TYPES.includes("fix"));
  assert.ok(ALLOWED_PR_TYPES.includes("perf"));
});

test("validatePrTitle rejects non-conventional, empty, uppercase-type or em-dash titles", () => {
  for (const title of [
    "",
    "   ",
    "Add new button to studio",
    "FEAT: uppercase type",
    "feat:no space after colon",
    "feat(Bad Scope): space in scope",
    "unknown: unsupported prefix",
    "feat: hi",
    "feat: bad \u2014 dash",
  ]) {
    const res = validatePrTitle(title);
    assert.equal(res.ok, false, `expected invalid title to fail: ${title}`);
  }
});

test("scripts/check_pr_title.mjs CLI exits 0 on valid title and 1 on invalid title", () => {
  const script = path.join(REPO_ROOT, "scripts", "check_pr_title.mjs");
  const ok = spawnSync(process.execPath, [script], {
    env: { ...process.env, PR_TITLE: "fix(ci): validate pull request titles" },
    encoding: "utf8",
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /\[pr-title\] OK:/);

  const bad = spawnSync(process.execPath, [script], {
    env: { ...process.env, PR_TITLE: "Update readme" },
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /\[pr-title\] FAIL:/);
});
