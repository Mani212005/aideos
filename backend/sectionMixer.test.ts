/**
 * File Description: Checks the final music bed ends on its last audible sound and keeps tail headroom on lossy sources (the reel music-stem coverage bug).
 * Inputs and outputs: a fixture film with a library MP3 outro section -> the mixed span's distance from the source ending.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { deliveryTimeline } from "../src/dl/delivery";
import { effectGain, LAST_SECTION_TAIL_HEADROOM_SEC, lastSectionTrimFrames, mixSections, sectionEnvelope, soundtrackItem } from "../src/dl/audio/sectionMixer";
import { normalizeFilmSoundtrack, parseFilm } from "../src/dl/schema";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";

// Owner rule of 2026-12-25: no silent ending, the music carries through the subscribe card.
test("the last track's audible ending, not its silent tail, lands on the end of the film", () => {
  const base = loadFixtureFilm("fixture-canvas-a");
  for (const id of ["mk-634", "mk-1023", "mk-1167"]) {
    const item = soundtrackItem(id);
    const delivery = deliveryTimeline(base, "long");
    const film = parseFilm({ ...base, soundtrack: { sections: [{ item: id, from: 0, to: delivery.totalFrames / delivery.fps, role: "outro" }], sfx: [] } });
    const [section] = mixSections(normalizeFilmSoundtrack(film), delivery);
    const endsAtSec = (section.trimBefore + section.durationInFrames) / delivery.fps;
    const audibleEndSec = (item as { profile?: { endSec?: number } }).profile?.endSec ?? Number.NaN;

    assert.equal(section.from + section.durationInFrames, delivery.totalFrames, `${id} stops before the film does`);
    assert.ok(Math.abs(endsAtSec - audibleEndSec) <= 1 / delivery.fps, `${id} ends at ${endsAtSec.toFixed(2)} s of its file, but its music ends at ${audibleEndSec} s`);
    // Owner, 2026-12-25: "No silent ending". The music must also not be switched off: it closes with a short fade.
    assert.ok(section.fadeOutFrames >= 0.5 * delivery.fps && section.fadeOutFrames <= 1.5 * delivery.fps, `${id} stops with a ${(section.fadeOutFrames / delivery.fps).toFixed(2)} s fade`);
    assert.ok(sectionEnvelope(section, section.durationInFrames - 1) < 0.1, `${id} is cut off while it still plays`);
    // An MP3 can decode a little shorter than its manifest duration, so the bed still stops short of the file's end.
    assert.ok(item.durationSec - endsAtSec >= 0.5, `${id} leaves ${(item.durationSec - endsAtSec).toFixed(2)} s for a short decode`);
  }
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
