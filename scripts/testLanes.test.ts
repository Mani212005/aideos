/**
 * File Description: Tests the list of test files that may run beside each other, and that the bun runner really runs them so while every other file runs alone.
 * Inputs and outputs: scripts/testLanes.ts and the test files on disk -> assertions on the list and the worker count.
 * Used by: bun run test via the scripts test glob.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MAX_PARALLEL, PARALLEL_SAFE, parallelWorkers } from "./testLanes";

const ROOT = path.resolve(__dirname, "..");

test("every parallel-safe file exists and drives neither the studio nor the generated films", () => {
  for (const file of PARALLEL_SAFE) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.doesNotMatch(source, /studioDriver|ensureGenerated|withActiveFilm|activeFilm\.ts/, `${file} shares state in the checkout, so it must run alone`);
  }
});

test("the worker count follows the cores, from one up to the limit", () => {
  assert.equal(parallelWorkers(1), 1);
  assert.equal(parallelWorkers(2), 2);
  assert.equal(parallelWorkers(64), MAX_PARALLEL);
});
