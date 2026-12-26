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
import { autoTrim } from "./autoTrim";
import { cachedModel, whisperWords } from "./localWhisper";
import { scriptSplit } from "./scriptSplit";
import { detectRetakes, planTrim, RATE, transcriptWords } from "./trimPlan";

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
