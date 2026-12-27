/**
 * File Description: Tests that an owner reads in plain words why a film cannot be shown, and nothing about a film that can.
 * Inputs and outputs: a stored fixture film and copies of it with one fault -> the sentences.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";
import { whyNotShown } from "../src/dl/whyNotShown";

test("a film that cannot be shown says why in plain words", () => {
  const film = { ...loadFixtureFilm("fixture-canvas-a"), chapters: ["One"] }, shots = film.shots.map((shot, i) => ({ ...shot, move: i === 0 ? ("cut" as const) : ("pan" as const) }));
  assert.equal(whyNotShown(film), null);
  assert.equal(whyNotShown({ ...film, voiceover: undefined }), null);
  assert.equal(whyNotShown({ ...film, captions: "captions.vtt" }), "AIDeos cannot read this part of the film: the captions. An older version may have written it.");
  assert.equal(whyNotShown({ ...film, captions: "captions.vtt", voiceover: 3 }), "AIDeos cannot read these parts of the film: the voice, the captions. An older version may have written them.");
  assert.equal(whyNotShown({ ...film, chapters: ["One", "Two", "Three"], shots }), 'These chapters have no scene: "Two", "Three". A chapter begins where a scene starts with a cut.');
  assert.equal(whyNotShown({ ...film, shots: [{ ...shots[0], dur: 2, start: undefined, end: undefined }] }), "The film is shorter than 8.3 seconds.");
});
