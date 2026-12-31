/**
 * File Description: A made-up film over a made-up track whose pitch tells the time, exported for real: a start the design chose is the one heard, and without one the track still ends with the film.
 * Inputs and outputs: hello-scene, a rising tone in place of a music track and a design soundtrack -> the exported sound compared with the track.
 * Used by: npm test (node --test glob over backend/**).
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../src/dl/convertFilm";
import { deliveryTimeline } from "../src/dl/delivery";
import type { Film } from "../src/dl/schema";
import { loadAudioLibrary } from "./audioLibrary/library";
import { resolveSoundtrack } from "./designSpec/soundtrack";
import { emitFilmIr, nativeBinaryProblem, nativeRendererBinary, stageRenderPackage } from "./nativeRenderer";
import { encodeWav } from "./pcm";
import { readFilm } from "./pipeline/filmStore";
import { cuesOfFilm } from "./sceneKit/timing";
import { helloScene } from "./testSupport/fixtureFilms";
import { getVideosDir } from "./videoPackageLoader";

const RATE = 8000;
const TRACK = "test-music-a";

// A tone that climbs 10 Hz every second, so any half second of it stands at one place in the track.
function risingTone(seconds: number): Float32Array {
  return Float32Array.from({ length: seconds * RATE }, (_, i) => {
    const t = i / RATE;
    return 0.3 * Math.sin(2 * Math.PI * (100 * t + 5 * t * t));
  });
}

// How alike two windows are, the best over a few milliseconds of codec delay.
function likeness(heard: Float32Array, track: Float32Array, atSec: number): number {
  let best = 0;
  for (let lag = -400; lag <= 400; lag++) {
    const start = Math.round(atSec * RATE) + lag;
    let dot = 0, a = 0, b = 0;
    for (let i = 0; i < heard.length; i++) {
      const x = heard[i], y = track[start + i] ?? 0;
      dot += x * y; a += x * x; b += y * y;
    }
    if (a && b) best = Math.max(best, dot / Math.sqrt(a * b));
  }
  return best;
}

test("the exported sound plays the start the design chose, and without one still ends with the film", { skip: nativeBinaryProblem() ?? false }, async (t) => {
  const item = loadAudioLibrary().items.find((one) => one.id === TRACK)!;
  const track = risingTone(item.durationSec);
  const file = path.join(getVideosDir(), ".audio-library", `${TRACK}.wav`);
  fs.rmSync(file, { force: true }); // it may link to the shared synthetic library
  fs.writeFileSync(file, encodeWav(track, RATE));

  helloScene("music-start");
  const film = readFilm("music-start")!;
  const { totalFrames } = deliveryTimeline(film, "long");
  const lengthSec = totalFrames / film.fps;
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "music-start-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));

  // Renders the film with one music section and returns half a second of its sound, two seconds in.
  const heard = async (name: string, was?: { offsetSec: number }, offsetSec?: number): Promise<Float32Array> => {
    const soundtrack = resolveSoundtrack({ sections: [{ role: "explain", item: TRACK, start: 0, end: "end", ...(offsetSec === undefined ? {} : { offsetSec }) }], sfx: [] }, cuesOfFilm(film, []), film);
    if (was) soundtrack.sections[0] = { ...soundtrack.sections[0], offsetSec: was.offsetSec };
    const mp4 = path.join(out, `${name}.mp4`);
    // The export's own emitter and renderer, without the delivery gate: this bare film has no effects or ground.
    const irPath = stageRenderPackage(emitFilmIr({ ...film, soundtrack } as Film, "long"), path.join(out, name));
    execFileSync(nativeRendererBinary(), ["video", irPath, "--package", path.join(out, name), "--format", "long", "--out", mp4, "--profile", "draft", "--threads", "2"], { stdio: "pipe" });
    const pcm = execFileSync("ffmpeg", ["-v", "error", "-ss", "2", "-t", "0.5", "-i", mp4, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 24 });
    return new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
  };

  const chosen = await heard("chosen", undefined, 12.42);
  assert.ok(likeness(chosen, track, 12.42 + 2) > 0.9, "the sound two seconds in is not the track two seconds after the chosen start");
  // A film saved before has a number there and no choice: it sounds as it did.
  const stored = await heard("stored", { offsetSec: 12.42 });
  assert.ok(likeness(stored, track, item.durationSec - lengthSec + 2) > 0.9, "a film from before sounds different");
  const timed = await heard("timed");
  assert.ok(likeness(timed, track, item.durationSec - lengthSec + 2) > 0.9, "without a chosen start the music no longer ends with the film");
});

test("a design's start is a choice, the engine's own ending copied into it is not, and moving a clip's start is one", () => {
  helloScene("music-choice");
  const film = readFilm("music-choice")!;
  const item = loadAudioLibrary().items.find((one) => one.id === TRACK)!;
  const resolve = (offsetSec?: number, before: Film = film) => resolveSoundtrack({ sections: [{ role: "explain", item: TRACK, start: 0, end: "end", ...(offsetSec === undefined ? {} : { offsetSec }) }], sfx: [] }, cuesOfFilm(before, []), before);
  const own = resolve();
  assert.equal(own.sections[0].startChosen, undefined);
  assert.equal(resolve(own.sections[0].offsetSec).sections[0].startChosen, undefined, "the engine's own number became a choice");
  assert.equal(resolve(12.42).sections[0].startChosen, true);
  assert.equal(resolve(0).sections[0].startChosen, true);
  // The film was longer when the Studio copied the ending; it is still not a choice.
  const longer = { ...own.sections[0], to: own.sections[0].to + 7, offsetSec: item.durationSec - (own.sections[0].to + 7) };
  assert.equal(resolve(longer.offsetSec, { ...film, soundtrack: { ...own, sections: [longer] } }).sections[0].startChosen, undefined);

  const scored: Film = { ...film, soundtrack: own };
  const layered = convertFilmToLayeredFilm(scored);
  assert.equal(convertLayeredFilmToFilm(layered, scored).soundtrack!.sections[0].startChosen, undefined);
  const moved = { ...layered, clips: layered.clips.map((clip) => (clip.id === "clip-music-section-0" ? { ...clip, start: 3, end: clip.end - clip.start + 3 } : clip)) };
  const saved = convertLayeredFilmToFilm(moved, scored).soundtrack!.sections[0];
  assert.deepEqual([saved.offsetSec, saved.startChosen], [3, true]);
});
