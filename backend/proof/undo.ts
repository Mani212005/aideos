/**
 * File Description: Exercise recorded timing changes through the film and Cinema undo readers.
 * Inputs and outputs: An untouched change and a later edit -> restored timing or preserved edit.
 * Used by: backend/journeys/formatReaders.journey.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { withoutCinemaBeatTiming } from "../beatTiming/cinema";
import { withoutBeatTiming } from "../beatTiming/record";
import { loadCinemaManifest } from "../cinema/runner";
import { readStoredFilm, writeFilm, readFilm } from "../pipeline/filmStore";
import { sha256Hex } from "../sha256";

export function checkUndo(root: string) {
  const slug = "code-cards";
  const manifestPath = path.join(root, "timed.json");
  const keys = new Set<string>();
  for (const edited of [false, true]) {
    const { film, rev } = readStoredFilm(slug)!;
    const length = edited ? 3.5 : 3;
    film.shots[0].dur = length;
    film.captions = edited ? "off" : "bottom";
    film.beatTiming = {
      cuts: [],
      changed: [{ at: `shots/#${film.shots[0].id}/dur`, was: 2.5, now: 3 }],
      captions: { was: null, wrote: sha256Hex("bottom") },
    };
    writeFilm(slug, film, { owner: true, baseRev: rev });
    const restored = withoutBeatTiming(readFilm(slug)!);
    assert.equal(restored.shots[0].dur, edited ? 3.5 : 2.5);
    assert.equal(restored.captions, edited ? "off" : undefined);
    assert.equal(restored.beatTiming, undefined);

    fs.writeFileSync(manifestPath, JSON.stringify({
      schema: "aideos.cinema/1", id: "timing", title: "Timing", scene: "cartridge-swap",
      shots: [{ id: "first", ground: "ink", startCue: { kind: "time", sec: 0 } },
        { id: "next", ground: "cream", startCue: { kind: "time", sec: length } }],
      beatTiming: { cuts: [], changed: [{ at: "shots/#next/startCue/sec", was: 2.5, now: 3 }] },
    }));
    const manifest = withoutCinemaBeatTiming(loadCinemaManifest(manifestPath));
    assert.deepEqual(manifest.shots[1].startCue, { kind: "time", sec: edited ? 3.5 : 2.5 });
    assert.equal(manifest.beatTiming, undefined);
  }
  for (const name of ["film", "cinema"]) {
    for (const suffix of ["", ".changed", ".changed[].at", ".changed[].was", ".changed[].now"]) {
      keys.add(name + ".beatTiming" + suffix);
    }
  }
  for (const suffix of ["", ".was", ".wrote"]) keys.add("film.beatTiming.captions" + suffix);
  return keys;
}
