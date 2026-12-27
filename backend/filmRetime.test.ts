/**
 * File Description: Tests for a film that gets a new voice as a whole: its scenes say the new words, a line somebody changed in the film by hand stays, and a voice too short for a film is refused with the reason while film, voice, captions and script stay as they were (decision of 2026-12-27).
 * Inputs and outputs: a small film in a throwaway folder, the real Studio with a stand-in voice, and a made-up recording of the owner -> checks on the answers and on the files.
 * Used by: npm test.
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { buildTimeline } from "../src/dl/camera";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../src/dl/convertFilm";
import { encodeWav } from "./pcm";
import { retimeFilm } from "./filmRetime";
import { ensureGenerated, FILMS_DIR, readFilm, readStoredFilm, readUneditedFilm, writeFilm } from "./pipeline/filmStore";
import { attachVoiceBoothTake } from "./preview/voiceBoothRoutes";
import { voiceOfChoiceChildEnv } from "./testSupport/fakeVcd";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";
import { startEditor } from "./testSupport/studioDriver";
import { writeFixtureFilm } from "./testSupport/writeFixtureFilm";
import { trimLayerClipEdge } from "./timeline/layer_engine";
import { getVideosDir } from "./videoPackageLoader";

const RATE = 48000;
const FILES = ["film.json", "script.md", "voiceover.wav", "voiceover_words.json", "captions.vtt", "narration.json", "design/unedited-film.json"];
// A script with one spoken line for each scene.
const scriptOf = (lines: string[]) => lines.map((line, i) => `## Part ${i + 1}\n\n[NARRATION]\n${line}\n`).join("\n");
// A line long enough for a scene of its own.
const line = (what: string) => `Now the ${what} moves slowly over the whole table, and everybody in the room looks at it for a while.`;

// A film of three scenes with an earlier voice and the record of what AIDeos made; the last scene's line was changed in the film since.
function spokenFilm(t: test.TestContext, slug: string) {
  const base = loadFixtureFilm("fixture-canvas-a"), pkg = path.join(getVideosDir(), slug);
  t.after(() => {
    fs.rmSync(pkg, { recursive: true, force: true });
    fs.rmSync(path.join(FILMS_DIR, `${slug}.ts`), { force: true });
    // A save in the Studio made this film the open one.
    ensureGenerated();
  });
  const shots = [0, 1, 2].map((i) => ({ ...base.shots[Math.min(i, base.shots.length - 1)], id: `s${i}`, dur: 6, scriptText: `Old line ${i}.`, ...(i === 0 ? { move: "cut" as const } : {}) }));
  const film = { ...base, id: slug, shots, voiceover: { src: `videos/${slug}/voiceover.wav`, volume: 1, durationSec: 18 } };
  writeFixtureFilm(slug, film, { uneditedFilm: film });
  writeFixtureFilm(slug, { ...film, shots: shots.map((shot, i) => (i === 2 ? { ...shot, scriptText: "By hand." } : shot)) });
  fs.writeFileSync(path.join(pkg, "script.md"), scriptOf(["Old line 0.", "Old line 1.", "Old line 2."]));
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), encodeWav(new Float32Array(18 * RATE), RATE));
  fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words: [] }));
  fs.writeFileSync(path.join(pkg, "captions.vtt"), "WEBVTT\n");
  const files = () => FILES.map((name) => (fs.existsSync(path.join(pkg, name)) ? fs.readFileSync(path.join(pkg, name), "base64") : null));
  const words = () => readFilm(slug)!.shots.map((shot) => shot.scriptText);
  return { pkg, files, words };
}

test("the Studio's voice button gives the scenes the new words, and refuses a voice too short for a film with nothing changed", async (t) => {
  const slug = `new-voice-${process.pid}`, { files, words } = spokenFilm(t, slug);
  const env = { NODE_OPTIONS: `${voiceOfChoiceChildEnv().NODE_OPTIONS} --import ${JSON.stringify(path.join(__dirname, "testSupport/fakeKokoroPreload.mjs"))}`, AIDEOS_KOKORO: "1" };
  const earlier = { NODE_OPTIONS: process.env.NODE_OPTIONS, AIDEOS_KOKORO: process.env.AIDEOS_KOKORO };
  Object.assign(process.env, env);
  t.after(() => Object.entries(earlier).forEach(([key, value]) => (value === undefined ? delete process.env[key] : (process.env[key] = value))));
  const server = await startEditor(getVideosDir());
  t.after(() => server.stop());
  const speak = async (lines: string[]) => {
    const response = await fetch(new URL("/api/generate-voiceover", server.url), {
      method: "POST", headers: { "content-type": "application/json", origin: new URL(server.url).origin },
      body: JSON.stringify({ projectId: slug, voice: "kokoro-af_heart", script: scriptOf(lines) }),
    });
    return { status: response.status, body: (await response.json()) as { error?: string; code?: string; film?: { shots: Array<{ scriptText?: string }> } } };
  };

  const before = files();
  const short = await speak(["One.", "Two.", "Three."]);
  assert.deepEqual([short.status, short.body.code], [422, "voice_not_used"]);
  assert.match(short.body.error!, /This voice is \d+\.\d s long, and a film has to last at least 8\.3 s\. Nothing was changed/);
  assert.deepEqual(files(), before);

  const first = await speak(["cat", "dog", "bird"].map(line));
  assert.equal(first.status, 200, JSON.stringify(first.body.error));
  assert.deepEqual(words(), [line("cat"), line("dog"), "By hand."]);
  assert.deepEqual(first.body.film!.shots.map((shot) => shot.scriptText), words());
  // What the Studio wrote itself is no change by hand, so the next voice replaces it again.
  assert.equal((await speak(["cup", "dog", "plate"].map(line))).status, 200);
  assert.deepEqual(words(), [line("cup"), line("dog"), "By hand."]);
  assert.deepEqual(readUneditedFilm(slug)!.shots.map((shot) => shot.scriptText), [line("cup"), line("dog"), "Old line 2."]);

  // The owner moves the last scene away from the others, then makes a new voice: every scene fits it, and Undo, which saves the film from before, brings the voice of that film back.
  const { film: still, rev } = readStoredFilm(slug)!, moved = convertFilmToLayeredFilm(still);
  moved.clips.find(({ id }) => id === "clip-anim-s2")!.position += 2;
  writeFilm(slug, convertLayeredFilmToFilm(moved, still), { owner: true, baseRev: rev });
  const byHand = readStoredFilm(slug)!.film, then = files();
  assert.equal((await speak(["lamp that nobody ever lit", "dog", "plate"].map(line))).status, 200);
  const film = readStoredFilm(slug)!, spoken = buildTimeline(film.film);
  assert.ok(Math.abs(spoken[2].to / film.film.fps - film.film.voiceover!.durationSec!) < 0.05, JSON.stringify(spoken.map(({ from, to }) => [from, to])));
  assert.deepEqual(spoken.slice(1).map(({ from }) => from), spoken.slice(0, 2).map(({ to }) => to), "the scenes do not follow each other");
  const undo = await fetch(new URL(`/api/films/${slug}`, server.url), { method: "POST", headers: { "content-type": "application/json", origin: new URL(server.url).origin }, body: JSON.stringify({ film: byHand, baseRev: film.rev }) });
  assert.equal(undo.status, 200, await undo.text());
  assert.deepEqual(FILES.filter((_, i) => files()[i] !== then[i]), []);
});

test("a scene trimmed at its left or its right edge lasts as long as its line in a whole new voice, also after the next edit", () => {
  const base = loadFixtureFilm("fixture-canvas-a");
  const film = { ...base, voiceover: undefined, shots: [0, 1, 2].map((i) => ({ ...base.shots[Math.min(i, base.shots.length - 1)], id: `s${i}`, dur: 6 })) };
  const spine = { lines: ["One.", "Two.", "Three."], startOffsets: [0, 5, 12], shotDurations: [5, 7, 4], totalSec: 16 };
  for (const [edge, by] of [["left", 1.5], ["right", -1.5]] as const) {
    const trimmed = convertLayeredFilmToFilm(trimLayerClipEdge(convertFilmToLayeredFilm(film), "clip-anim-s1", edge, by).film, film);
    const { start, end } = trimmed.shots[1];
    assert.equal(end! - start!, 4.5, `the ${edge} edge was not trimmed`);
    const timed = retimeFilm(trimmed, spine, { src: "voiceover.wav", volume: 1 }).film;
    // Any edit by hand writes every place and edge again.
    for (const one of [timed, convertLayeredFilmToFilm(convertFilmToLayeredFilm(timed), timed)]) {
      assert.deepEqual(buildTimeline(one).map(({ from, to }) => [from / one.fps, to / one.fps]), [[0, 5], [5, 12], [12, 16]], `${edge} edge`);
    }
  }
});

test("the owner's own recording: the scenes get its words, and one too short for a film leaves the voice before it", async (t) => {
  const slug = `own-new-voice-${process.pid}`, { pkg, files, words } = spokenFilm(t, slug);
  // Uses a made-up recording of these lines, a tone for every word.
  const use = (lines: string[], id: string) => {
    fs.writeFileSync(path.join(pkg, "script.md"), scriptOf(lines));
    const heard: Array<{ word: string; start: number; end: number }> = [];
    let clock = 0.3;
    for (const said of lines) {
      for (const word of said.split(" ")) heard.push({ word, start: clock, end: (clock += 0.5) - 0.05 });
      clock += 0.6;
    }
    const samples = new Float32Array(Math.round(clock * RATE));
    for (const { start, end } of heard) for (let i = Math.round(start * RATE); i < end * RATE; i += 1) samples[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / RATE);
    const takeId = `long-20261227T120000Z-${id}`, dir = path.join(pkg, "voice-booth/takes", takeId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "master.wav"), encodeWav(samples, RATE));
    fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording" }));
    const before = files();
    return attachVoiceBoothTake({ filmId: slug, takeId, align: () => heard }).then((result) => ({ result, before }));
  };
  const short = await use(["The cat sits here.", "The dog runs fast.", "The bird is gone."], "aaaaa1");
  assert.equal(short.result.captions.status, "waiting");
  assert.match(short.result.captions.message, /a film has to last at least 8\.3 s\. Nothing was changed/);
  assert.deepEqual(files(), short.before);

  const long = await use(["cat", "dog", "bird"].map(line), "aaaaa2");
  assert.equal(long.result.captions.status, "retimed", long.result.captions.message);
  assert.deepEqual(words(), [line("cat"), line("dog"), "By hand."]);
});
