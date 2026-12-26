/**
 * File Description: Verifies the D6 two-bed reel fallback and its restricted role boundaries.
 * Inputs and outputs: Parsed chaptered films and role-matched library metadata -> soundtrack findings.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { parseFilm, type Film } from "../../src/dl/schema";
import { loadAudioLibrary } from "../audioLibrary/library";
import type { AudioLibrary } from "../audioLibrary/schema";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { checkSoundtrack } from "./soundtrack";

// Builds a three-chapter reel whose 33-second delivery needs two 30-second beds.
function reelPair(): Film {
  const base = loadFixtureFilm("fixture-canvas-a");
  const chapters = ["first", "middle", "last"];
  return parseFilm({ ...base, voiceover: undefined, chapters,
    shots: chapters.map((ch, index) => ({ ...base.shots[index], ch, dur: 10, start: undefined, end: undefined })),
    soundtrack: { sections: [
      { role: "reel", item: "reel-bed", from: 0, to: 10, crossfadeSec: 1.5 },
      { role: "reel", item: "reel-bed", from: 10, to: 33, crossfadeSec: 1.5 },
    ] },
  });
}

// Supplies music metadata with a matching reel role and no full-delivery source.
function reelLibrary(): AudioLibrary {
  const library = loadAudioLibrary();
  return { ...library, items: [{ ...library.items[0], id: "reel-bed", roles: ["reel"], durationSec: 30 }] };
}

// Returns the checker's observable messages for the selected delivery format.
function errors(film: Film, library = reelLibrary(), format: "long" | "reel" = "reel"): string[] {
  const findings: Parameters<typeof checkSoundtrack>[1] = [];
  checkSoundtrack(film, findings, { formats: [format], library });
  return findings.map((finding) => finding.message);
}

test("owner rule 2026-12-25: music may start late, stop, change anywhere and use any track; only an overlap fails", () => {
  for (const change of ["none", "off-cut", "gap", "opening", "ending", "other-role", "overlap"]) {
    const film = reelPair();
    assert.ok(film.soundtrack);
    const [first, second] = film.soundtrack.sections;
    if (change === "off-cut") first.to = second.from = 11;
    if (change === "gap") first.to = 7;
    if (change === "opening") first.from = 3;
    if (change === "ending") second.to = 25;
    if (change === "other-role") first.role = "hook";
    if (change === "overlap") first.to = 12;
    const found = errors(film);
    if (change === "overlap") assert.match(found.join("\n"), /overlap/);
    else assert.deepEqual(found, [], change);
  }
});
