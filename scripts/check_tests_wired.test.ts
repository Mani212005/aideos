/**
 * File Description: Tests for the orphan-test check's pure parts (the repository itself is checked by scripts/check_tests_wired.ts in the CI static job).
 * Inputs and outputs: glob patterns and file lists -> assertions that unwired tests are caught and wired ones are not.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { findOrphans, globToRegExp, patternsFromScripts } from "./check_tests_wired";

test("globToRegExp: ** crosses folders, * stays inside one", () => {
  assert.ok(globToRegExp("backend/**/*.test.ts").test("backend/a/b/c.test.ts"));
  assert.ok(globToRegExp("backend/**/*.test.ts").test("backend/c.test.ts"));
  assert.ok(!globToRegExp("backend/*.test.ts").test("backend/a/c.test.ts"));
  assert.ok(!globToRegExp("scripts/**/*.test.ts").test("backend/c.test.ts"));
});

test("findOrphans reports a test file no script pattern matches, and ignores non-test files", () => {
  const patterns = patternsFromScripts({ test: 'node --test "backend/**/*.test.ts" "scripts/**/*.test.ts"' });
  assert.deepEqual(patterns, ["backend/**/*.test.ts", "scripts/**/*.test.ts"]);
  assert.deepEqual(findOrphans(["src/x.test.ts", "backend/a.test.ts", "src/x.ts"], patterns), ["src/x.test.ts"]);
});
