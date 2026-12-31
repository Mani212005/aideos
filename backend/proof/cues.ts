/**
 * File Description: Resolve each Cinema cue at each consuming field on the cumulative frame clock.
 * Inputs and outputs: A saved manifest and repeated spoken phrases -> exact frame numbers or named broken references.
 * Used by: backend/journeys/formatReaders.journey.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { saveCinemaManifestAtomic } from "../beatTiming/cinema";
import { parseCinemaManifest } from "../cinema/schema";
import { resolveCinemaTimeline, type ResolvedCinemaTimeline } from "../cinema/cues";
import { loadCinemaManifest } from "../cinema/runner";
import { cueRefSchema, type CueRef } from "../cinema/schema";
import { obligations } from "./inventory";

const time = (sec: number) => ({ kind: "time" as const, sec });
const words = [3, 4].flatMap(start => [
  { word: "blue", start, end: start + 0.2 },
  { word: "sky", start: start + 0.2, end: start + 0.4 },
]);

const references: [CueRef, number][] = [
  [time(4), 4], [time(5), 5],
  [{ kind: "beat", beat: 8, offsetSec: 0.5 }, 4.5],
  [{ kind: "beat", beat: 10, offsetSec: 0.5 }, 5.5],
  [{ kind: "shotStart", shotId: "first", offsetSec: 4 }, 4],
  [{ kind: "shotEnd", shotId: "first", offsetSec: 4 }, 5],
  [{ kind: "afterShot", shotId: "first", offsetSec: 4 }, 5],
];
for (const occurrence of [1, 2]) {
  for (const anchor of ["start", "end"] as const) {
    const common = { occurrence, anchor, offsetSec: 0.5 };
    const start = 2.5 + occurrence;
    references.push(
      [{ kind: "word", word: "blue", ...common }, start + (anchor === "end" ? 0.2 : 0)],
      [{ kind: "phrase", phrase: "blue sky", ...common }, start + (anchor === "end" ? 0.4 : 0)],
    );
  }
}

const readers = {
  "shots[].startCue": t => t.shots[2].startFrame,
  "shots[].endCue": t => t.shots[1].endFrame,
  "shots[].camera[].startCue": t => t.cameraMoves[0].startFrame,
  "shots[].camera[].endCue": t => t.cameraMoves[0].endFrame,
  "contacts[].cue": t => t.contacts[0].frame,
  "audioCues[].cue": t => t.audioCues[0].frame,
  "captions[].startCue": t => t.captions[0].startFrame,
  "captions[].endCue": t => t.captions[0].endFrame,
} satisfies Record<string, (t: ResolvedCinemaTimeline) => number>;

function manifest(field: string, cue: CueRef) {
  const at = (name: string, fallback: number) => field === name ? cue : time(fallback);
  const camera = { move: "push", startCue: at("shots[].camera[].startCue", 1), endCue: at("shots[].camera[].endCue", 9) };
  const endCue = field === "shots[].endCue" ? cue : undefined;
  const startCue = endCue ? { kind: "afterShot", shotId: "body" } : at("shots[].startCue", 10);
  return {
    schema: "aideos.cinema/1", id: "clock", title: "Blue sky", scene: "cartridge-swap", fps: 30, score: { bpm: 120 },
    shots: [
      { id: "first", ground: "ink", startCue: time(0), endCue: time(1) },
      { id: "body", ground: "cream", startCue: time(1), endCue, camera: field.includes("camera") ? [camera] : [] },
      { id: "last", ground: "ink", startCue, endCue: time(12) },
    ],
    contacts: [{ id: "hit", shotId: "body", cue: at("contacts[].cue", 2) }],
    audioCues: [{ id: "click", kind: "foley", role: "click", cue: at("audioCues[].cue", 2) }],
    captions: [{ id: "line", text: "Blue sky", startCue: at("captions[].startCue", 2), endCue: at("captions[].endCue", 9), extendTailSec: 0 }],
  };
}

export function checkCues(root: string) {
  const file = path.join(root, "manifest.json");
  const keys = new Set<string>();
  for (const [field, read] of Object.entries(readers)) {
    const key = "cinema." + field;
    const resolve = (cue: CueRef) => {
      fs.writeFileSync(file, JSON.stringify(manifest(field, cue)));
      return read(resolveCinemaTimeline(loadCinemaManifest(file), words));
    };
    for (const [cue, sec] of references) {
      assert.equal(resolve(cue), Math.round(sec * 30), `${key}: ${JSON.stringify(cue)}`);
      if ("shotId" in cue) {
        const missing = { ...cue, shotId: "missing" };
        if (field === "shots[].endCue") {
          const bad = parseCinemaManifest(manifest(field, missing), { onNotice: () => {} });
          const before = fs.readFileSync(file);
          assert.throws(() => saveCinemaManifestAtomic(file, bad), /Could not resolve endCue.*missing.*body/i, key);
          assert.deepEqual(fs.readFileSync(file), before, key);
        }
        assert.throws(() => resolve(missing), /resolve/i, key);
      }
      if ("occurrence" in cue) assert.throws(() => resolve({ ...cue, occurrence: 3 }), /not found/i, key);
      for (const path of obligations(key, cueRefSchema, cue)) keys.add(path);
    }
    keys.add(key);
  }
  return keys;
}
