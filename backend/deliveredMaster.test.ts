/**
 * File Description: Behavioral tests of title-library delivery receipts and library root checks using tiny real MP4s.
 * Inputs and outputs: ffmpeg-made test clips and a private temporary library -> delivered files, receipt lookups and error messages.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deliverMaster, latestDeliveredMaster } from "./deliveredMaster";

/** Makes a private library folder and points the delivery directory at it for one test. */
function library(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-delivery-test-"));
  const previous = process.env.AIDEOS_DELIVERY_DIR;
  process.env.AIDEOS_DELIVERY_DIR = path.join(dir, "AIDeos");
  t.after(() => {
    if (previous === undefined) delete process.env.AIDEOS_DELIVERY_DIR;
    else process.env.AIDEOS_DELIVERY_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, root: path.join(dir, "AIDeos") };
}

/** Renders a half-second clip of one colour with the record file a finished render leaves beside it. */
function clip(dir: string, name: string, colour: string): string {
  const file = path.join(dir, `${name}.mp4`);
  const made = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", `color=c=${colour}:s=64x64:d=0.5:r=10`, "-pix_fmt", "yuv420p", file]);
  assert.equal(made.status, 0, String(made.stderr));
  fs.writeFileSync(`${file}.render.json`, "{}\n");
  return file;
}

test("review resolves only bytes that still match their delivery receipt", async (t) => {
  const { dir, root } = library(t);
  const signal = new AbortController().signal;
  const first = await deliverMaster("film-a", "Receipt Check", clip(dir, "a", "red"), "long", signal);
  const second = await deliverMaster("film-a", "Receipt Check", clip(dir, "b", "blue"), "long", signal);
  assert.equal(path.dirname(second.path), path.join(root, "Receipt Check", "Versions"), "changed bytes take a revision path");
  assert.equal(latestDeliveredMaster("film-a", "Receipt Check", "long")?.path, second.path);

  // The owner swaps the newest file for other bytes: its receipt no longer describes what is on disk.
  fs.chmodSync(second.path, 0o644);
  fs.writeFileSync(second.path, "not the delivered render");
  assert.equal(latestDeliveredMaster("film-a", "Receipt Check", "long")?.path, first.path);

  // With every delivered file replaced there is nothing to review: no receipt is trusted by its name alone.
  fs.chmodSync(first.path, 0o644);
  fs.writeFileSync(first.path, "also replaced");
  assert.equal(latestDeliveredMaster("film-a", "Receipt Check", "long"), null);
});

test("a symlinked title library is refused with its real folder named and nothing written", async (t) => {
  const { dir, root } = library(t);
  const real = path.join(dir, "bigger-disk");
  fs.mkdirSync(real);
  fs.symlinkSync(real, root);

  await assert.rejects(
    deliverMaster("film-b", "Linked Library", clip(dir, "c", "green"), "long", new AbortController().signal),
    (error: Error) => error.message.includes("DELIVERY_ROOT_SYMLINK") && error.message.includes(`AIDEOS_DELIVERY_DIR=${fs.realpathSync(real)}`),
  );
  assert.deepEqual(fs.readdirSync(real), []);
});
