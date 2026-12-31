/**
 * File Description: Measures and trims one recording outside the Studio event loop.
 * Inputs and outputs: Private working directory with raw.wav and options -> master.wav and report.
 * Used by: backend/rawClip/rawClip.ts through the Voice Booth process group.
 */
import fs from "node:fs";
import path from "node:path";
import { planTrim, transcriptWords } from "../audio/voiceBooth/trimPlan";
import { analyzeRoom } from "../audio/voiceBooth/analyzeRoom";
import { autoTrim } from "../audio/voiceBooth/autoTrim";
import type { TranscribedWord } from "../transcribe";

const dir = process.argv[2];
const raw = path.join(dir, "raw.wav");
const options = JSON.parse(fs.readFileSync(path.join(dir, "options.json"), "utf8"));
let badSound = false;
try {
  badSound = analyzeRoom(raw).noiseFloorDb > -32;
} catch {
  // autoTrim identifies silent and empty recordings below.
}
let words: TranscribedWord[] = [];
const repeats = () => process.stdout.write("repeats\n");
try {
  const report = autoTrim(raw, path.join(dir, "master.wav"), {
    ...options,
    narration: true,
    onProgress: (detail) => { if (detail.includes("second hearing")) repeats(); },
    onStep: (step) => { if (step === "cuts") repeats(); },
    onTranscript: (heard) => {
      if (Array.isArray(heard)) words = heard.filter((w): w is TranscribedWord => "word" in w);
    },
  });
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ report, words, badSound }));
} catch (error) {
  if (!(error instanceof Error && /Recording is silent|no audio samples|No audio remains/i.test(error.message))) throw error;
  // Silent captioned footage can supply timings without a voice or a recogniser.
  words = transcriptWords(options.transcript ?? [], options.rawDurationSec);
  if (words.length) repeats();
  const gaps = words.slice(1).flatMap((w, i) => w.start - words[i].end > 0.25 ? [{ start: words[i].end, end: w.start }] : []);
  const report = words.length ? planTrim(options.rawDurationSec, words, gaps, [], gaps) : null;
  if (!report) fs.copyFileSync(raw, path.join(dir, "master.wav"));
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ report, words, badSound: false }));
}
