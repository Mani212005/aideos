/**
 * File Description: End-to-end test of `aideos assets add|list|retire` as a user runs them: the real CLI process on a throwaway videos directory, a generated clip, a file that must be refused and a shipped example that must not take files.
 * Inputs and outputs: the backend CLI, ffmpeg and a temporary AIDEOS_VIDEOS_DIR -> exit codes, stdout and stderr lines, and the files on disk.
 * Used by: npm test (found by glob), the CI unit job.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { spawnSyncBounded } from "../proc";
import { makeClip } from "../testSupport/assetFixtures";

const ROOT = path.resolve(__dirname, "../..");
let work: string;

before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-assets-cli-"));
  fs.mkdirSync(path.join(work, "videos", "demo"), { recursive: true });
  fs.writeFileSync(path.join(work, "videos", "demo", "film.json"), "{}");
});

after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

// Runs the backend CLI from another directory (so relative file arguments resolve against the caller) and returns its exit code and output.
function cli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSyncBounded("npx", ["tsx", path.join(ROOT, "backend/cli.ts"), ...args], {
    cwd: work,
    encoding: "utf8",
    env: { ...process.env, AIDEOS_VIDEOS_DIR: path.join(work, "videos"), AIDEOS_CALLER_CWD: work },
    timeout: 5 * 60_000,
  });
  return { status: result.status, stdout: String(result.stdout), stderr: String(result.stderr) };
}

// Captain's decision, user-assets slice 1: the CLI is `aideos assets add|list|retire`; a refusal names its reason and exits 1; retire deletes nothing.
test("aideos assets add, list and retire work end to end and refuse with a reason", () => {
  const clip = makeClip(work, "holiday", { size: [160, 90], sound: true });
  fs.writeFileSync(path.join(work, "broken.mp4"), "this is not a video");
  const added = cli(["assets-add", "demo", "holiday.mp4", "broken.mp4"]);
  assert.equal(added.status, 1, "one file was refused, so the exit code is 1");
  assert.match(added.stdout, /^added\s+a-[0-9a-f]{12}\s+video\s+160x90/m);
  assert.match(added.stderr, /refused\s+broken\.mp4: ffmpeg cannot read/);
  const again = cli(["assets-add", "demo", clip]);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /^already there\s+a-/m);

  const listed = JSON.parse(cli(["assets-list", "demo", "--json"]).stdout) as { assets: Array<{ id: string; originalName: string }>; problems: string[] };
  assert.equal(listed.assets.length, 1);
  assert.deepEqual(listed.problems, []);
  const id = listed.assets[0].id;
  const folder = path.join(work, "videos", "demo", "assets", id);
  const filesBefore = fs.readdirSync(folder).sort();
  assert.ok(filesBefore.includes("original.mp4") && filesBefore.includes("sound.wav"));

  const retired = cli(["assets-retire", "demo", id]);
  assert.equal(retired.status, 0);
  assert.match(retired.stdout, /retired/);
  assert.deepEqual(fs.readdirSync(folder).sort(), filesBefore, "retire deletes nothing");
  assert.match(cli(["assets-list", "demo"]).stdout, /no assets in demo/);
  assert.match(cli(["assets-list", "demo", "--all"]).stdout, new RegExp(`${id}.*retired`));
  const unknown = cli(["assets-retire", "demo", "a-000000000000"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no asset a-000000000000/);
});

test("aideos assets refuses a bad film id and a shipped example", () => {
  const traversal = cli(["assets-add", "../escape", "x.mp4"]);
  assert.equal(traversal.status, 1);
  assert.match(traversal.stderr, /is not a film id/);
  const missing = cli(["assets-list", "no-such-film"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /there is no film "no-such-film"/);
  const example = cli(["assets-list", "hello-scene"]);
  assert.equal(example.status, 1);
  assert.match(example.stderr, /shipped example/);
});
