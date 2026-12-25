/**
 * File Description: Tests for comparing a narration with its script line by line (Firstmate decision 2026-12-25): a missing, cut-off or repeated line never passes, one misheard word never rejects a good narration, and what cannot be judged is said.
 * Inputs and outputs: written lines and stand-in transcripts, no speech recognition -> pass or fail on the verdict and the named line.
 * Used by: bun run test.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { narrationCheckStatus } from "./narrationCheckStatus";
import { checkNarrationPronunciation, narrationLineNotes, PronunciationAsrUnavailableError, type NarrationLine } from "./narrationPronunciation";
import { encodeWav } from "./pcm";

const LINES = [
  "The first model learned to read a sentence one word at a time.",
  "Every seat in the room was taken long before the first talk.",
  "In 1984 about 25% of the GPUs were already busy.",
  "The people who had built the machine were given the front seats.",
];
const RATE = 16000;

// Checks a script against what was heard in the whole narration and, for each line heard again, on its own (as written unless given).
async function check(whole: string, alone: Record<number, string> = {}, lines = LINES, silent: number[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "narration-lines-test-"));
  const wav = path.join(dir, "voiceover.wav");
  const samples = new Float32Array(lines.length * RATE).map((_, i) => (silent.includes(Math.floor(i / RATE) + 1) ? 0 : 0.2 * Math.sin(i / 5)));
  fs.writeFileSync(wav, encodeWav(samples, RATE));
  const placed: NarrationLine[] = lines.map((text, i) => ({ text, startSec: i, durationSec: 1 }));
  const heard: string[] = [];
  try {
    const report = await checkNarrationPronunciation(lines.join(" "), wav, {
      env: {},
      lines: placed,
      transcriber: (file) => {
        heard.push(path.basename(file));
        const line = Number(/line-(\d+)\.wav$/.exec(file)?.[1] ?? 0);
        return { engine: "test", model: "test", transcript: line === 0 ? whole : alone[line] ?? lines[line - 1] };
      },
    });
    return { report, listens: heard.length };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const said = (replace: Record<number, string>) => LINES.map((line, i) => replace[i + 1] ?? line).join(" ");

test("a clean narration passes with the one listen the check already makes, however numbers and names are written", async () => {
  const { report, listens } = await check(said({ 3: "In nineteen eighty-four about twenty five percent of the G.P.U.s were already busy." }));
  assert.equal(report.status, "passed", report.failures.join("; "));
  assert.equal(listens, 1);
  assert.equal(report.lines?.checked, 4);
});

for (const [what, heard, line] of [
  ["missing", "", 1],
  ["cut off", "The first model learned to read a sentence one", 1],
  ["cut off", "The people who had built the machine were given the front", 4],
  ["repeated", `${LINES[0]} ${LINES[0]}`, 1],
] as const) {
  test(`a line that is ${what} fails by name when both listens agree, and passes when the second hears it whole: "${heard.slice(0, 60)}"`, async () => {
    const bad = await check(said({ [line]: heard }), { [line]: heard });
    assert.equal(bad.report.status, "failed");
    assert.match(bad.report.failures.join("; "), new RegExp(`Line ${line} \\(.*${what}`));
    const misheard = await check(said({ [line]: heard }));
    assert.equal(misheard.report.status, "passed", misheard.report.failures.join("; "));
    assert.deepEqual(misheard.report.lines?.heardAgain, [line]);
  });
}

test("one ordinary word heard differently is reported and does not block", async () => {
  const { report, listens } = await check(said({ 1: "The first model learned to read a sentence one bird at a time." }));
  assert.equal(report.status, "passed");
  assert.equal(listens, 1);
  assert.deepEqual(report.lines?.differences, [{ line: 1, written: "word", heard: "bird" }]);
  assert.match(narrationLineNotes(report).join("\n"), /line 1 "word" as "bird"/);
});

test("a listed name wrong both times fails when it is left out or known to be said wrong, and is shown with its moment when it was heard as another word", async () => {
  const seed = "Every seed in the room was taken long before the first talk.";
  assert.equal((await check(said({ 2: seed }))).report.status, "passed");
  assert.match((await check(said({ 2: seed }), { 2: seed })).report.failures.join("; "), /"seat".*heard mispronunciation "seed"/);
  const place = "Every place in the room was taken long before the first talk.";
  const swapped = said({ 1: "The first model learned to read a sentence one seat at a time.", 2: place });
  const { report } = await check(swapped, { 2: place });
  assert.equal(report.status, "passed", report.failures.join("; "));
  assert.deepEqual(report.lines?.namesToCheck.map(({ line, written, heard, atSec }) => [line, written, heard, Math.floor(atSec)]), [[2, "seat", "place", 1]]);
  assert.match(narrationLineNotes(report).join("\n"), /CHECK THIS WORD: "seat" near 0:01 \(line 2\), heard as "place"/);
  const leftOut = "Every in the room was taken long before the first talk.";
  assert.match((await check(said({ 2: leftOut }), { 2: leftOut })).report.failures.join("; "), /"seat"/);
});

test("letters spelled out and a possessive without its apostrophe are heard as written", async () => {
  const lines = ["The fix is H N S W: a small world of points.", "Now Anthropic's repository had become enormous."];
  const { report, listens } = await check("The fix is HNSW, a small world of points. Now Anthropics repository had become enormous.", {}, lines);
  assert.equal(report.status, "passed", report.failures.join("; "));
  assert.equal(listens, 1);
});

test("the wrong recording is rejected without hearing every line again", async () => {
  const lines = Array.from({ length: 12 }, (_, i) => `${LINES[i % 4]} Part ${i}.`);
  const wrong = "Something completely unrelated";
  const { report, listens } = await check(wrong, Object.fromEntries(lines.map((_, i) => [i + 1, wrong])), lines);
  assert.equal(report.status, "failed");
  assert.equal(listens, 6);
  assert.match(report.failures.join("; "), /7 more line\(s\) also look wrong/);
});

test("lines that are not English are named as not checked, and only their silence fails", async () => {
  const lines = [LINES[0], "Namaste, aaj hum dekhenge ki yeh kaise kaam karta hai.", "नमस्ते दोस्तो"];
  const { report } = await check(`${LINES[0]} Some words that mean nothing here`, {}, lines);
  assert.equal(report.status, "passed", report.failures.join("; "));
  assert.deepEqual(report.lines?.notJudged.map((entry) => entry.line), [2, 3]);
  assert.match(narrationLineNotes(report).join("\n"), /NOT CHECKED: line\(s\) 2, because it mixes in Hindi/);
  assert.match((await check(LINES[0], {}, lines, [3])).report.failures.join("; "), /Line 3 .*missing/);
});

test("without a recogniser a script with no listed name is reported as not checked, never as passed", async () => {
  const report = await checkNarrationPronunciation(LINES[0], "/tmp/unused.wav", {
    env: {},
    lines: [{ text: LINES[0], startSec: 0, durationSec: 1 }],
    transcriber: () => { throw new PronunciationAsrUnavailableError("no local speech-to-text engine installed"); },
  });
  assert.equal(report.status, "not_checked");
  assert.match(report.reason ?? "", /were not looked for/);
});

test("a package says whether its voice was checked: compared, changed since, partly not English, or not made here", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "narration-status-test-"));
  const words = [{ word: "Hello", start: 0, end: 1 }];
  const write = (file: string, data: unknown) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data));
  const lines = { checked: 1, notJudged: [] as unknown[], heardAgain: [], differences: [], namesToCheck: [] as unknown[] };
  try {
    assert.equal(narrationCheckStatus(dir), null);
    fs.writeFileSync(path.join(dir, "voiceover.wav"), "");
    assert.equal(narrationCheckStatus(dir)?.checked, false);
    write("voiceover_words.json", { words });
    write("narration.json", { words, pronunciationCheck: { lines } });
    assert.equal(narrationCheckStatus(dir)?.checked, true);
    write("narration.json", { words, pronunciationCheck: { lines: { ...lines, notJudged: [{ line: 2, reason: "it mixes in Hindi" }] } } });
    assert.match(narrationCheckStatus(dir)?.detail ?? "", /line 2 \(it mixes in Hindi\)/);
    write("narration.json", { words, pronunciationCheck: { lines: { ...lines, namesToCheck: [{ line: 1, written: "Gemini", heard: "gemina", atSec: 62 }] } } });
    assert.match(narrationCheckStatus(dir)?.listenTo ?? "", /"Gemini" near 1:02/);
    write("voiceover_words.json", { words: [{ word: "Other", start: 0, end: 1 }] });
    assert.match(narrationCheckStatus(dir)?.detail ?? "", /changed after it was checked/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
