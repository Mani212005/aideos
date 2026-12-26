/**
 * File Description: Checks design review frame selection against the narrated cut.
 * Inputs and outputs: Four fixture shots and a longer voiceover -> wide and reel frame numbers.
 * Used by: the unit test suite.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { silentFilm } from "../testSupport/fixtureFilms";
import { reviewStillPicks } from "./stills";

test("review stills follow the narration-scaled shot boundaries in both formats", () => {
  const film = silentFilm();
  film.fps = 30;
  film.shots = [3, 2, 4, 3].map((dur, i) => ({ ...film.shots[0], id: String(i), dur, start: undefined, end: undefined }));
  film.voiceover = { src: "voiceover.wav", volume: 1, durationSec: 24 };
  // At twice the scripted duration the shots span 0-180, 180-300, 300-540 and 540-720.
  const picks = reviewStillPicks(film);
  assert.deepEqual(picks.filter(p => p.composition === "Long").map(p => p.frame), [99, 246, 432, 639]);
  assert.deepEqual(picks.filter(p => p.composition === "Reel").map(p => p.frame), [99, 432, 639]);
});
