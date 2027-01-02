/**
 * File Description: Checks that a finished film keeps the level and start of its effects, that the final music bed ends on its last audible sound, and that it keeps tail headroom on lossy sources (the reel music-stem coverage bug).
 * Inputs and outputs: a fixture film with a library MP3 outro section -> the mixed span's distance from the source ending.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { deliveryTimeline } from "../src/dl/delivery";
import { effectGain, LAST_SECTION_TAIL_HEADROOM_SEC, lastSectionTrimFrames, mixSections, sectionEnvelope, soundtrackItem } from "../src/dl/audio/sectionMixer";
import { keepEffectRules, normalizeFilmSoundtrack, parseFilm, type Film } from "../src/dl/schema";
import { resolveAudio } from "./renderIr/emitAudio";
import { loadAudioLibrary } from "./audioLibrary/library";
import { scoreDefaultSoundtrack } from "./defaultSoundtrack";
import { loadFixtureFilm, silentFilm } from "./testSupport/fixtureFilms";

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
    const ceilingDb = (mix.maxTruePeakDb ?? -1) - soundtrackItem(id).loudness.truePeakDb;
    assert.ok(levelDb(12) <= ceilingDb + 0.01, `${id} at +12 dB breaks the peak ceiling under the narration`);
  }
});

// Lead decision of 2026-12-26: an app change must not change the sound of a finished film. A version 1 scored with cuts of 15 to 63 dB played 15 dB and more too quiet, and its effects up to 0.19 s early.
test("a film scored before the effect rules changed keeps the level and the start of its effects, also when it is saved or cut into a Short, and a new film gets the new rules", () => {
  const scored = (gainDb: number, rest: object = {}) => parseFilm({ ...loadFixtureFilm("fixture-canvas-a"), soundtrack: { sections: [], sfx: [{ item: "typewriter-click", timeSec: 1, gainDb }], ...rest } });
  // A film scored from the library names the version of it; the November and the last version before the onset rule, the onset/peak version, and a later one.
  const [november, before, peakEra] = ["a37ddc389417ed7f6e672c02e4f0557f4aba7876c7be8382384b5053650b7c16", "6a07e2647280e5a0d40c0aad0b4ea515489716544be1d4c1c76ff9d2ad0e85cc", "3f7d784a9ec37395b1af7f46522ef945c790587a8c0453fcc5df57c10ce5748b"];
  const { loudness, onsetSec } = soundtrackItem("typewriter-click");
  const peakCeilingDb = -4.6 - 8 - loudness.truePeakDb;
  const rms50CeilingDb = -1 - loudness.truePeakDb;
  const rms50BaseDb = Math.min(-16 - 7 - (loudness as { maxRms50Db: number }).maxRms50Db, rms50CeilingDb);
  const plays = (film: Film, db: number, startSec: number, what: string) => {
    const { sfx, mix } = normalizeFilmSoundtrack(film);
    const heardDb = 20 * Math.log10(effectGain(sfx[0], mix, -4.6));
    assert.ok(Math.abs(heardDb - db) < 0.01, `${what} plays at ${heardDb.toFixed(1)} dB, not ${db.toFixed(1)}`);
    const { sourceStartMs } = resolveAudio(film, deliveryTimeline(film, "long")).clips.find(({ id }) => id === "sfx-0")!;
    assert.ok(Math.abs(sourceStartMs - startSec * 1000) < 1, `${what} plays from ${sourceStartMs} ms of its recording, not ${startSec * 1000}`);
  };

  const finished = scored(-20, { library: before });
  const uncut = scored(0, { library: november });
  const peakFilm = scored(-6, { library: peakEra });
  plays(finished, peakCeilingDb, 0, "a finished film");
  plays(uncut, peakCeilingDb, 0, "a finished film without a quieter effect");
  plays(peakFilm, peakCeilingDb - 6, onsetSec!, "a film scored under the peak-cap onset rule");

  // A rebuild or a Short makes the soundtrack anew: it follows the film it comes from, whatever the new one also holds.
  plays(keepEffectRules(scored(-20, { library: peakEra }), finished), peakCeilingDb, 0, "a rebuilt finished film");
  plays(keepEffectRules(scored(0, { library: before }), finished), peakCeilingDb, 0, "a finished film with its last cut taken away");
  plays(keepEffectRules(scored(-6, { library: november }), uncut), peakCeilingDb - 6, 0, "an effect turned down now in a finished film");
  plays(keepEffectRules(scored(-6), peakFilm), peakCeilingDb - 6, onsetSec!, "a rebuilt peak-era film keeps its peak-cap level");
  const silent = loadFixtureFilm("fixture-canvas-a");
  plays(keepEffectRules(scored(-6, { library: before }), silent), rms50BaseDb - 6, onsetSec!, "a film that gets its first effects now");

  // Nothing shows when this film was scored: it plays by today's rules, and the guess is not written into it.
  const unknown = scored(-6, { speechSource: "narration" });
  plays(unknown, rms50BaseDb - 6, onsetSec!, "a film without a sign of its time");
  assert.equal(keepEffectRules(unknown, unknown).soundtrack!.mix.effectStart, undefined);

  // The default score records its rules itself, so nothing has to be concluded for a new film.
  const { mix, sfx } = scoreDefaultSoundtrack(silentFilm(), "long", loadAudioLibrary()).soundtrack!;
  assert.ok(sfx.length > 0);
  assert.deepEqual([mix.effectCutsFrom, mix.effectStart, mix.effectLevel], ["played", "onset", "rms50"]);
});
