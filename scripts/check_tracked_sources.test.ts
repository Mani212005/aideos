/**
 * File Description: Exercises the tracked source policies with a real disposable Git index.
 * Inputs and outputs: staged and unstaged example files -> observable policy findings.
 * Used by: the static check's regression suite.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { execFileSyncBounded } from "../backend/proc";
import { checkTrackedSources } from "./check_tracked_sources";

/** Creates a Git index with the supplied tracked samples. */
function fixture(t: TestContext, files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-tracked-sources-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  execFileSyncBounded("git", ["init", "--quiet"], { cwd: root });
  for (const [file, text] of Object.entries(files)) {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, text);
  }
  execFileSyncBounded("git", ["add", "--force", "--all"], { cwd: root });
  return root;
}

test("package sources are allowed in examples, but tracked personal films and generated shadows are refused", (t) => {
  const root = fixture(t, {
    "examples/hello-scene/film.json": "{}",
    "src/dl/films/README.md": "Film shadows",
    "videos/.gitkeep": "",
    "videos/README.md": "Local video packages",
    "videos/personal/film.json": "{}",
    "src/dl/activeFilm.ts": "",
    "src/dl/films/personal.ts": "",
    "src/dl/scene/assets/svgSources.generated.ts": "",
  });

  assert.deepEqual(checkTrackedSources(root).map((finding) => finding.split(":")[0]), [
    '"src/dl/activeFilm.ts"',
    '"src/dl/films/README.md"',
    '"src/dl/films/personal.ts"',
    '"src/dl/scene/assets/svgSources.generated.ts"',
    '"videos/personal/film.json"',
  ]);
});

test("the dash check refuses raw dashes in staged text and accepts escapes and unstaged text", (t) => {
  const root = fixture(t, {
    "notes.md": "raw \u2013",
    "src/format.ts": "raw \u2014",
    "backend/example.ts": "escaped \\u2013 and \\u2014",
  });
  fs.writeFileSync(path.join(root, "private.md"), "\u2014");
  assert.deepEqual(checkTrackedSources(root).map((finding) => finding.split(":")[0]), [
    '"notes.md"',
    '"src/format.ts"',
  ]);

  fs.writeFileSync(path.join(root, "notes.md"), "-");
  fs.writeFileSync(path.join(root, "src/format.ts"), "-");
  execFileSyncBounded("git", ["add", "--", "notes.md", "src/format.ts"], { cwd: root });
  assert.deepEqual(checkTrackedSources(root), []);
});

test("a tracked personal package does not hide a raw dash elsewhere in the index", (t) => {
  const root = fixture(t, {
    "videos/personal/film.json": "{}",
    "notes.md": "raw \u2014",
  });
  assert.deepEqual(checkTrackedSources(root).map((finding) => finding.split(":")[0]), [
    '"videos/personal/film.json"',
    '"notes.md"',
  ]);
});

test("non-test product code is refused when it synthesizes audible sound, while tests and testSupport are allowed", (t) => {
  const root = fixture(t, {
    "backend/cinema/craft/audioSynth.ts": "const x = Math.sin(2 * Math.PI * 440 * t);",
    "editor/src/beep.ts": "ctx.createOscillator();",
    "backend/bad.ts": "import { synthesizeCadenceNarration } from './testSupport/cadenceVoice';",
    "backend/cinema/audio.test.ts": "import { synthesizeCadenceNarration } from '../testSupport/cadenceVoice';",
    "backend/testSupport/cadenceVoice.ts": "const x = Math.sin(2 * Math.PI * 140 * t);",
    "backend/audio/voiceBooth/setupEnhancer.ts": "const x = Math.sin(i * 0.02);",
  });
  assert.deepEqual(checkTrackedSources(root).map((finding) => finding.split(":")[0]), [
    '"backend/bad.ts"',
    '"backend/cinema/craft/audioSynth.ts"',
    '"editor/src/beep.ts"',
  ]);
});
