/**
 * File Description: Verify voice edit decisions and the rendered preview against synthesized audio.
 * Inputs and outputs: Timed speech labels and generated waveforms -> edit, continuity and mastering assertions.
 * Used by: bun scripts/bunTest.ts and CI.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { encodeWav } from "../../pcm";
import { execFileSyncBounded } from "../../proc";
import { analyzeRoom } from "./analyzeRoom";
import { autoTrim, cleanBoothTake } from "./autoTrim";
import { saidInstead } from "../../narrationLines";
import { cachedModel, pieces as soundPieces, utteranceIslands, whisperWords } from "./localWhisper";
import { scriptSplit } from "./scriptSplit";
import { falseStarts } from "./falseStarts";
import { asDigits } from "../../narrationLines";
import { alignWordsToAcousticPauses, findPauses, findQuietValleys, snapSpeechCutsToPauses } from "./speechPauses";
import { addFalseStarts, detectRetakes, detectUnscriptedRetakes, mergeVerbatimIslands, planTrim, RATE, transcriptWords } from "./trimPlan";

test("reading decks preserve narration and give a 45 to 60 second cut with hook and payoff", () => {
  const prose = Array.from({ length: 32 }, (_, i) => `This is the detail for example ${i}.`).join(" ");
  const { longDeck, shortDeck } = scriptSplit(`# Header\n\n**Why does this work?** ${prose} Now you know.`);
  assert.equal(longDeck.map((line) => line.text).join(" "), `Why does this work? ${prose} Now you know.`);
  assert.ok(longDeck.every((line) => line.estimatedDurationSec > 0 && line.text.split(" ").length <= 13));
  assert.equal(shortDeck[shortDeck.length - 1].text, "Now you know.");
  const seconds = shortDeck.reduce((sum, line) => sum + line.estimatedDurationSec, 0);
  assert.ok(seconds >= 45 && seconds <= 60);
  assert.deepEqual(scriptSplit("").shortDeck, []);
});

test("reading decks omit visual directions and split long unpunctuated prose", () => {
  const prose = "take a breath ".repeat(12).trim();
  const { longDeck } = scriptSplit(`[NARRATION] ${prose}\n[VISUAL] secret picture\n[ON SCREEN] title`);
  assert.ok(longDeck.length >= 3);
  assert.equal(longDeck.map((line) => line.text).join(" "), prose);
});

test("timed fillers are removed once and a scripted repeated phrase is preserved", () => {
  const words = ["Um,", "umm", "uh", "uhh", "er", "ah", "Hmm.", "go", "now", "go", "now", "please"]
    .map((word, i) => ({ word, start: i, end: i + 0.8 }));
  const report = planTrim(12, words, [], ["Go now, go now please."]);
  assert.equal(report.removedFillers, 7);
  assert.equal(report.removedRetakes, 0);
  assert.throws(() => transcriptWords(words, 2), /inside the recording/);
  assert.throws(() => transcriptWords([words[1], words[0]], 12), /ordered/);
});

test("coarse timed segments keep the final restart without guessing internal word boundaries", () => {
  const transcript = transcriptWords({ segments: [
    { text: "We are", start: 0, end: 1 },
    { text: "We are", start: 1.3, end: 2 },
    { text: "We are ready", start: 2.4, end: 4 },
  ] }, 4);
  assert.deepEqual(detectRetakes(transcript), [{ start: 0, end: 1 }, { start: 1.3, end: 2 }]);
  assert.equal(detectRetakes([{ ...transcript[0], word: "We are." }, transcript[2]]).length, 0);
});

test("energy-only pauses and timed edits match decoded samples with smooth joins and optional polish", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "booth-edit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "input.wav");
  const output = path.join(dir, "output.wav");
  const samples = new Float32Array(6 * RATE);
  for (let i = 0; i < samples.length; i++) {
    const time = i / RATE;
    if (time < 3 || time >= 4) samples[i] = 0.25 * Math.sin(2 * Math.PI * 213 * time);
  }
  fs.writeFileSync(input, encodeWav(samples, RATE));
  const energy = autoTrim(input, output);
  assert.ok(Math.abs(energy.cleanedDurationSec - 5.215) < 0.001);
  assert.equal(energy.removedFillers, 0);
  const transcript = [
    { word: "we", start: 0, end: 0.35 }, { word: "can", start: 0.35, end: 0.7 },
    { word: "um", start: 0.7, end: 1 }, { word: "we", start: 1, end: 1.5 },
    { word: "can", start: 1.5, end: 2 }, { word: "start", start: 2, end: 3 },
    { word: "right", start: 4, end: 4.55 }, { word: "uh", start: 4.55, end: 4.87 },
    { word: "now", start: 4.87, end: 6 },
  ];
  const report = autoTrim(input, output, { transcript });
  assert.equal(report.removedFillers, 2);
  assert.equal(report.removedRetakes, 1);
  assert.equal(report.rawDurationSec, 6);
  assert.ok(Math.abs(report.trimmedSilenceSec - 0.76) < 0.001);
  assert.equal(report.keptSegments.length, 3);
  const bytes = execFileSyncBounded("ffmpeg", ["-v", "error", "-i", output, "-f", "f32le", "-"], { encoding: "buffer" });
  assert.equal(bytes.length / 4, Math.round(report.cleanedDurationSec * RATE));
  // A 213 Hz sine changes by at most 0.007 per sample, including a small ramp allowance.
  for (const join of report.keptSegments.slice(1)) {
    assert.equal(join.crossfadeSec, 0.025);
    const offset = Math.round(join.outputStart * RATE);
    for (let i = offset - 1; i <= offset + 1201; i++) {
      assert.ok(Math.abs(bytes.readFloatLE(4 * i) - bytes.readFloatLE(4 * i - 4)) < 0.008);
    }
  }
  const master = path.join(dir, "master.mp3");
  autoTrim(input, master, { transcript, polish: true });
  const after = analyzeRoom(master);
  assert.ok(Math.abs(after.integratedLufs + 14) <= 0.3 && after.truePeakDbtp <= -1);
  assert.throws(() => autoTrim(input, input), /separate/);
});

test("a removed filler between short pauses leaves one natural breath and respects the 450 ms boundary", () => {
  const report = planTrim(3, [{ word: "um", start: 1, end: 1.3 }],
    [{ start: 0.7, end: 1 }, { start: 1.3, end: 1.6 }, { start: 2, end: 2.45 }]);
  assert.equal(report.keptSegments.length, 2);
  assert.equal(report.trimmedSilenceSec, 0.36);
  assert.equal(report.cleanedDurationSec, 2.315);
  const words = transcriptWords({ segments: [
    { text: "We go north.", start: 0, end: 1 }, { text: "We go south.", start: 1.4, end: 2.5 },
  ] }, 3);
  assert.deepEqual(detectRetakes(words, ["We go north.", "We go south."]), []);
});

test("voice-clean masters a quiet 16 kHz mic take with large transient peaks without flattening phrases", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-clean-mic-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "mic.wav");
  const output = path.join(dir, "master.mp3");
  const rate = 16000;
  const samples = new Float32Array(rate * 12);
  for (let i = 0; i < samples.length; i++) {
    const loud = i >= rate * 6;
    const transient = loud && i % 2000 < 16 ? 0.65 : 0;
    samples[i] = ((loud ? 0.068 : 0.032) + transient) * Math.sin(2 * Math.PI * 173 * i / rate);
  }
  fs.writeFileSync(input, encodeWav(samples, rate));
  const raw = analyzeRoom(input);
  assert.ok(raw.integratedLufs < -24 && raw.integratedLufs > -30);
  assert.ok(raw.lraLu >= 6 && raw.lraLu <= 10);
  autoTrim(input, output, { polish: true, mode: "adaptive" });
  const master = analyzeRoom(output);
  assert.ok(master.integratedLufs >= -14.3 && master.integratedLufs <= -13.7);
  assert.ok(master.truePeakDbtp <= -1);
  assert.ok(master.lraLu >= 6 && master.lraLu <= 10);
});

test("local Whisper probes only cached models and prioritizes the explicit override", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "voice-model-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(cachedModel(home), undefined);
  const fallback = path.join(home, ".cache/whisper/model.bin");
  const shared = path.join(home, ".local/share/whisper/model.bin");
  const recorder = path.join(home, ".local/share/bolo/models/ggml-small.en.bin");
  for (const file of [fallback, shared, recorder]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "fixture");
    assert.equal(cachedModel(home), file);
  }
  assert.equal(cachedModel(home, fallback), fallback);
  assert.throws(() => cachedModel(home, path.join(home, "missing.bin")), /not a readable file/);
});

test("Whisper full JSON uses aligned token times, skips markers and clamps the last word", () => {
  const words = whisperWords({ transcription: [
    { text: "", offsets: { from: 0, to: 100 } },
    { text: " I,", offsets: { from: 100, to: 140 }, tokens: [{ text: " I", t_dtw: 20 }] },
    { text: " I", offsets: { from: 140, to: 500 }, tokens: [{ text: " I", t_dtw: 60 }] },
    { text: " want", offsets: { from: 500, to: 1100 }, tokens: [{ text: " want", t_dtw: 90 }] },
  ] }, 1, [{ start: 0.375, end: 0.625 }]);
  assert.deepEqual(detectRetakes(words), [{ start: 0.1, end: 0.5 }]);
  assert.equal(words[2].end, 1);
  assert.deepEqual(whisperWords({ transcription: [{ text: "uh", offsets: { from: 10, to: 80 } }] }, 1, []),
    [{ word: "uh", start: 0.01, end: 0.08 }]);
});

test("immediate one to four word restarts drop earlier takes and keep the final phrase", () => {
  for (const phrase of ["I", "then", "like", "in the", "it should", "we can now", "I will show you"]) {
    const tokens = phrase.split(" ");
    const words = ["before", ...tokens, ...tokens, "after"].map((word, i) => ({
      word: i === tokens.length ? word + "..." : word, start: i / 4, end: (i + 1) / 4,
    }));
    assert.deepEqual(detectRetakes(words), [{ start: 0.25, end: (tokens.length + 1) / 4 }]);
  }
  const words = ["um", "umm", "uh", "uhh", "er", "ah", "hmm", "mm", "uhhh", "I", "I", "I", "want"]
    .map((word, i) => ({ word, start: i / 4, end: (i + 1) / 4 }));
  const report = planTrim(3.25, words, []);
  assert.equal(report.removedFillers, 9);
  assert.equal(report.removedRetakes, 2);
  assert.equal(report.keptSegments[0].start, 2.75);
});

test("Booth polish keeps the last complete sentence after five restarts without changing the recording", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "booth-restarts-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "raw.wav");
  const sentence = "We can see the entire sky.";
  const transcript = Array.from({ length: 6 }, (_, take) => sentence.split(" ").map((word, i) => ({
    word, start: take * 2 + i / 3, end: take * 2 + (i + 1) / 3,
  }))).flat();
  const voice = Float32Array.from({ length: 12 * RATE }, (_, i) =>
    0.2 * Math.sin(2 * Math.PI * (180 + 10 * Math.floor(i / (2 * RATE))) * i / RATE));
  const original = encodeWav(voice, RATE);
  fs.writeFileSync(input, original);
  const report = autoTrim(input, path.join(dir, "master.wav"), { transcript, expectedLines: [sentence] });
  assert.equal(report.removedRetakes, 5);
  assert.equal(report.keptSegments[0].start, 10);
  assert.equal(report.retakeCuts?.[2].text, sentence);
  const restored = autoTrim(input, path.join(dir, "restored.wav"), { transcript, expectedLines: [sentence], restoredStarts: [4] });
  assert.deepEqual(restored.keptSegments.map(({ start, end }) => [start, end]), [[4, 6], [10, 12]]);
  assert.deepEqual(fs.readFileSync(input), original);
});

// Words as a recogniser writes them: every word ends where the next one starts, so no pause shows a restart.
const heardAs = (text: string) => text.split(" ").map((word, i) => ({ word, start: i * 0.4, end: (i + 1) * 0.4 }));
const LIGHT = ["The keeper climbs the tall tower before the sun goes down.", "He lights the old lamp, and every ship can read it.", "Now carry a piece of the glass up the stairs, and it can still shine, because the lamp doesn't only burn oil."];

// What stays of a reading after its restarts are cut, and the restarts.
function cutReading(text: string, lines = LIGHT) {
  const words = heardAs(text), report = planTrim(words.length * 0.4, words, [], lines);
  const raw = falseStarts(words, lines);
  for (let i = 1; i < raw.length; i++) {
    assert.ok(raw[i - 1].to <= raw[i].from, `overlapping falseStarts cuts: ${JSON.stringify(raw)}`);
  }
  const cuts = report.retakeCuts!, left = words.filter(({ start, end }) => !cuts.some((cut) => start < cut.end - 0.01 && end > cut.start + 0.01));
  for (let i = 1; i < cuts.length; i++) {
    assert.ok(cuts[i - 1].end <= cuts[i].start + 1e-9, `overlapping retakeCuts: ${JSON.stringify(cuts)}`);
  }
  return { cuts: cuts.map((cut) => cut.text), left: left.map(({ word }) => word).join(" "), report, words, raw };
}

test("the last complete try of a line stays; broken-off tries, 'sorry' and doubled words go without any pause between them (first film, 28 December 2026)", () => {
  const { cuts, left, report, words } = cutReading("The keeper climbs, sorry, the keeper climbs the tall tower before the, the keeper climbs the tall tower before the sun goes down. "
    + "He lights the old lamp, the old lamp, and every ship can read it. Now carry up, now carry a piece of the glass up the stairs, and it can it can still shine, because the lamp doesn't only burn oil.");
  assert.deepEqual(cuts, ["The keeper climbs, sorry,", "the keeper climbs the tall tower before the,", "the old lamp,", "Now carry up,", "it can"]);
  assert.equal(left, "the keeper climbs the tall tower before the sun goes down. He lights the old lamp, and every ship can read it. now carry a piece of the glass up the stairs, and it can still shine, because the lamp doesn't only burn oil.");
  // Each one can be put back on its own.
  const start = report.retakeCuts![3].start;
  const restored = planTrim(words.length * 0.4, words, [], LIGHT, undefined, [start]);
  assert.deepEqual(restored.retakeCuts!.map((cut) => cut.text), cuts.filter((_, i) => i !== 3));
});

test("what the script repeats and what the speaker adds are no false starts", () => {
  const plain = LIGHT.join(" ");
  assert.deepEqual(cutReading(plain).cuts, []);
  const own = "The keeper climbs the tall tower before the sun goes down. He lights the old lamp, and that is the lamp of his father, and every ship can read it. "
    + "Now carry a piece of the glass up the stairs, and it can still shine, because the lamp doesn't only burn oil. So the keeper is never alone up there.";
  assert.deepEqual(cutReading(own).cuts, []);
  assert.deepEqual(cutReading("Row, row, row your boat. Row, row home.", ["Row, row, row your boat. Row, row home."]).cuts, []);
  // An added sentence or intended repetition that happens to share words with a later scripted line, or an inserted clause echoing a phrase, must stay untouched.
  assert.deepEqual(cutReading(`${LIGHT[0]} Notice how every ship can see it from miles away. ${LIGHT[1]}`).cuts, []);
  assert.deepEqual(cutReading(`${LIGHT[0]} Read it once, read it twice, and remember it. ${LIGHT[1]}`).cuts, []);
  assert.deepEqual(cutReading(`The keeper climbs the tall tower, because the tall tower stands above the fog, before the sun goes down. ${LIGHT[1]}`).cuts, []);
});

test("consecutive opening false starts stay separate cuts when a shorter retry sits between them, and cleanBoothTake handles every slip kind", (t) => {
  const { cuts, left } = cutReading(
    `The keeper climbs the tall tower before the. The keeper climbs the tall tower. ${LIGHT[0]} ${LIGHT[1]}`,
  );
  assert.deepEqual(cuts, ["The keeper climbs the tall tower before the.", "The keeper climbs the tall tower."]);
  assert.equal(left, `${LIGHT[0]} ${LIGHT[1]}`);

  const withSlip = cutReading(
    `The keeper climbs the small tower before the, the keeper climbs the tall tower, ${LIGHT[0]} ${LIGHT[1]}`,
  );
  assert.deepEqual(withSlip.cuts, ["The keeper climbs the small tower before the,", "the keeper climbs the tall tower,"]);
  assert.equal(withSlip.left, `${LIGHT[0]} ${LIGHT[1]}`);

  // A stutter inside a broken-off try is swallowed by the outer cut, so falseStarts never emits nested cuts and restoring the cut leaves no hole.
  const nested = cutReading(
    `The keeper climbs the tall, the tall tower before, ${LIGHT[0]} ${LIGHT[1]}`,
  );
  assert.deepEqual(nested.raw, [{ from: 0, to: 9 }]);
  assert.deepEqual(nested.cuts, ["The keeper climbs the tall, the tall tower before,"]);
  assert.equal(nested.report.removedRetakes, 1);
  assert.equal(nested.left, `${LIGHT[0]} ${LIGHT[1]}`);
  const restored = planTrim(nested.words.length * 0.4, nested.words, [], LIGHT, undefined, [nested.report.retakeCuts![0].start]);
  assert.equal(restored.removedRetakes, 0);
  assert.deepEqual(restored.retakeCuts, []);
  assert.deepEqual(restored.keptSegments.map(({ start, end }) => [start, end]), [[0, nested.words.length * 0.4]]);

  // Run all four slip kinds through the same cleanBoothTake path the Studio uses.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "booth-fault8-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "raw.wav");
  const output = path.join(dir, "master.wav");
  const deck = [
    ...scriptSplit(LIGHT.join(" ")).longDeck.map((line) => line.text),
    "Step by step, step by step, the beam sweeps the dark bay.",
  ];
  const words = heardAs(
    `The keeper climbs the tall tower before the. The keeper climbs the tall tower. ${LIGHT[0]} `
    + `${LIGHT[1]} ${LIGHT[1]} `
    + "Now carry a piece, a piece of the glass up the stairs, and it can still shine, because the lamp doesn't only burn oil. "
    + "Step by step, step by step, the beam sweeps the dark bay.",
  );
  const duration = words[words.length - 1].end + 0.4;
  const voice = Float32Array.from({ length: Math.round(duration * RATE) }, (_, i) =>
    0.2 * Math.sin(2 * Math.PI * 210 * i / RATE));
  fs.writeFileSync(input, encodeWav(voice, RATE));
  const { report } = cleanBoothTake(input, output, { room: "quiet", whisper: false, transcript: words, expectedLines: deck });
  assert.deepEqual(
    report.retakeCuts?.map((cut) => cut.text),
    ["The keeper climbs the tall tower before the.", "The keeper climbs the tall tower.", LIGHT[1], "a piece,"],
  );
  assert.equal(report.removedRetakes, 4);
});

test("a second hearing in short pieces adds the repeats the first one wrote only once, and nothing else", () => {
  const first = heardAs(LIGHT.join(" ")), at = 13;
  // The same recording: the repeat was said in the time the first hearing gave to one word.
  const pieces = [...first.slice(0, at), ..."old lamp, the old lamp,".split(" ").map((word, i) => ({ word, start: at * 0.4 + i * 0.24, end: at * 0.4 + (i + 1) * 0.24 })), { word: "End", start: at * 0.4 + 1.2, end: at * 0.4 + 1.6 }, ...first.slice(at + 4)];
  const merged = addFalseStarts(first, pieces, LIGHT);
  assert.equal(planTrim(first.length * 0.4, first, [], LIGHT).removedRetakes, 0);
  assert.equal(planTrim(first.length * 0.4, merged, [], LIGHT).retakeCuts!.length, 1);
  assert.deepEqual(addFalseStarts(first, first.map((word) => ({ ...word, word: "Um" })), LIGHT), first);
  assert.deepEqual(soundPieces(40, [{ start: 5, end: 6 }, { start: 13, end: 13.1 }, { start: 14, end: 15 }, { start: 39.4, end: 39.9 }]), [{ start: 0, end: 14.5 }, { start: 14.5, end: 40 }]);
});

test("a line that is put down as it was said has no doubled word, no 'not' said twice and no broken number", () => {
  assert.equal(saidInstead("Room one one four is dark.", "Room one of the four is very dark indeed today.".split(" ")), "Room one one four is very dark indeed today.");
  assert.equal(saidInstead("It doesn't only burn. The lamp is old.", "It doesn't not only burn, and I think that the lamp is old.".split(" ")), "It doesn't only burn, and I think that the lamp is old.");
});

test("acoustic alignment fixes 0.4 s early word ends without splitting stop-consonant closures", () => {
  // Build two voiced phrases (0.2..2.0 s with a 50 ms stop closure at 1.0..1.05 s, pause 2.0..2.5 s, phrase 2.5..4.2 s).
  const samples = new Float32Array(5 * RATE);
  const addTone = (from: number, to: number) => {
    for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) {
      const t = i / RATE;
      samples[i] = 0.2 * (Math.sin(2 * Math.PI * 180 * t) + 0.5 * Math.sin(2 * Math.PI * 360 * t));
    }
  };
  addTone(0.2, 1.0);
  addTone(1.05, 2.0);
  addTone(2.5, 4.2);
  const pauses = findPauses(samples, RATE, 1);
  const valleys = findQuietValleys(samples, RATE, 1);
  // 50 ms stop closure inside phrase 1 must not be treated as an inter-phrase valley.
  assert.ok(!valleys.some((v) => v.start >= 0.95 && v.end <= 1.1), `stop closure leaked into valleys: ${JSON.stringify(valleys)}`);
  // Simulate ASR ending word 2 ("slowly") 0.42 s too early (at 1.58 s instead of ~2.0 s).
  const rawWords = [
    { word: "loses", start: 0.2, end: 1.02 },
    { word: "slowly.", start: 1.02, end: 1.58 },
    { word: "Next", start: 2.35, end: 3.1 },
    { word: "line.", start: 3.1, end: 3.78 },
  ];
  const aligned = alignWordsToAcousticPauses(rawWords, pauses, valleys, 5);
  assert.ok(aligned[1].end >= 1.95 && aligned[1].end <= 2.12, `expected word end extended to pause near 2.0 s, got ${aligned[1].end}`);
  assert.ok(aligned[2].start >= 2.4 && aligned[2].start <= 2.55, `expected next word start snapped to onset near 2.5 s, got ${aligned[2].start}`);
  assert.ok(aligned[3].end >= 4.15 && aligned[3].end <= 4.32, `expected final word end extended near 4.2 s, got ${aligned[3].end}`);
});

test("pause-only snapping never slices inside a word, never eats a short kept word, and reports only cuts that really ran", () => {
  // Phrase 1 (retake): 0.3..1.6 s, tight 140 ms pause 1.6..1.74 s, Phrase 2 (kept): 1.74..3.2 s.
  const samples = new Float32Array(3.6 * RATE);
  const fillPhrase = (from: number, to: number) => {
    for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) {
      samples[i] = 0.22 * Math.sin(2 * Math.PI * 195 * i / RATE);
    }
  };
  fillPhrase(0.3, 1.6);
  fillPhrase(1.74, 3.2);
  const pauses = findPauses(samples, RATE, 1);
  const valleys = findQuietValleys(samples, RATE, 1);
  // ASR overshot the retake end 80 ms INTO Phrase 2 (1.82 s).
  const snapped = snapSpeechCutsToPauses([{ start: 0.3, end: 1.82 }], pauses, valleys, 3.6);
  assert.equal(snapped.heldBack.length, 0);
  assert.equal(snapped.safe.length, 1);
  assert.ok(snapped.safe[0].end >= 1.6 && snapped.safe[0].end <= 1.74,
    `expected cut end inside quiet valley [1.60..1.74], got ${snapped.safe[0].end}`);

  // Short kept word ("not", 80 ms at 1.48..1.56 s) sits between a proposed cut (1.20..1.46 s) and the pause (1.60..1.74 s).
  // Snapping 0.14 s forward would cross "not" and delete it; snapSpeechCutsToPauses must hold the cut back instead.
  const shortKeptWords = [
    { word: "Wait", start: 0.3, end: 1.2 },
    { word: "um", start: 1.2, end: 1.46 },
    { word: "not", start: 1.48, end: 1.56 },
    { word: "that.", start: 1.74, end: 2.6 },
  ];
  const crossCheck = snapSpeechCutsToPauses([{ start: 1.2, end: 1.46 }], pauses, valleys, 3.6, shortKeptWords);
  assert.equal(crossCheck.safe.length, 0);
  assert.equal(crossCheck.heldBack.length, 1);

  // Fused single-word stutter/filler buried inside continuous speech must be held back AND NOT clutter flaggedCuts for the ear.
  const fused = snapSpeechCutsToPauses([{ start: 2.1, end: 2.6 }], pauses, valleys, 3.6);
  assert.equal(fused.safe.length, 0);
  assert.equal(fused.heldBack.length, 1);
  const singleHeld = planTrim(
    3.6,
    [
      { word: "um", start: 1.9, end: 2.1 },
      { word: "that,", start: 2.1, end: 2.35 },
      { word: "that,", start: 2.35, end: 2.6 },
      { word: "pin.", start: 2.6, end: 3.2 },
    ],
    [],
    [],
    pauses,
    [],
    valleys,
  );
  assert.equal(singleHeld.removedRetakes, 0);
  assert.equal(singleHeld.removedFillers, 0);
  assert.deepEqual(singleHeld.retakeCuts, []);
  assert.equal(singleHeld.flaggedCuts, undefined);

  // Multi-word retake fused inside continuous speech is held back (removedRetakes = 0) and shown in flaggedCuts WITH keptText.
  const multiHeld = planTrim(
    3.6,
    [
      { word: "the", start: 1.9, end: 2.1 },
      { word: "brass", start: 2.1, end: 2.35 },
      { word: "the", start: 2.35, end: 2.6 },
      { word: "brass", start: 2.6, end: 2.85 },
      { word: "pin.", start: 2.85, end: 3.2 },
    ],
    [],
    [],
    pauses,
    [],
    valleys,
  );
  assert.equal(multiHeld.removedRetakes, 0);
  assert.deepEqual(multiHeld.retakeCuts, []);
  assert.equal(multiHeld.flaggedCuts?.length, 1);
  assert.equal(multiHeld.flaggedCuts?.[0].text, "the brass");
  assert.equal(multiHeld.flaggedCuts?.[0].keptText, "the brass pin.");
});

test("48 spoken pairs: 0 meant repetitions lost, clear restarts auto-cut, rephrased retries kept for ear", () => {
  const mk = (clauses: string[]) => {
    const out: Array<{ word: string; start: number; end: number }> = [];
    let t = 0.2;
    for (const clause of clauses) {
      const ws = clause.split(" ");
      for (const word of ws) {
        out.push({ word, start: t, end: t + 0.25 });
        t += 0.25;
      }
      t += 0.35; // pause between clauses
    }
    return out;
  };

  // 24 meant repetitions (lists, contrasts, numbers, months, names, questions, "not X, not Y", Indian English):
  // ZERO may be auto-removed!
  const meantPairs: Array<[string, string[]]> = [
    ["months contrast", ["We sold ten in May.", "We sold ten in June."]],
    ["parallel condition list", ["If you want speed,", "if you want quality,", "you pay for it."]],
    ["no more list", ["No more waiting in line,", "no more waiting for the bus."]],
    ["payment options", ["You can pay with cash,", "you can pay with your phone."]],
    ["errands sequence", ["I went to the shop,", "I went to the bank and then home."]],
    ["not X not Y", ["Not the phone,", "not the satellite,", "the clock."]],
    ["not just contrast", ["Not just faster,", "not just cheaper,", "actually simpler."]],
    ["numbers contrast", ["We got 10 in May.", "We got 20 in May."]],
    ["word-number contrast", ["Step one is heat,", "step two is pressure."]],
    ["time contrast", ["Give it five minutes,", "give it ten minutes if it is cold."]],
    ["negation contrast", ["It is not a bug,", "it is a feature."]],
    ["polarity flip", ["We can test it today,", "we cannot ship it today."]],
    ["direction contrast", ["We go north.", "We go south."]],
    ["people contrast", ["Some people save it,", "some people spend it."]],
    ["names contrast", ["Talk to Priya first.", "Talk to Arjun next."]],
    ["city contrast (Indian English)", ["Same thing happened in Delhi,", "same thing happened in Pune."]],
    ["question pair 1", ["Why does it fail?", "Why does it pass on Monday?"]],
    ["question pair 2", ["Do you want coffee,", "do you want tea?"]],
    ["question pair 3", ["Is it the wire,", "is it the plug?"]],
    ["Indian English emphasis 1", ["Only one thing,", "only this button works."]],
    ["Indian English emphasis 2", ["Do one thing,", "do this after lunch."]],
    ["Indian English emphasis 3", ["Actually it is small,", "actually it is very light."]],
    ["short sentence elaboration", ["We sold ten.", "We sold ten in June."]],
    ["rhetorical opening", ["First we clean the lens.", "First we check the light."]],
  ];
  let meantLost = 0;
  let meantFlagged = 0;
  for (const [label, clauses] of meantPairs) {
    const words = mk(clauses);
    const totalDur = words[words.length - 1].end + 0.3;
    const report = planTrim(totalDur, words, []);
    if (report.removedRetakes > 0) {
      meantLost++;
      assert.fail(`meant sentence lost on "${label}": cut ${JSON.stringify(report.retakeCuts)}`);
    }
    if ((report.flaggedCuts?.length ?? 0) > 0) meantFlagged++;
  }
  assert.equal(meantLost, 0);
  // High-overlap contrast pairs (e.g. "We sold ten in May." / "June.") may be flagged for ear, never removed; most meant pairs stay unflagged.
  assert.ok(meantFlagged <= 6, `expected <= 6 meant pairs flagged for ear, got ${meantFlagged}`);

  // 16 clear lossless restarts (pure beginnings, dangling starts with all payload repeated, exact full retakes):
  // ALL 16 auto-removed with zero lost payload.
  const clearRestarts: Array<[string, string[]]> = [
    ["pure start 1", ["Inside the metal stem", "Inside the metal stem sits a tiny brass pin."]],
    ["pure start 2", ["When the pump pushes harder", "When the pump pushes harder than the tire, it opens."]],
    ["pure start 3", ["The air inside snaps", "The air inside snaps the door shut again."]],
    ["pure start 4", ["Every bike tire loses air", "Every bike tire loses air slowly over time."]],
    ["pure start 5", ["You can open the valve", "You can open the valve with one thumb."]],
    ["dangling start 1", ["Inside the metal stem sits a", "Inside the metal stem sits a tiny brass pin."]],
    ["dangling start 2", ["So when you press the", "so when you press the brass pin down, air escapes."]],
    ["dangling start 3", ["In this video we will", "in this video we will test the old pump."]],
    ["dangling start 4 (Indian English)", ["So basically we put the", "so basically we put the pin inside the stem."]],
    ["dangling start 5 (Indian English)", ["Let me tell you one", "let me tell you one quick trick for tires."]],
    ["dangling start 6", ["That happens because the", "that happens because the rubber is slightly porous."]],
    ["full retake 1", ["That is why your tires hold air for weeks.", "That is why your tires hold air for weeks."]],
    ["full retake 2", ["Now check the seal before riding home.", "Now check the seal before riding home."]],
    ["full retake 3", ["The little spring pushes the cap shut.", "The little spring pushes the cap shut."]],
    ["full retake 4", ["A good pump saves half your effort.", "A good pump saves half your effort."]],
    ["chained pure start", ["When the pump pushes", "When the pump pushes harder", "When the pump pushes harder, the valve opens."]],
  ];
  let clearRemoved = 0;
  for (const [label, clauses] of clearRestarts) {
    const words = mk(clauses);
    const res = detectUnscriptedRetakes(words);
    assert.ok(res.autoCuts.length >= 1, `expected clear restart auto-cut on "${label}"`);
    clearRemoved++;
  }
  assert.equal(clearRemoved, 16);

  // 8 rephrased retries (different content words in first try):
  // 0 auto-removed, ALL 8 kept in audio and marked "Needs your ear" in reviewCuts / flaggedCuts!
  const rephrasedRetries: Array<[string, string[]]> = [
    ["rephrase dangling 1", ["Every bike tire goes flat because", "Every bike tire loses air slowly, even without a hole."]],
    ["rephrase dangling 2", ["So the metal pin keeps air from", "So the metal pin blocks air on the way out."]],
    ["rephrase dangling 3", ["When the tube loses pressure and", "When the tube leaks slowly over a week."]],
    ["rephrase dangling 4", ["If your bike sits in the garage for", "If your bike stands idle all winter long."]],
    ["rephrase thematic 1", ["When you push air in from the pump", "When the pump pushes harder than the tire, it opens."]],
    ["rephrase thematic 2", ["Inside the valve the spring holds", "Inside the valve the inner pressure seals the cap."]],
    ["rephrase thematic 3", ["Before you pump the front wheel", "Before you pump the tire, unscrew the tiny brass nut."]],
    ["rephrase thematic 4 (Indian English)", ["So basically the rubber leaks slowly because", "So basically the rubber lets tiny air molecules pass through."]],
  ];
  let rephraseAutoCut = 0;
  let rephraseFlagged = 0;
  for (const [label, clauses] of rephrasedRetries) {
    const words = mk(clauses);
    const res = detectUnscriptedRetakes(words);
    if (res.autoCuts.length > 0) rephraseAutoCut++;
    if (res.reviewCuts.length >= 1) rephraseFlagged++;
    else assert.fail(`expected rephrased retry flagged for ear on "${label}"`);
    const totalDur = words[words.length - 1].end + 0.3;
    const report = planTrim(totalDur, words, []);
    assert.equal(report.removedRetakes, 0, `rephrased retry must not auto-cut on "${label}"`);
    assert.ok((report.flaggedCuts?.length ?? 0) >= 1, `expected flaggedCuts entry on "${label}"`);
  }
  assert.equal(rephraseAutoCut, 0);
  assert.equal(rephraseFlagged, 8);

  // Real-speech retake shapes (a-e): near-identical complete sentences, changed small word, multi-clause pause-split repeat, changed number, three tries.
  const fiveShapes: Array<[string, string[], "auto" | "flag"]> = [
    ["shape (a) ASR word split mishear", ["Check what happened to you or valve.", "Check what happened to your valve."], "flag"],
    ["shape (a) wrong final word", ["The lamp points to the wrong spot in the room.", "The lamp points to the wrong spot in the hall."], "flag"],
    ["shape (b) changed small word", ["Pump checks if own seal when air enters.", "Pump checks its own seal when air enters."], "flag"],
    ["shape (c) pause-split multi-clause repeat", ["Out", "in winter, even", "though", "out", "in winter, even though the rubber cools.", "Out in winter, even though the rubber cools."], "auto"],
    ["shape (c) pause-split with added tail", ["It locks", "all four rings tight.", "It locks all four brass rings tight until morning."], "flag"],
    ["shape (d) number heard differently", ["The gauge drops by the sixth each week.", "The gauge drops by about 38 millionth each week."], "flag"],
    ["shape (e) three tries of one line", ["The tiny spring seals the brass stem.", "The tiny spring seals the metal stem.", "The tiny spring seals the brass stem shut."], "flag"],
  ];
  for (const [label, clauses, expectKind] of fiveShapes) {
    const words = mk(clauses);
    const res = detectUnscriptedRetakes(words);
    if (expectKind === "auto") {
      assert.ok(res.autoCuts.length >= 2, `expected multi-clause auto-cuts on "${label}", got ${JSON.stringify(res)}`);
    } else {
      assert.equal(res.autoCuts.length, 0, `expected "${label}" to stay in audio (flagged, not auto-removed)`);
      assert.ok(res.reviewCuts.length >= 1, `expected "${label}" to be flagged with both texts, got ${JSON.stringify(res)}`);
      assert.ok(res.reviewCuts[0].keptText.length > 0, `expected keptText on "${label}"`);
      if (label.includes("three tries")) {
        assert.ok(res.reviewCuts.length >= 2, `expected both earlier tries flagged on "${label}", got ${res.reviewCuts.length}`);
      }
    }
  }

  // Boundary alignment & single-entry checks from real-speech failure shapes (synthetic sentences only):
  // 1) Unique sentence right before a repeat must never be pulled into a cut or flagged span.
  const rainWords = mk(["Rain wins.", "Without the coat they get", "Without the coat they get wet by about ten minutes."]);
  const rainReport = planTrim(rainWords[rainWords.length - 1].end + 0.3, rainWords, []);
  const rainRemovedSpans = [...(rainReport.retakeCuts ?? []), ...(rainReport.flaggedCuts ?? [])];
  const rainSurviving = rainWords.filter((w) => !rainRemovedSpans.some((s) => (w.start + w.end) / 2 >= s.start - 0.01 && (w.start + w.end) / 2 <= s.end + 0.01));
  assert.equal(rainSurviving.map((w) => w.word).join(" "), "Rain wins. Without the coat they get wet by about ten minutes.");

  // 2) Half-sentence shift: pause-split earlier sentence + intervening unique sentence must align strictly to sentence start/end.
  const shiftWords = mk([
    "The old clock runs",
    "fast.",
    "So a phone soon checks the wrong spot",
    "in the time.",
    "Each satellite flies fast.",
    "So a phone soon checks the wrong spot in the sky.",
  ]);
  const shiftReport = planTrim(shiftWords[shiftWords.length - 1].end + 0.3, shiftWords, []);
  assert.equal(shiftReport.removedRetakes, 0);
  assert.equal(shiftReport.flaggedCuts?.length, 1);
  assert.equal(shiftReport.flaggedCuts?.[0].text, "So a phone soon checks the wrong spot in the time.");
  assert.equal(shiftReport.flaggedCuts?.[0].keptText, "So a phone soon checks the wrong spot in the sky.");
  const shiftAfterAllRemoved = shiftWords.filter((w) =>
    !(shiftReport.flaggedCuts ?? []).some((s) => (w.start + w.end) / 2 >= s.start - 0.01 && (w.start + w.end) / 2 <= s.end + 0.01),
  );
  assert.equal(
    shiftAfterAllRemoved.map((w) => w.word).join(" "),
    "The old clock runs fast. Each satellite flies fast. So a phone soon checks the wrong spot in the sky.",
  );

  // 3) One flagged line per multi-clause retry (never split one try across two adjacent flagged entries).
  const oneTryWords = mk([
    "Rain wins.",
    "It's the week after that pull",
    "starts pulling things to things off.",
    "It's the weak gravity that",
    "starts pulling things off.",
    "Sunlight returns.",
  ]);
  const oneTryReport = planTrim(oneTryWords[oneTryWords.length - 1].end + 0.3, oneTryWords, []);
  assert.equal(oneTryReport.removedRetakes, 0);
  assert.equal(oneTryReport.flaggedCuts?.length, 1, `expected 1 merged flagged entry, got ${JSON.stringify(oneTryReport.flaggedCuts)}`);
  assert.equal(oneTryReport.flaggedCuts?.[0].text, "It's the week after that pull starts pulling things to things off.");
  assert.equal(oneTryReport.flaggedCuts?.[0].keptText, "It's the weak gravity that starts pulling things off.");

  // 3b) Whole-sentence-run recall across all 5 real-speech missed shapes (Result Check 1 & 2):
  const sentenceRunShapes: Array<[string, string[], string, string]> = [
    [
      "pause-split with dropped small word",
      ["Up in the hills, even though the old bus engine stalls.", "Up in the hills, even though", "old bus engine stalls."],
      "Up in the hills, even though the old bus engine stalls.",
      "Up in the hills, even though old bus engine stalls.",
    ],
    [
      "multi-pause split with two small word changes",
      ["Still,", "Newton", "worked out that light does not trick the same way.", "Still, Newton worked out that the light does not take", "the same way."],
      "Still, Newton worked out that light does not trick the same way.",
      "Still, Newton worked out that the light does not take the same way.",
    ],
    [
      "stuttered sentence vs unpunctuated second try",
      ["It's the week after that pull starts pulling things to things off.", "It's the week after that start pulling things off"],
      "It's the week after that pull starts pulling things to things off.",
      "It's the week after that start pulling things off",
    ],
    [
      "inflected opening and singular/plural noun",
      ["Thinking of notes saying we should test the gasket first.", "Think of a note saying we should test the gasket first."],
      "Thinking of notes saying we should test the gasket first.",
      "Think of a note saying we should test the gasket first.",
    ],
    [
      "two sentences read twice (whole 2-sentence run)",
      ["Each bird", "flies fast.", "So a hunter", "aims at the wrong spot", "in the time.", "Each bird flies fast.", "So a hunter aims at the wrong spot in the sky."],
      "Each bird flies fast. So a hunter aims at the wrong spot in the time.",
      "Each bird flies fast. So a hunter aims at the wrong spot in the sky.",
    ],
  ];
  for (const [label, clauses, expectFlag, expectKept] of sentenceRunShapes) {
    const before = "Rain wins today.";
    const after = "Sunlight returns tomorrow.";
    const wrapped = mk([before, ...clauses, after]);
    const rep = planTrim(wrapped[wrapped.length - 1].end + 0.3, wrapped, []);
    assert.equal(rep.removedRetakes, 0, `${label}: near-identical repeat must be flagged, not silently removed`);
    assert.equal(rep.flaggedCuts?.length, 1, `${label}: expected 1 flagged run, got ${JSON.stringify(rep.flaggedCuts)}`);
    assert.equal(rep.flaggedCuts?.[0].text, expectFlag, `${label}: wrong flagged span`);
    assert.equal(rep.flaggedCuts?.[0].keptText, expectKept, `${label}: wrong keptText`);
    // Result Check (1) & (2): removing the mark keeps both unique bookends and leaves the final reading ONCE (never twice).
    const drop = [...(rep.retakeCuts ?? []), ...(rep.flaggedCuts ?? [])];
    const leftText = wrapped
      .filter((w) => !drop.some((s) => (w.start + w.end) / 2 >= s.start - 0.01 && (w.start + w.end) / 2 <= s.end + 0.01))
      .map((w) => w.word)
      .join(" ");
    assert.equal(leftText, `${before} ${expectKept} ${after}`, `${label}: result after removing mark was damaged or left repeated`);
  }

  // 4) Damage & content-coverage proof across ALL 48 pairs + ALL 7 shapes wrapped in unique single-take sentences:
  //    removing EVERY auto-cut AND EVERY flagged span must NEVER damage any sentence said only once or the final reading.
  const FN_WORDS = new Set([
    "a", "an", "the", "and", "or", "but", "so", "if", "of", "to", "in", "on", "at", "by", "for", "from", "with",
    "is", "are", "was", "were", "be", "been", "being", "it", "its", "this", "that", "these", "those",
    "i", "you", "we", "they", "he", "she", "my", "your", "our", "their", "as", "just", "very", "basically", "actually",
    "can", "could", "will", "would", "should", "do", "does", "did", "have", "has", "had",
    "some", "more", "why", "how", "what", "when", "where", "who", "no", "not",
  ]);
  const normTok = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
  const stemTok = (s: string) => (s.length > 4 ? s.replace(/(?:ing|ed|es|s)$/, "") : s);
  const allCases: Array<[string, string[]]> = [
    ...meantPairs,
    ...clearRestarts,
    ...rephrasedRetries,
    ...fiveShapes.map(([label, clauses]): [string, string[]] => [label, clauses]),
  ];
  for (const [label, clauses] of allCases) {
    const beforeLine = "Rain wins today.";
    const afterLine = "Sunlight returns tomorrow.";
    const finalClause = clauses[clauses.length - 1];
    const wrapped = mk([beforeLine, ...clauses, afterLine]);
    const rep = planTrim(wrapped[wrapped.length - 1].end + 0.3, wrapped, []);
    // Every flagged cut must be multi-word, have keptText, and have every content word accounted for in keptText (or counterpart).
    for (const flag of rep.flaggedCuts ?? []) {
      const fToks = flag.text.split(/\s+/).map(normTok).filter(Boolean);
      const kToks = (flag.keptText ?? "").split(/\s+/).map(normTok).filter(Boolean);
      assert.ok(fToks.length >= 2, `${label}: single-word flagged item "${flag.text}"`);
      assert.ok(kToks.length >= 2, `${label}: missing keptText on "${flag.text}"`);
      const kStems = new Set(kToks.map(stemTok));
      const fContent = fToks.filter((w) => !FN_WORDS.has(w));
      const kContent = kToks.filter((w) => !FN_WORDS.has(w));
      const unmatchedInF = fContent.filter((w) => !kToks.includes(w) && !kStems.has(stemTok(w)));
      const unmatchedInK = kContent.filter((w) => !fToks.includes(w) && !fToks.map(stemTok).includes(stemTok(w)));
      if (unmatchedInF.length > 0) {
        assert.ok(unmatchedInK.length > 0, `${label}: flagged "${flag.text}" has unmatched content ${JSON.stringify(unmatchedInF)} with no counterpart in "${flag.keptText}"`);
      }
    }
    // Simulate removing EVERY executed retake cut AND EVERY flagged span.
    const drop = [...(rep.retakeCuts ?? []), ...(rep.flaggedCuts ?? [])];
    const leftText = wrapped
      .filter((w) => !drop.some((s) => (w.start + w.end) / 2 >= s.start - 0.01 && (w.start + w.end) / 2 <= s.end + 0.01))
      .map((w) => w.word)
      .join(" ");
    assert.ok(leftText.startsWith(beforeLine), `${label}: unique opener damaged -> "${leftText}"`);
    assert.ok(leftText.endsWith(afterLine), `${label}: unique closer damaged -> "${leftText}"`);
    assert.ok(leftText.includes(finalClause), `${label}: final kept reading "${finalClause}" damaged -> "${leftText}"`);
  }

  // Script-free verbatim island merge recovers a clear repeat that whole-file ASR smoothed away.
  const smoothed = [
    { word: "Inside", start: 0.2, end: 0.5 },
    { word: "the", start: 0.5, end: 0.7 },
    { word: "stem", start: 0.7, end: 1.2 },
    { word: "sits", start: 1.2, end: 1.6 },
    { word: "a", start: 1.6, end: 1.7 },
    { word: "pin.", start: 1.7, end: 2.1 },
  ];
  const verbatim = [
    { word: "Inside", start: 0.2, end: 0.45 },
    { word: "the", start: 0.45, end: 0.6 },
    { word: "stem", start: 0.6, end: 0.85 },
    { word: "Inside", start: 1.05, end: 1.25 },
    { word: "the", start: 1.25, end: 1.4 },
    { word: "stem", start: 1.4, end: 1.6 },
    { word: "sits", start: 1.6, end: 1.8 },
    { word: "a", start: 1.8, end: 1.9 },
    { word: "pin.", start: 1.9, end: 2.1 },
  ];
  const merged = mergeVerbatimIslands(smoothed, verbatim);
  assert.equal(detectUnscriptedRetakes(merged).autoCuts.length, 1);
  assert.deepEqual(
    utteranceIslands(25, [{ start: 8.0, end: 8.5 }, { start: 17.0, end: 17.5 }]),
    [{ start: 0, end: 8.25 }, { start: 8.25, end: 17.25 }, { start: 17.25, end: 25 }],
  );
});

test("property: across 40 seeded takes with drifting ASR timestamps, pause-only cuts never land inside a voiced phrase, keep every kept word whole, and remove every cut word cleanly", () => {
  let state = 1337;
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let seed = 0; seed < 40; seed++) {
    const gap1 = 0.14 + rand() * 0.4;
    const gap2 = 0.5 + rand() * 1.2;
    const p1Start = 0.3, p1End = 1.5;
    const p2Start = p1End + gap1, p2End = p2Start + 1.4;
    const p3Start = p2End + gap2, p3End = p3Start + 1.2;
    const dur = p3End + 0.4;
    const samples = new Float32Array(Math.ceil(dur * RATE));
    const fill = (a: number, b: number) => {
      for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) {
        samples[i] = 0.2 * Math.sin(2 * Math.PI * 190 * i / RATE);
      }
    };
    fill(p1Start, p1End);
    fill(p2Start, p2End);
    fill(p3Start, p3End);
    const pauses = findPauses(samples, RATE, 1);
    const valleys = findQuietValleys(samples, RATE, 1);
    // Deliberately jitter ASR retake end by -0.18 s to +0.18 s (simulating both early end and overshoot into next word).
    const drift = (rand() - 0.5) * 0.36;
    const retakeEnd = Math.max(p1Start + 0.2, Math.min(p2End - 0.2, p1End + drift));
    const words = [
      { word: "We", start: p1Start, end: (p1Start + retakeEnd) / 2 },
      { word: "start", start: (p1Start + retakeEnd) / 2, end: retakeEnd },
      { word: "We", start: p2Start, end: p2Start + 0.4 },
      { word: "start", start: p2Start + 0.4, end: p2Start + 0.8 },
      { word: "cleanly.", start: p2Start + 0.8, end: p2End - 0.35 },
      { word: "Done.", start: p3Start, end: p3End - 0.35 },
    ];
    const aligned = alignWordsToAcousticPauses(words, pauses, valleys, dur);
    const report = planTrim(dur, aligned, [], [], pauses, [], valleys);
    assert.equal(report.removedRetakes, report.retakeCuts?.length ?? 0);
    const phrases = [[p1Start, p1End], [p2Start, p2End], [p3Start, p3End]];
    // 1. No cut edge inside a voiced phrase.
    for (const seg of report.keptSegments) {
      for (const edge of [seg.start, seg.end]) {
        if (edge <= 0.02 || edge >= dur - 0.02) continue;
        for (const [a, b] of phrases) {
          assert.ok(!(edge > a + 0.025 && edge < b - 0.025),
            `seed ${seed}: cut edge ${edge.toFixed(3)} landed inside phrase [${a.toFixed(3)}..${b.toFixed(3)}]`);
        }
      }
    }
    // 2. Every kept word (words[2..5] on phrases 2 & 3) is completely preserved in keptSegments.
    for (const keptPhrase of [[p2Start, p2End], [p3Start, p3End]]) {
      const covered = report.keptSegments.some((s) => s.start <= keptPhrase[0] + 0.01 && s.end >= keptPhrase[1] - 0.01);
      assert.ok(covered, `seed ${seed}: kept phrase [${keptPhrase[0].toFixed(3)}..${keptPhrase[1].toFixed(3)}] was clipped or lost`);
    }
    // 3. If the retake was executed (not held back), none of the removed phrase's speech remains in keptSegments.
    if (report.removedRetakes > 0) {
      const leaked = report.keptSegments.some((s) => Math.min(s.end, p1End - 0.03) > Math.max(s.start, p1Start + 0.03));
      assert.ok(!leaked, `seed ${seed}: removed retake phrase [${p1Start}..${p1End}] leaked into keptSegments`);
    }
  }
});

// Words 0.4 s apart with touching times, as a recogniser gives them.
const readOut = (text: string, lines: string[] = []) => {
  const words = text.split(" ").map((word, i) => ({ word, start: i * 0.4, end: (i + 1) * 0.4 }));
  return planTrim(words.length * 0.4, words, [], lines);
};
const cutTexts = (text: string, lines: string[] = []) => readOut(text, lines).retakeCuts!.map((cut) => cut.text);

test("a repeat the script has is kept, whether numbers are written as digits or words", () => {
  const bits = ["Take four bits from that photo: one, zero, zero, one."];
  assert.deepEqual(cutTexts("Take four bits from that photo: 1, 0, 0, 1.", bits), []);
  assert.deepEqual(cutTexts("Take four bits from that photo: one, zero, zero, one.", ["Take 4 bits from that photo: 1, 0, 0, 1."]), []);
  assert.deepEqual(cutTexts("They say 2012, 2012 again.", ["They say two thousand twelve, two thousand twelve again."]), []);
  assert.deepEqual(cutTexts("They say two thousand twelve, two thousand twelve again.", ["They say 2012, 2012 again."]), []);
});

test("a repeat the script does not have is still cut, also between numbers", () => {
  const bits = ["Take four bits from that photo: one, zero, zero, one."];
  assert.deepEqual(cutTexts("Take four bits from that photo: 1, 0, 0, 0, 1.", bits), ["0,"]);
  assert.deepEqual(cutTexts("Take four bits from that photo: one, zero, zero, zero, one.", bits), ["zero,"]);
  assert.deepEqual(cutTexts("It was 2012, 2012 when we met.", ["It was two thousand twelve when we met."]), ["2012,"]);
  assert.deepEqual(cutTexts("Look at the the camera now.", ["Look at the camera now."]), ["the"]);
});

test("without a script a repeated digit in a number being read out is kept and shown to the person", () => {
  for (const text of ["The code is 1, 0, 0, 1.", "The code is one zero zero one."]) {
    const report = readOut(text);
    assert.deepEqual(report.retakeCuts, [], text);
    assert.deepEqual(report.flaggedCuts?.map((cut) => cut.text.replace(",", "")), [text.includes("1") ? "0" : "zero"], text);
  }
});

test("property: every number to 9999 in words has the same digits as written in figures", () => {
  const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
  const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
  const say = (n: number): string => n < 20 ? small[n]
    : n < 100 ? [tens[Math.floor(n / 10) - 2], n % 10 ? small[n % 10] : ""].join(" ").trim()
    : n < 1000 ? `${small[Math.floor(n / 100)]} hundred ${n % 100 ? say(n % 100) : ""}`.trim()
    : `${say(Math.floor(n / 1000))} thousand ${n % 1000 ? say(n % 1000) : ""}`.trim();
  for (let n = 0; n < 10_000; n++) assert.equal(asDigits(say(n)), asDigits(String(n)), say(n));
});
