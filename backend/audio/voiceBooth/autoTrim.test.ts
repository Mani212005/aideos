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
import { cachedModel, pieces as soundPieces, whisperWords } from "./localWhisper";
import { scriptSplit } from "./scriptSplit";
import { falseStarts } from "./falseStarts";
import { addFalseStarts, detectRetakes, planTrim, RATE, transcriptWords } from "./trimPlan";

test("reading decks preserve narration and give a 45 to 60 second cut with hook and payoff", () => {
  const prose = Array.from({ length: 32 }, (_, i) => `This is the detail for example ${i}.`).join(" ");
  const { longDeck, shortDeck } = scriptSplit(`# Header\n\n**Why does this work?** ${prose} Now you know.`);
  assert.equal(longDeck.map((line) => line.text).join(" "), `Why does this work? ${prose} Now you know.`);
  assert.ok(longDeck.every((line) => line.cue && line.estimatedDurationSec > 0 && line.text.split(" ").length <= 13));
  assert.equal(shortDeck[0].cue, "HOOK - LEAN IN");
  assert.equal(shortDeck[shortDeck.length - 1].text, "Now you know.");
  assert.equal(shortDeck[shortDeck.length - 1].cue, "PUNCHLINE");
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
