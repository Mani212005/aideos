/**
 * File Description: Covers the default scorer's music choice end to end on a fixture film: the bed that leaves the voice room is chosen for every act, no bed plays twice in one film, and the same film and library always give the same score.
 * Inputs and outputs: a fixture film and the cached synthetic library with measured profiles -> the scored film's music sections.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { loadAudioLibrary } from "./audioLibrary/library";
import type { AudioLibrary } from "./audioLibrary/schema";
import { scoreDefaultSoundtrack } from "./defaultSoundtrack";
import { silentFilm } from "./testSupport/fixtureFilms";

// The cached synthetic beds with measurements: a roomy one, a middling one and a crowded one with a swell (the seeded hash alone would pick b for the long hook and the reel).
function measuredLibrary(): AudioLibrary {
  const library = loadAudioLibrary();
  const profiles: Record<string, NonNullable<AudioLibrary["items"][number]["profile"]>> = {
    "test-music-a": { midrangeDb: -13, swells: [] },
    "test-music-b": { midrangeDb: -2, swells: [{ startSec: 5, endSec: 10, riseDb: 16 }] },
    "test-music-c": { midrangeDb: -5, swells: [] },
  };
  return { ...library, items: library.items.map((item) => (profiles[item.id] ? { ...item, profile: profiles[item.id] } : item)) };
}

test("the default score leaves the voice room: the roomy bed opens the film, the next best follows, the crowded swelling bed is never used", () => {
  const library = measuredLibrary();
  const long = scoreDefaultSoundtrack(silentFilm(), "long", library).soundtrack!.sections;
  assert.deepEqual(long.map((section) => section.item), ["test-music-a", "test-music-c"], "no bed plays twice, so the second act takes the next best");
  const reel = scoreDefaultSoundtrack(silentFilm(), "reel", library).soundtrack!.sections;
  assert.deepEqual(reel.map((section) => section.item), ["test-music-a"]);
});

test("the same film and library always give the same score", () => {
  const library = measuredLibrary();
  const first = scoreDefaultSoundtrack(silentFilm(), "long", library).soundtrack!.sections;
  assert.deepEqual(scoreDefaultSoundtrack(silentFilm(), "long", library).soundtrack!.sections, first);
});

test("a short multi-chapter wide film whose chapters are shorter than the 3 s crossfade falls back to one continuous track", () => {
  const library = measuredLibrary();
  const base = silentFilm();
  const shortWide = {
    ...base,
    id: "short-wide-3ch",
    voiceover: base.voiceover ? { ...base.voiceover, durationSec: 15 } : undefined,
    chapters: ["Lift", "Drag", "Balance"],
    shots: [
      { ...base.shots[0], id: "s1", ch: "Lift", dur: 2.5 },
      { ...base.shots[0], id: "s2", ch: "Drag", dur: 5 },
      { ...base.shots[0], id: "s3", ch: "Balance", dur: 7.5 },
    ],
  };
  const sections = scoreDefaultSoundtrack(shortWide, "long", library).soundtrack!.sections;
  assert.equal(sections.length, 1, "falls back to one continuous track when chapters are shorter than the crossfade");
  assert.equal(sections[0].role, "hook");
  assert.equal(sections[0].from, 0);
});
