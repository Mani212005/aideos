/**
 * File Description: Validates that a pull request title follows the repository's Conventional Commit format (feat, fix, perf, ...) used to build docs/CHANGELOG.md.
 * Inputs and outputs: PR title from PR_TITLE env var or CLI argument -> exit code 0 if valid, exit code 1 with an actionable message otherwise.
 * Used by: .github/workflows/pr-title.yml, scripts/check_pr_title.test.ts.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

/** Allowed Conventional Commit types matching the repository's commit history and config/cliff.toml. */
export const ALLOWED_PR_TYPES = [
  "feat",
  "fix",
  "perf",
  "refactor",
  "chore",
  "docs",
  "test",
  "ci",
  "style",
  "build",
  "revert",
];

const PR_TITLE_RE = new RegExp(
  `^(${ALLOWED_PR_TYPES.join("|")})(?:\\(([a-z0-9][a-z0-9._/-]*)\\))?(!)?: (\\S.*)$`,
);

/**
 * Checks a pull request title against the repository's Conventional Commit format.
 * Returns { ok: true, type, scope, breaking, subject } or { ok: false, reason }.
 */
export function validatePrTitle(rawTitle) {
  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
  if (!title) {
    return { ok: false, reason: "PR title is empty." };
  }
  if (/[\u2013\u2014]/.test(title)) {
    return { ok: false, reason: "PR title must not contain em dashes or en dashes; use a plain '-' instead." };
  }
  const match = PR_TITLE_RE.exec(title);
  if (!match) {
    return {
      ok: false,
      reason: `PR title "${title}" must start with "<type>: <summary>" or "<type>(<scope>): <summary>" where <type> is one of: ${ALLOWED_PR_TYPES.join(", ")}.`,
    };
  }
  const [, type, scope, bang, subject] = match;
  if (subject.trim().length < 3) {
    return { ok: false, reason: `PR title summary "${subject}" is too short.` };
  }
  return {
    ok: true,
    type,
    scope: scope ?? null,
    breaking: bang === "!",
    subject: subject.trim(),
  };
}

/** CLI entry point: reads PR_TITLE env var or first argument and exits non-zero on failure. */
function main() {
  const title = process.argv[2] ?? process.env.PR_TITLE ?? "";
  const result = validatePrTitle(title);
  if (!result.ok) {
    console.error(`[pr-title] FAIL: ${result.reason}`);
    console.error(`[pr-title] Examples: "feat(studio): cut on the beat", "fix(pipeline): keep captions aligned", "docs: add contributing guide"`);
    process.exit(1);
  }
  console.log(`[pr-title] OK: ${result.type}${result.scope ? `(${result.scope})` : ""}: ${result.subject}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
