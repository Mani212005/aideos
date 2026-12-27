/**
 * File Description: Tests that a narration is measured once: preparing it again starts no program, and another recording under the same name is measured anew.
 * Inputs and outputs: a synthetic narration of speech and silence -> the phrases found, with and without the measuring programs at hand.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseFilm } from "../src/dl/schema";
import { prepareSoundtrack } from "./soundtrack";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";
import { tone } from "./testSupport/soundtrackTones";
import { resolvePackageDir } from "./videoPackageLoader";

test("a narration is measured once, until its recording changes", (t) => {
  const slug = "soundtrack-measured-once", pkg = resolvePackageDir(slug), voice = path.join(pkg, "voice.wav");
  fs.mkdirSync(pkg, { recursive: true });
  const programs = process.env.PATH;
  t.after(() => {
    process.env.PATH = programs;
    fs.rmSync(pkg, { recursive: true, force: true });
  });
  const base = loadFixtureFilm("fixture-canvas-a");
  // A film as a rebuild hands it over: without the phrases measured before.
  const prepare = () => prepareSoundtrack(parseFilm({ ...base, id: slug, voiceover: { src: `videos/${slug}/voice.wav`, volume: 1 }, soundtrack: { sections: [{ item: "mk-1167", src: `videos/${slug}/bed.wav`, from: 0, to: 4 }], sfx: [] } })).soundtrack!;

  tone(path.join(pkg, "bed.wav"), 1000, 4);
  tone(voice, 440, 4, { amplitude: 0.5, gate: "lt(t,1)" });
  const first = prepare();
  assert.equal(first.speech.length, 1);
  process.env.PATH = "";
  assert.deepEqual(prepare(), first);
  process.env.PATH = programs;
  tone(voice, 440, 4, { amplitude: 0.5, gate: "lt(t,1)+gt(t,3)" });
  assert.equal(prepare().speech.length, 2);
});
