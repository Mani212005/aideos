/**
 * File Description: A film whose music is its own track file can use sound effects from the library too: the track plays as it does without them, and the effect is heard.
 * Inputs and outputs: hello-scene with a tone as its track file and one library effect -> the emitted sound of the export.
 * Used by: npm test (node --test glob over backend/**).
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { Film } from "../src/dl/schema";
import { loadAudioLibrary } from "./audioLibrary/library";
import { checkSoundtrack } from "./designCheck/soundtrack";
import type { DesignFinding } from "./designCheck/types";
import { emitFilmIr } from "./nativeRenderer";
import { encodeWav } from "./pcm";
import { readFilm } from "./pipeline/filmStore";
import { helloScene } from "./testSupport/fixtureFilms";

test("a film's own track and a library effect play together", () => {
  const pkg = helloScene("own-track");
  fs.writeFileSync(path.join(pkg, "track.wav"), encodeWav(Float32Array.from({ length: 8000 * 30 }, (_, i) => 0.2 * Math.sin(i / 3)), 8000));
  const film = readFilm("own-track")!;
  const src = "videos/own-track/track.wav";
  const effect = loadAudioLibrary().items.find((item) => item.id === "test-sfx-transition")!;
  const library = "a".repeat(64);
  const withEffect = { library, sections: [], speech: [], sfx: [{ item: effect.id, sha256: effect.sha256, timeSec: 2, gainDb: 0, event: "shot-boundary", volume: 1 }], credits: [] };
  const own: Film = { ...film, music: { src, volume: 0.5, duckUnderVoiceover: true } };
  // The same track written as a section of the soundtrack, which is how a film.json may also hold it.
  const asSection: Film = { ...film, soundtrack: { ...withEffect, sections: [{ role: "explain", item: src, src, from: 0, to: 30, offsetSec: 0, crossfadeSec: 0, volume: 1, duckUnderVoiceover: true }] } as Film["soundtrack"] };

  const sounds = (one: Film) => emitFilmIr(one, "long").ir.audio;
  const bed = (one: Film) => sounds(one).filter((track) => track.id.startsWith("music"));
  const alone = bed(own);
  assert.equal(alone.length, 1);

  for (const both of [{ ...own, soundtrack: withEffect as Film["soundtrack"] }, asSection]) {
    assert.deepEqual(sounds(both).map((track) => track.id).filter((id) => /^(music|sfx)/.test(id)), ["music-bed", "sfx-0"]);
  }
  const findings: DesignFinding[] = [];
  checkSoundtrack(asSection, findings);
  assert.deepEqual(findings.filter((finding) => finding.severity === "error"), []);
  assert.deepEqual(bed({ ...own, soundtrack: withEffect as Film["soundtrack"] }), alone, "the effect changed how the track plays");
});
