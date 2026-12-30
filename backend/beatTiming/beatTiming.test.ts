/**
 * File Description: Covers cutting on the beat (first mate, 2026-12-25): with the option off nothing differs from a film without the feature; with it on, a cut moves only inside its own silence, at most 0.25 s and never into a word, the captions stay with the voice, and the ending of the music never moves. Also covers who may write what: a cut moved to the beat is AIDeos's own work and never blocks a rebuild, and `aideos beat` and the Short that follows it never write over somebody else's change.
 * Inputs and outputs: generated cut, word and beat positions, and a narrated fixture film with synthetic tracks whose beat is written beside them -> the planned moves and the prepared film.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Command } from "commander";
import { mixSections } from "../../src/dl/audio/sectionMixer";
import { buildTimeline } from "../../src/dl/camera";
import { generateWordsFromFilm } from "../../src/dl/captionsParser";
import { deliveryTimeline } from "../../src/dl/delivery";
import type { Film } from "../../src/dl/schema";
import { beatFilePath } from "../audioLibrary/beats";
import { loadAudioLibrary } from "../audioLibrary/library";
import { prepareDefaultSoundtrack, scoreDefaultSoundtrack } from "../defaultSoundtrack";
import { buildDesign } from "../designSpec/build";
import { changeFilm, readFilm, readStoredFilm, remakeFilm, writeFilm } from "../pipeline/filmStore";
import { recordReelStatus } from "../reelCut/build";
import { readReelFilm, reelSourceFingerprint, writeReelFilm } from "../reelCut/store";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { forAll, pick, randFloat, randInt, type Rand } from "../testSupport/propertyTest";
import { getVideosDir } from "../videoPackageLoader";
import { setBeatCuts, withoutBeatTiming } from "./record";
import { shortAfterSave } from "./reel";
import { registerBeatCommand } from "./cli";
import { mapFrames, planBeats, type BeatPlanInput, type Span } from "./plan";
import { encodeWav } from "../pcm";
import { parseFilm } from "../../src/dl/schema";
import { loadCinemaManifest, loadTimedWords } from "../cinema/runner";
import { parseCinemaManifest } from "../cinema/schema";
import { resolveCinemaTimeline } from "../cinema/cues";
import { applyBeatTiming, beatDistances } from "./apply";
import { applyCinemaBeatTiming, cinemaBeatDistances, withoutCinemaBeatTiming } from "./cinema";
import { planCinema } from "../pipeline/cinema";
import { REPO_ROOT } from "../paths";

const FPS = 30;
/** The package the test film lives in. */
const SLUG = "beat-cuts-test";
const SAMPLE_RATE = 16000;
/** Seconds of silence each scene of the test film opens and closes with, so every cut sits in a pause of 0.7 s. */
const OPENING_SEC = 0.3;
const CLOSING_SEC = 0.4;

interface TimedWord { word: string; start: number; end: number }

// Writes narration as a tone under every word and true silence between them.
function writeNarration(file: string, words: TimedWord[], seconds: number): void {
  const samples = new Float32Array(Math.round(seconds * SAMPLE_RATE));
  for (const { start, end } of words) {
    for (let i = Math.round(start * SAMPLE_RATE); i < Math.min(samples.length, Math.round(end * SAMPLE_RATE)); i++) {
      samples[i] = (9000 / 32767) * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE);
    }
  }
  fs.writeFileSync(file, encodeWav(samples, SAMPLE_RATE));
}

// Builds a narrated film of two chapters with its measured words beside the voice, and gives every synthetic track a steady beat.
function narratedFilm(): { film: Film; words: TimedWord[] } {
  const base = loadFixtureFilm("fixture-canvas-a");
  const { captions: _captions, ...rest } = base;
  const shots = base.shots.map((shot, i) => ({ ...shot, scriptText: "the picture changes when the music does", ch: i < 2 ? "One" : "Two" }));
  const words: TimedWord[] = [];
  let clock = 0;
  for (const shot of shots) {
    const said = shot.scriptText.split(" "), from = clock + OPENING_SEC, each = (shot.dur - OPENING_SEC - CLOSING_SEC) / said.length;
    said.forEach((word, i) => words.push({ word, start: from + i * each, end: from + (i + 1) * each }));
    clock += shot.dur;
  }
  const folder = path.join(getVideosDir(), SLUG);
  fs.mkdirSync(folder, { recursive: true });
  writeNarration(path.join(folder, "voiceover.wav"), words, clock);
  fs.writeFileSync(path.join(folder, "voiceover_words.json"), JSON.stringify({ words }));
  for (const item of loadAudioLibrary().items.filter((one) => one.id.startsWith("test-music-"))) {
    const beat = { bpm: 96, firstBeatSec: 0.21, heard: [[0, item.durationSec]] };
    fs.writeFileSync(beatFilePath(item), JSON.stringify({ schema: "aideos.track-beat/1", item: item.id, sha256: item.sha256, beat }));
  }
  return { film: { ...rest, id: SLUG, chapters: ["One", "Two"], shots, voiceover: { src: `videos/${SLUG}/voiceover.wav`, volume: 1, durationSec: clock } } as Film, words };
}

// Draws words with pauses between them, cuts in those pauses (now and then well inside a word), and music with any tempo.
function drawPlan(rand: Rand): BeatPlanInput {
  const fps = pick(rand, [24, 30, 60]);
  const speech: Span[] = [], cuts: number[] = [];
  let clock = randInt(rand, 0, fps), lastCut = 0;
  for (let i = randInt(rand, 5, 40); i > 0; i--) {
    const word = { from: clock, to: clock + randInt(rand, 3, fps) };
    const pause = randInt(rand, 0, fps);
    speech.push(word);
    clock = word.to + pause;
    const cut = word.to - word.from >= 6 && rand() < 0.15 ? Math.round((word.from + word.to) / 2) : randInt(rand, word.to, clock);
    if (rand() < 0.5 && cut - lastCut >= fps) { cuts.push(cut); lastCut = cut; }
  }
  const end = clock + fps, middle = randInt(rand, 1, end - 1);
  const music = [{ from: 0, to: middle }, { from: middle, to: end }].map((span, i) => ({
    ...span, beatFrame: span.from + randFloat(rand, 0, fps), framesPerBeat: (60 / randFloat(rand, 70, 160)) * fps,
    heard: [{ from: 0, to: end }], shift: i === 1 ? { min: 0, max: 0 } : { min: -randInt(rand, 0, fps), max: randInt(rand, 0, fps) },
  }));
  return { fps, cuts, end, changes: Array.from({ length: randInt(rand, 0, 12) }, () => randInt(rand, 1, end - 1)), speech, music };
}

test("off: nothing differs from a film without the feature", async () => {
  const { film } = narratedFilm();
  assert.equal(setBeatCuts(film, false), film);
  assert.equal(withoutBeatTiming(film), film);
  const complete: Film = { ...film, production: { music: "off", sfx: "off" } };
  assert.equal(await prepareDefaultSoundtrack(complete, "long"), complete, "a film that lacks nothing comes back as the same object");
  const prepared = await prepareDefaultSoundtrack(film, "long");
  assert.deepEqual(prepared, scoreDefaultSoundtrack(film, "long"), "the default score alone, with nothing added");
  assert.doesNotMatch(JSON.stringify(prepared), /beatTiming|beatShiftFrames|cutOnBeat/, "no trace of the option");
});

test("on: a cut moves only inside its own silence, at most 0.25 s, never into a word and only to gain a beat, and nothing timed to a word moves", () => {
  let moved = 0;
  forAll("beat plan", drawPlan, (input) => {
    const plan = planBeats(input);
    let last = 0;
    for (const { frame, moved: to, reason } of plan.cuts) {
      assert.ok(Math.abs(to - frame) <= 0.25 * input.fps, `cut ${frame} moved to ${to}`);
      const [lo, hi] = [Math.min(frame, to), Math.max(frame, to)];
      if (to !== frame) {
        moved++;
        assert.ok(!input.speech.some((word) => word.from < hi && word.to > lo), `cut ${frame} crossed speech on its way to ${to}`);
      }
      const index = frame < input.music[0].to ? 0 : 1, music = input.music[index];
      // Says how many frames a cut at this place is from the nearest beat, with the music where the plan puts it.
      const offBeat = (at: number) => {
        const beats = (at - (music.beatFrame - plan.shifts[index])) / music.framesPerBeat;
        return Math.abs(beats - Math.round(beats)) * music.framesPerBeat;
      };
      if (!reason) assert.ok(offBeat(to) <= 0.045 * input.fps + 1e-6, `cut ${to} is called on the beat and is not`);
      if (to !== frame) assert.ok(offBeat(frame) > 0.045 * input.fps - 1e-6 && !reason, `cut ${frame} moved to ${to} and gained no beat`);
      assert.ok(to > last, "cuts keep their order");
      last = to;
    }
    // A cut or change within one frame of the start or end of a word sits on that edge, and that edge moves with it.
    const spoken = input.speech.flatMap((word) => [word.from, Math.round((word.from + word.to) / 2), word.to]).filter((frame) => !plan.moves.some((move) => Math.abs(move.from - frame) <= 1));
    const map = mapFrames(spoken, plan.moves, input);
    if (map) for (const frame of spoken) assert.equal(map.get(frame), frame, `picture timed to the word at ${frame} moved`);
  }, { cases: 500 });
  assert.ok(moved > 500, `the cases must really move cuts (${moved})`);
});

test("on: the cuts of a film land on the beat, the captions stay on the voice, and switching off gives the film back", async () => {
  const { film, words } = narratedFilm();
  const off = await prepareDefaultSoundtrack(film, "long");
  const on = await prepareDefaultSoundtrack(setBeatCuts(film, true), "long", () => {});
  const starts = (one: Film) => buildTimeline(one, one.voiceover?.durationSec).slice(1).map((shot) => shot.from);
  assert.notDeepEqual(starts(on), starts(off), "the film must really move for this to mean anything");
  starts(on).forEach((frame, i) => {
    assert.ok(Math.abs(frame - starts(off)[i]) <= 0.25 * FPS);
    assert.ok(!words.some((word) => word.start * FPS < frame - 0.5 && word.end * FPS > frame + 0.5), `cut ${frame} is inside a word`);
  });
  assert.ok(on.beatTiming!.cuts.some((cut) => cut.why === undefined), "at least one cut is on a beat");
  const shown = generateWordsFromFilm(on);
  assert.equal(shown.length, words.length);
  shown.forEach((word, i) => assert.ok(Math.abs(word.startFrame - words[i].start * FPS) <= 1, `caption "${word.text}" at ${word.startFrame} left the voice`));
  assert.deepEqual(withoutBeatTiming(on), setBeatCuts(off, true));
});

test("on: the last track keeps its place, so the film still closes on its last note", async () => {
  const { film } = narratedFilm();
  const prepared = [await prepareDefaultSoundtrack(film, "long"), await prepareDefaultSoundtrack(setBeatCuts(film, true), "long", () => {})];
  // Returns the source frame of the last track that plays as the film ends.
  const lastNote = (one: Film) => { const [mixed] = mixSections(one.soundtrack!, deliveryTimeline(one, "long")).slice(-1); return mixed.trimBefore + mixed.durationInFrames; };
  const [off, on] = prepared;
  assert.ok(on.soundtrack!.sections.length > 1 && on.beatTiming, "the film must have a last track of its own and moved cuts");
  assert.equal(lastNote(on), lastNote(off));
  assert.equal(on.soundtrack!.sections.slice(-1)[0].beatShiftFrames, undefined);
  const forced: Film = { ...on, soundtrack: { ...on.soundtrack!, sections: on.soundtrack!.sections.map((section, i, all) => (i === all.length - 1 ? { ...section, beatShiftFrames: -12 } : section)) } };
  assert.equal(lastNote(forced), lastNote(off), "a shift saved on the last track by an earlier version is not played");
});

// Puts the narrated film into an empty package, made by AIDeos and scored, with its cuts where the script puts them.
async function storedFilm(): Promise<Film> {
  fs.rmSync(path.join(getVideosDir(), SLUG), { recursive: true, force: true });
  const { film } = narratedFilm();
  remakeFilm(SLUG, film);
  await changeFilm(SLUG, (one) => prepareDefaultSoundtrack(one, "long", () => {}), { owner: false, generated: true });
  return film;
}

// Saves a change the way the Studio does.
function ownerSaves(change: (film: Film) => Film): void {
  const { film, rev } = readStoredFilm(SLUG)!;
  writeFilm(SLUG, change(film), { owner: true, baseRev: rev });
}

// Runs `aideos beat` as the command line does.
async function beatCommand(state: "on" | "off"): Promise<void> {
  const program = new Command(), say = console.log;
  registerBeatCommand(program);
  console.log = () => {};
  try { await program.parseAsync(["beat", SLUG, state], { from: "user" }); } finally { console.log = say; }
}

// Lets somebody else save while the beat is being worked out: at the first look at a track's beat.
async function whileWorking(save: () => void, work: () => Promise<void>): Promise<void> {
  const read = fs.readFileSync;
  let saved = false;
  fs.readFileSync = ((...input: Parameters<typeof fs.readFileSync>) => {
    if (!saved && String(input[0]).endsWith(".beat.json")) { saved = true; save(); }
    return read(...input);
  }) as typeof fs.readFileSync;
  try { await work(); } finally { fs.readFileSync = read; }
  assert.ok(saved, "the other save must land while the command works");
}

test("a cut moved to the beat is not an edit: the script can time the film anew, and what the owner changed stays", async () => {
  // The switch can be set by a production run (AIDeos's own write) and by the owner on the command line.
  const ways = [
    () => changeFilm(SLUG, (one) => prepareDefaultSoundtrack(setBeatCuts(one, true), "long", () => {}), { owner: false, generated: true }),
    () => beatCommand("on"),
  ];
  for (const switchOn of ways) {
    const film = await storedFilm();
    await switchOn();
    assert.ok(readFilm(SLUG)!.beatTiming, "the cuts must really have moved");
    ownerSaves((one) => ({ ...one, title: "The owner's title" }));

    const retimed = { ...film, shots: film.shots.map((shot, i) => ({ ...shot, dur: shot.dur + (i === 0 ? 0.5 : i === 1 ? -0.5 : 0) })) };
    const { kept } = remakeFilm(SLUG, retimed);
    const remade = readFilm(SLUG)!;
    assert.equal(remade.title, "The owner's title");
    assert.deepEqual(remade.shots.map((shot) => shot.dur), retimed.shots.map((shot) => shot.dur), "the new script times the scenes");
    assert.ok(!kept.some((part) => /timing/.test(part)), `a moved cut is called an edit: ${kept.join(", ")}`);
    assert.equal(remade.beatTiming, undefined);
  }
});

// Writes a design for the narrated film: one object that moves in every scene, as far as `reach`.
function writeDesign(film: Film, reach: number): void {
  const pkg = path.join(getVideosDir(), SLUG);
  for (const folder of ["design", "visuals"]) fs.mkdirSync(path.join(pkg, folder), { recursive: true });
  fs.writeFileSync(path.join(pkg, "visuals/carrier.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400" preserveAspectRatio="xMidYMid meet"><rect id="carrier" x="-60" y="-40" width="120" height="80" fill="#635BFF"/></svg>');
  fs.writeFileSync(path.join(pkg, "design/design.json"), JSON.stringify({
    brief: { concept: "One carrier crosses the stage" }, accent: "#635BFF",
    assets: [{ id: "carrier", file: "visuals/carrier.svg", position: [960, 760], scale: 1 }],
    clips: film.shots.map((shot, i) => ({ id: `motion-${i}`, asset: "carrier", targets: ["carrier"], property: "translateX", from: i % 2 ? reach : 0, to: i % 2 ? 0 : reach, start: shot.id, end: `${shot.id}@end`, easing: "expoOut" })),
    camera: [{ at: film.shots[0].id, center: [960, 960], zoom: 1 }, { at: "end", center: [980, 960], zoom: 1 }],
    shots: Object.fromEntries(film.shots.map((shot) => [shot.id, { blocks: [], stage: "none" }])),
  }));
}

test("a design rebuild with the cuts on the beat keeps both: what the owner changed and the cuts on the beat", async () => {
  // Builds and then prepares the music, as `aideos design build` does.
  const build = async () => {
    const status = buildDesign(SLUG);
    assert.equal(status.state, "passed", JSON.stringify([status.errors, status.findings.filter((finding) => finding.severity === "error")]));
    await changeFilm(SLUG, (one) => prepareDefaultSoundtrack(one, "long", () => {}), { owner: false, generated: true });
    return status;
  };
  const starts = () => { const one = readFilm(SLUG)!; return buildTimeline(one, one.voiceover?.durationSec).map((shot) => shot.from); };
  const film = await storedFilm();
  writeDesign(film, 20);
  await build();
  const offBeat = starts();
  await beatCommand("on");
  const onBeat = starts();
  assert.notDeepEqual(onBeat, offBeat, "the cuts must really have moved");

  const blocks: Film["shots"][number]["blocks"] = [{ c: "TextReveal", text: "The owner's heading", size: "headline" }];
  ownerSaves((one) => ({ ...one, title: "The owner's title", shots: one.shots.map((shot, i) => (i === 1 ? { ...shot, blocks, stage: "frame" } : shot)) }));
  writeDesign(film, 24);
  const { kept } = await build();

  const rebuilt = readFilm(SLUG)!;
  assert.equal(rebuilt.title, "The owner's title");
  assert.deepEqual(rebuilt.shots[1].blocks, blocks);
  assert.match(JSON.stringify(rebuilt.scene), /"to":24/, "the new design is in the film");
  assert.ok(rebuilt.beatTiming, "the cuts are still on the beat");
  assert.deepEqual(starts(), onBeat);
  assert.ok(!kept?.some((part) => /timing/.test(part)), `a moved cut is called an edit: ${kept?.join(", ")}`);
});

test("aideos beat: a save by somebody else while it works is kept, and one to the same scene is refused in plain words", async () => {
  await storedFilm();
  await whileWorking(() => ownerSaves((film) => ({ ...film, title: "Saved meanwhile" })), () => beatCommand("on"));
  assert.equal(readFilm(SLUG)!.title, "Saved meanwhile");
  assert.ok(readFilm(SLUG)!.beatTiming, "the cuts are on the beat as well");

  await storedFilm();
  const id = readFilm(SLUG)!.shots[1].id;
  const save = () => ownerSaves((film) => ({ ...film, shots: film.shots.map((shot) => (shot.id === id ? { ...shot, scriptText: "Saved meanwhile" } : shot)) }));
  await assert.rejects(whileWorking(save, () => beatCommand("on")), new RegExp(`changed by someone else.*shot ${id}`));
  assert.equal(readFilm(SLUG)!.shots[1].scriptText, "Saved meanwhile");
  assert.equal(readFilm(SLUG)!.beatTiming, undefined);
});

test("the Short that follows the beat is left alone when somebody changed it meanwhile", async () => {
  await storedFilm();
  await beatCommand("on");
  const long = readFilm(SLUG)!;
  const short = writeReelFilm(SLUG, { ...long, title: "The Short" });
  recordReelStatus(SLUG, { state: "passed", mode: "cut", fingerprint: reelSourceFingerprint(SLUG), at: new Date().toISOString(), errors: [], findings: [] });
  const next = setBeatCuts(withoutBeatTiming(long), false);

  const follow = shortAfterSave(SLUG, next);
  assert.ok(follow, "a current Short follows the switch");
  ownerSaves(() => next);
  writeReelFilm(SLUG, { ...short, title: "Changed meanwhile" });
  await assert.rejects(follow(), /the Short was changed meanwhile/);
  assert.equal(readReelFilm(SLUG)!.title, "Changed meanwhile");
});

test("Cinema: cut on the beat snaps manifest shot cuts to library music beats inside silences, works via aideos beat and planCinema, and reverses cleanly", async () => {
  const cinemaSlug = "beat-cuts-cinema-test";
  const pkg = path.join(getVideosDir(), cinemaSlug);
  fs.rmSync(pkg, { recursive: true, force: true });
  try {
    const fixtureDir = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");
    const baseManifest = loadCinemaManifest(path.join(fixtureDir, "manifest.json"));
    const words = loadTimedWords(path.join(fixtureDir, "words.json"));
    const musicItem = loadAudioLibrary().items.find((one) => one.id.startsWith("test-music-") && one.roles.includes("explain"))!;
    assert.ok(musicItem, "expected a synthetic test-music item in the test audio library");
    // Give the synthetic test track a steady 105 BPM beat (period ~0.571s) so cuts land cleanly inside pauses.
    const beat = { bpm: 105, firstBeatSec: 0.14, heard: [[0, musicItem.durationSec]] };
    fs.writeFileSync(beatFilePath(musicItem), JSON.stringify({ schema: "aideos.track-beat/1", item: musicItem.id, sha256: musicItem.sha256, beat }));

    const longManifest = {
      ...baseManifest,
      id: cinemaSlug,
      width: 1920,
      height: 1080,
      music: { source: "library" as const, track: musicItem.id, offsetSec: 0, gainDb: 0, chosenBy: "author" as const },
    };

    fs.mkdirSync(path.join(pkg, "cinema"), { recursive: true });
    const wavPath = path.join(pkg, "voiceover.wav");
    writeNarration(wavPath, words, 11.2);
    fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words }, null, 2));
    fs.writeFileSync(path.join(pkg, "cinema/manifest.json"), JSON.stringify(longManifest, null, 2));

    // 1. Direct manifest-level beat timing: cuts snap onto beats inside silences and captions never move.
    const beforeTl = resolveCinemaTimeline(longManifest, words);
    const notes: string[] = [];
    const timedManifest = await applyCinemaBeatTiming({
      manifest: longManifest,
      words,
      narrationWavPath: wavPath,
      format: "long",
      onNote: (msg) => notes.push(msg),
    });
    assert.ok(timedManifest.beatTiming, `expected Cinema beatTiming record, got notes: ${notes.join("; ")}`);
    const afterTl = resolveCinemaTimeline(timedManifest, words);
    assert.notDeepEqual(
      afterTl.shots.slice(1).map((s) => s.startFrame),
      beforeTl.shots.slice(1).map((s) => s.startFrame),
      "at least one Cinema shot cut must move onto the beat",
    );
    const landed = timedManifest.beatTiming.cuts.filter((c) => c.why === undefined);
    assert.ok(landed.length >= 2, `expected at least 2 Cinema cuts on the beat, got ${JSON.stringify(timedManifest.beatTiming.cuts)}`);
    const cinemaDists = new Map((await cinemaBeatDistances({ manifest: timedManifest, words })).map((d) => [d.shot, d.offMs]));
    for (const cut of landed) {
      assert.equal("offMs" in cut, false, "retired cut.offMs is not written on new beatTiming records");
      const offMs = cinemaDists.get(cut.shot) ?? null;
      assert.ok(offMs !== null && Math.abs(offMs) <= 45, `cut ${cut.shot} off by ${offMs} ms`);
    }
    for (const shot of afterTl.shots.slice(1)) {
      const cutSec = shot.startFrame / longManifest.fps;
      assert.ok(!words.some((w) => w.start < cutSec - 0.02 && w.end > cutSec + 0.02), `cut ${shot.id} at ${cutSec}s landed inside a spoken word`);
    }
    assert.deepEqual(afterTl.captions, beforeTl.captions, "Cinema captions remain locked to the voice");
    // Reversing restores the exact manifest.
    assert.deepEqual(withoutCinemaBeatTiming(timedManifest), longManifest);
    assert.equal("offMs" in timedManifest.beatTiming.cuts[0], false);

    // Older Cinema manifests carrying retired cuts[].offMs still open and undo identically.
    const legacyCinemaManifest = parseCinemaManifest({
      ...timedManifest,
      beatTiming: {
        ...timedManifest.beatTiming,
        cuts: timedManifest.beatTiming.cuts.map((c) => ({ ...c, offMs: 12 })),
      },
    });
    assert.equal("offMs" in legacyCinemaManifest.beatTiming!.cuts[0], false);
    assert.deepEqual(withoutCinemaBeatTiming(legacyCinemaManifest), longManifest);

    // 2. Film-level applyBeatTiming / withoutBeatTiming / beatDistances (Studio path).
    const cinemaFilm = parseFilm({
      id: cinemaSlug,
      title: "Cinema Beat Test",
      fps: 30,
      direction: "cinema",
      accent: "#ff490c",
      voiceover: { src: `videos/${cinemaSlug}/voiceover.wav`, durationSec: 11.2 },
      chapters: ["Swap"],
      canvas: { nodes: [{ id: "n1", label: "Base", x: 0, y: 0 }, { id: "n2", label: "Swap", x: 240, y: 0 }], edges: [{ from: "n1", to: "n2" }] },
      shots: [{ id: "s1", dur: 11.2, look: "n1", move: "cut", stage: "none", blocks: [] }],
    });
    const filmNotes: string[] = [];
    const timedFilm = await applyBeatTiming(setBeatCuts(cinemaFilm, true), "long", (m) => filmNotes.push(m));
    assert.equal("format" in (timedFilm.beatTiming ?? {}), false);
    assert.equal("offMs" in (timedFilm.beatTiming?.cuts[0] ?? {}), false);
    // Older films carrying retired beatTiming.format and cuts[].offMs still parse and undo identically.
    const legacyTimedFilm = parseFilm({
      ...timedFilm,
      beatTiming: {
        ...timedFilm.beatTiming!,
        format: "long",
        cuts: timedFilm.beatTiming!.cuts.map((c) => ({ ...c, offMs: 999 })),
      },
    });
    assert.equal("format" in (legacyTimedFilm.beatTiming ?? {}), false);
    assert.equal("offMs" in (legacyTimedFilm.beatTiming?.cuts[0] ?? {}), false);
    assert.deepEqual(withoutBeatTiming(legacyTimedFilm), withoutBeatTiming(timedFilm));
    assert.ok(timedFilm.beatTiming, `applyBeatTiming must succeed for Cinema film (${filmNotes.join("; ")})`);
    assert.ok(timedFilm.cinema?.manifest, "applyBeatTiming stores updated Cinema manifest on film");
    const dists = await beatDistances(timedFilm, "long");
    assert.equal(dists.length, longManifest.shots.length - 1);
    assert.deepEqual(dists, await cinemaBeatDistances({ manifest: timedManifest, words }));
    const undoneFilm = withoutBeatTiming(timedFilm);
    assert.equal(undoneFilm.beatTiming, undefined);
    assert.deepEqual(undoneFilm.cinema?.manifest, longManifest);

    // 3. CLI `aideos beat <slug> on` and `off` on a manifest-only Cinema package (no film.json).
    const runBeatCli = async (state?: "on" | "off") => {
      const program = new Command();
      const say = console.log;
      registerBeatCommand(program);
      console.log = () => {};
      try {
        await program.parseAsync(state ? ["beat", cinemaSlug, state] : ["beat", cinemaSlug], { from: "user" });
      } finally {
        console.log = say;
      }
    };
    await runBeatCli("on");
    const onDisk = loadCinemaManifest(path.join(pkg, "cinema/manifest.json"));
    assert.ok(onDisk.beatTiming, "aideos beat <slug> on wrote beatTiming to cinema/manifest.json");
    await runBeatCli("off");
    const offDisk = loadCinemaManifest(path.join(pkg, "cinema/manifest.json"));
    assert.equal(offDisk.beatTiming, undefined, "aideos beat <slug> off restored cinema/manifest.json");
    assert.deepEqual(offDisk, longManifest);

    // 4. Pipeline planCinema honors production.cutOnBeat: "on".
    const plan = await planCinema(cinemaSlug, "long", false, { direction: "cinema", cutOnBeat: "on" });
    assert.ok(!("kind" in plan && plan.kind === "needs_input"), "planCinema returned a real CinemaPlan");
    const plannedDisk = loadCinemaManifest(path.join(pkg, "cinema/manifest.json"));
    assert.ok(plannedDisk.beatTiming, "planCinema with cutOnBeat: on snapped cinema/manifest.json cuts to the beat");
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});
