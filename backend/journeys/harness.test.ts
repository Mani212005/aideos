/**
 * File Description: Unit tests for the journey harness itself (disk guard, temp accounting, pixel statistics, failure artifacts), so a broken guard cannot silently turn every journey into a pass.
 * Inputs and outputs: synthetic buffers, temp folders and fake statfs results -> assertions about the harness behaviour.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DiskHeadroomError, assertDiskHeadroom, frameDiff, frameStats, freeGiB, saveArtifacts, sizeOf, tempEntries, ARTIFACT_DIR, type Rgb } from "./harness";
import { retargetShotIds } from "./sceneFilm";

/** A flat RGB frame of one colour. */
function solid(width: number, height: number, rgb: [number, number, number]): Rgb {
  const data = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) data.set(rgb, i * 3);
  return { width, height, data };
}

test("assertDiskHeadroom refuses to start below the floor, naming the directory and both numbers", () => {
  const gib = 1024 ** 3;
  const low = () => ({ bavail: 2 * gib, bsize: 1 });
  assert.equal(freeGiB("/x", low), 2);
  assert.throws(() => assertDiskHeadroom(["/data"], 3, low), (err: unknown) => err instanceof DiskHeadroomError && /DISK_HEADROOM: only 2\.0 GiB free under \/data, need 3 GiB/.test(err.message));
  assert.doesNotThrow(() => assertDiskHeadroom(["/data"], 1, low));
});

test("frameStats tells a flat frame from a drawn one, and frameDiff measures how much changed", () => {
  const flat = solid(8, 8, [10, 10, 10]);
  assert.ok(frameStats(flat).stddev < 0.001);
  const drawn = solid(8, 8, [10, 10, 10]);
  drawn.data.fill(250, 0, 8 * 4 * 3);
  assert.ok(frameStats(drawn).stddev > 50);
  const same = frameDiff(flat, solid(8, 8, [10, 10, 10]), 0);
  assert.deepEqual(same, { meanAbs: 0, changedShare: 0 });
  assert.equal(frameDiff(flat, drawn, 0).changedShare, 0.5);
  assert.throws(() => frameDiff(flat, solid(4, 4, [0, 0, 0])), /cannot compare 8x8 with 4x4/);
});

test("tempEntries sees only prefixed entries, so a leaked render folder shows up in a before/after diff", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-harness-test-"));
  try {
    fs.mkdirSync(path.join(dir, "remotion-webpack-bundle-abc"));
    fs.mkdirSync(path.join(dir, "unrelated"));
    assert.deepEqual(tempEntries(["remotion-"], dir), ["remotion-webpack-bundle-abc"]);
    assert.equal(sizeOf(path.join(dir, "missing")), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("saveArtifacts copies kept evidence under .ci-artifacts/<journey> for CI to upload", () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-harness-test-"));
  const name = `harness-selftest-${process.pid}`;
  try {
    fs.writeFileSync(path.join(src, "frame.png"), "not really a png");
    saveArtifacts(name, [path.join(src, "frame.png"), path.join(src, "absent.png")]);
    const saved = path.join(ARTIFACT_DIR, name, "frame.png");
    assert.equal(fs.readFileSync(saved, "utf8"), "not really a png");
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(path.join(ARTIFACT_DIR, name), { recursive: true, force: true });
  }
});

test("retargetShotIds rewrites fixture shot ids at any depth and leaves other strings alone", () => {
  const out = retargetShotIds({ start: "approach", decisive: { shotId: "arrival", phrase: "arrives" }, carries: ["approach", "receipt", "packet"] });
  assert.deepEqual(out, { start: "beat-01", decisive: { shotId: "beat-02", phrase: "arrives" }, carries: ["beat-01", "beat-03", "packet"] });
});
