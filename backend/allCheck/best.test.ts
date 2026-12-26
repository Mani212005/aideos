/**
 * File Description: Checks that all-check cannot mistake a failed Git scan for a clean checkout.
 * Inputs and outputs: A directory outside Git -> an actionable failure at baseline and comparison time.
 * Used by: the unit test suite.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strayFiles, writeRepoBaseline } from "./best";
import { allCheckDir, AllCheckError } from "./types";

test("all-check refuses to record or compare a failed git status", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "all-check-not-repo-"));
  const slug = "anchor-panels";
  const dir = allCheckDir(slug);
  fs.mkdirSync(dir, { recursive: true });
  try {
    const failure = (error: unknown) => error instanceof AllCheckError && /git status.*128.*fatal:/s.test(error.message);
    assert.throws(() => writeRepoBaseline(slug, root), failure);
    assert.equal(fs.existsSync(path.join(dir, "repo-baseline.json")), false);
    writeRepoBaseline(slug, root, () => []);
    assert.throws(() => strayFiles(slug, root), failure);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(path.join(dir, "repo-baseline.json"), { force: true });
  }
});
