/**
 * File Description: Checks the final music bed keeps tail headroom on lossy sources (the reel music-stem coverage bug).
 * Inputs and outputs: a fixture film with a library MP3 outro section -> the mixed span's distance from the source ending.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { deliveryTimeline } from "../src/dl/delivery";
import { effectGain, LAST_SECTION_TAIL_HEADROOM_SEC, lastSectionTrimFrames, mixSections, soundtrackItem } from "../src/dl/audio/sectionMixer";
import { normalizeFilmSoundtrack, parseFilm } from "../src/dl/schema";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";

test("the final MP3 bed stops 0.5 to 1.0 s before its source ends, so a short decode still covers the delivery", () => {
  const base = loadFixtureFilm("fixture-canvas-a");
  const item = soundtrackItem("mk-1023");
  const film = parseFilm({
    ...base,
    soundtrack: { sections: [{ item: item.id, from: 0, to: 20, role: "outro" }], sfx: [] },
  });
  const delivery = deliveryTimeline(film, "long");
  const [section] = mixSections(normalizeFilmSoundtrack(film), delivery);
  const trackFrames = Math.floor(item.durationSec * delivery.fps);
  const headroomSec = (trackFrames - (section.trimBefore + section.durationInFrames)) / delivery.fps;

  assert.ok(headroomSec >= 0.5 && headroomSec <= 1.0, `tail headroom ${headroomSec.toFixed(2)} s is outside 0.5 to 1.0 s`);
});

test("an exact PCM source is still back-timed to end exactly at the delivery end", () => {
  assert.equal(lastSectionTrimFrames(3000, 1000, 30, "videos/x/bed.wav"), 2000);
  assert.equal(lastSectionTrimFrames(3000, 1000, 30, "videos/.audio-library/mk-1.mp3"), 2000 - Math.round(LAST_SECTION_TAIL_HEADROOM_SEC * 30));
  assert.equal(lastSectionTrimFrames(900, 1000, 30, "videos/.audio-library/mk-1.mp3"), 0);
});

// Found while scoring "The Words That Broke ChatGPT": asking for a quieter effect changed nothing.
test("an effect asked to play quieter is quieter by exactly that much, however short or sharp it is", () => {
  const mix = normalizeFilmSoundtrack(parseFilm(loadFixtureFilm("fixture-canvas-a"))).mix;
  // typewriter-click is too short for a loudness meter (it reads -70 LUFS); safe-lock and paper-slide are sharp enough to sit on the peak ceiling.
  for (const id of ["typewriter-click", "safe-lock", "paper-slide"]) {
    const effect = (gainDb: number) => ({ item: id, timeSec: 1, gainDb, volume: 1 });
    const levelDb = (gainDb: number) => 20 * Math.log10(effectGain(effect(gainDb), mix, -4.6));
    assert.ok(Math.abs(levelDb(0) - levelDb(-6) - 6) < 0.01, `${id} at -6 dB is ${(levelDb(0) - levelDb(-6)).toFixed(1)} dB quieter`);
    const ceilingDb = -4.6 - 8 - soundtrackItem(id).loudness.truePeakDb;
    assert.ok(levelDb(12) <= ceilingDb + 0.01, `${id} at +12 dB breaks the peak ceiling under the narration`);
  }
});
