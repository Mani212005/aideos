/**
 * File Description: Measured-property tests for the voice continuity pass and the cleanup chain: breaths are lowered and never boosted, word endings are left alone, digital silence gets the take's own room tone, and every cut is crossfaded.
 * Inputs and outputs: Synthetic voice-like PCM with seeded room noise, breath-like and sibilant-like bursts and digital gaps -> noise floor, breath level and cut discontinuity assertions.
 * Used by: bun run test (scripts/runTests.ts) and CI.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { encodeWav } from "../../pcm";
import { autoTrim } from "./autoTrim";
import { readSamples } from "./sampleFiles";
import {
  detectBreaths,
  digitalSilenceRuns,
  fillDigitalSilence,
  improveContinuity,
  mapSpansThroughEdit,
  measureCleanliness,
  tameBreaths,
  voiceLevels,
} from "./voiceContinuity";

const RATE = 48000;

// Seeded uniform noise in [-1, 1] so every run measures the same signal.
function noiseSource(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

// Band-passes a buffer in place with one RBJ biquad, to shape noise into breath-like or sibilant-like air.
function bandpass(samples: Float32Array, centreHz: number, q: number): Float32Array {
  const w = (2 * Math.PI * centreHz) / RATE;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const [b0, b2, a1, a2] = [alpha / a0, -alpha / a0, (-2 * Math.cos(w)) / a0, (1 - alpha) / a0];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    samples[i] = y;
  }
  return samples;
}

// Scales a buffer to a target RMS level in dBFS.
function atLevel(samples: Float32Array, db: number): Float32Array {
  const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
  const gain = 10 ** (db / 20) / rms;
  return samples.map((x) => x * gain);
}

// Shaped noise burst with smooth raised-cosine edges.
function burst(seconds: number, centreHz: number, q: number, db: number, seed: number): Float32Array {
  const next = noiseSource(seed);
  const raw = bandpass(Float32Array.from({ length: Math.round(seconds * RATE) }, () => next()), centreHz, q);
  const shaped = atLevel(raw, db);
  const edge = Math.round(0.03 * RATE);
  for (let i = 0; i < edge; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / edge);
    shaped[i] *= g;
    shaped[shaped.length - 1 - i] *= g;
  }
  return shaped;
}

// Voiced, vowel-like tone: a 140 Hz harmonic stack at a set level.
function vowel(seconds: number, db: number): Float32Array {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    out[i] = Math.sin(2 * Math.PI * 140 * t) + 0.5 * Math.sin(2 * Math.PI * 280 * t) + 0.25 * Math.sin(2 * Math.PI * 420 * t);
  }
  return atLevel(out, db);
}

/** A take laid out on a timeline: speech, a breath in a pause, a word-final "s", and optional exact-zero gaps. */
interface Take {
  samples: Float32Array;
  breath: { start: number; end: number };
  sibilant: { start: number; end: number };
}

// Builds a 6 s take over -62 dBFS room noise: vowel, sibilant straight after it, pause, breath, vowel, pause, vowel.
function buildTake(): Take {
  const samples = new Float32Array(6 * RATE);
  const room = noiseSource(7);
  const roomTone = atLevel(bandpass(Float32Array.from({ length: samples.length }, () => room()), 1500, 0.4), -62);
  samples.set(roomTone);
  const add = (at: number, part: Float32Array) => {
    const start = Math.round(at * RATE);
    for (let i = 0; i < part.length && start + i < samples.length; i++) samples[start + i] += part[i];
  };
  add(0.3, vowel(1.2, -18));
  add(1.5, burst(0.11, 6500, 1.2, -32, 11));
  add(2.3, burst(0.36, 2000, 0.8, -36, 13));
  add(2.8, vowel(1.2, -18));
  add(4.6, vowel(1.2, -18));
  return { samples, breath: { start: 2.3, end: 2.66 }, sibilant: { start: 1.5, end: 1.61 } };
}

// True when two spans overlap.
function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

test("a breath in a pause is found and lowered by at least 8 dB, no sample is ever boosted, and a word-final sibilant is left alone", () => {
  const take = buildTake();
  const breaths = detectBreaths(take.samples, RATE);
  assert.equal(breaths.length, 1, `expected exactly the one breath, got ${JSON.stringify(breaths)}`);
  assert.ok(overlaps(breaths[0], take.breath));
  assert.ok(!breaths.some((span) => overlaps(span, take.sibilant)), "a sound that follows speech is a word ending, not a breath");

  const levels = voiceLevels(take.samples, RATE);
  assert.ok(levels);
  const { samples: tamed, lowered } = tameBreaths(take.samples, RATE, 1, breaths, levels.floorDb);
  assert.equal(lowered, 1);
  for (let i = 0; i < tamed.length; i++) {
    assert.ok(Math.abs(tamed[i]) <= Math.abs(take.samples[i]) + 1e-9, `sample ${i} was boosted`);
  }
  const outside = (i: number) => i < breaths[0].start * RATE || i >= breaths[0].end * RATE;
  for (let i = 0; i < tamed.length; i++) if (outside(i)) assert.equal(tamed[i], take.samples[i]);
  const before = measureCleanliness(take.samples, RATE, 1, [take.breath]);
  const after = measureCleanliness(tamed, RATE, 1, [take.breath]);
  assert.ok(before.breathBelowSpeechDb !== null && after.breathBelowSpeechDb !== null);
  assert.ok(after.breathBelowSpeechDb <= before.breathBelowSpeechDb - 8,
    `breath went from ${before.breathBelowSpeechDb} to ${after.breathBelowSpeechDb} dB below speech`);
  assert.ok(after.breathBelowSpeechDb >= after.noiseBelowSpeechDb, "a breath is never pushed under the room floor");
});

test("digital silence is filled with the take's own room tone: no zero runs, no noise switches, same length", () => {
  const take = buildTake();
  const gapped = new Float32Array(take.samples);
  gapped.fill(0, Math.round(1.8 * RATE), Math.round(2.2 * RATE));
  gapped.fill(0, Math.round(4.1 * RATE), Math.round(4.5 * RATE));
  const before = measureCleanliness(gapped, RATE);
  assert.ok(before.digitalSilenceSec >= 0.79);
  assert.equal(before.noiseSwitches, 4);

  const filled = fillDigitalSilence(gapped, RATE);
  assert.equal(filled.samples.length, gapped.length);
  assert.equal(filled.gapsFilled, 2);
  const after = measureCleanliness(filled.samples, RATE);
  assert.equal(after.digitalSilenceSec, 0);
  assert.equal(after.noiseSwitches, 0);
  // The filled gap sits at the room's own level, within 3 dB of the original room tone there.
  const rmsDb = (data: Float32Array, from: number, to: number) => {
    let sum = 0;
    for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) sum += data[i] * data[i];
    return 10 * Math.log10(sum / ((to - from) * RATE));
  };
  assert.ok(Math.abs(rmsDb(filled.samples, 1.85, 2.15) - rmsDb(take.samples, 1.85, 2.15)) <= 3);
  assert.equal(after.hardCuts, 0, "room tone fades in and out with no click");
});

test("a take with no room tone at all keeps its gaps and says so instead of inventing noise", () => {
  const samples = new Float32Array(2 * RATE);
  samples.set(vowel(0.6, -18), 0);
  samples.set(vowel(0.6, -18), RATE);
  const result = improveContinuity(samples, RATE);
  assert.equal(result.report.digitalGapsFilled, 0);
  assert.equal(result.report.roomToneAvailableSec, 0);
  assert.equal(improveContinuity(buildTake().samples, RATE).report.roomToneAvailableSec, null, "no gap means nothing to fill");
});

test("hard splices are counted as cuts and the cleanup's crossfaded edit of a noisy take has none, no digital silence and quieter breaths", (t) => {
  // Two vowels butted together mid-cycle: the classic click of a cut made without a crossfade.
  const a = vowel(0.5, -18);
  const b = vowel(0.5, -18).map((x) => -x);
  const spliced = new Float32Array(a.length + b.length);
  spliced.set(a, 0);
  spliced.set(b.subarray(137), a.length);
  assert.ok(measureCleanliness(spliced, RATE).hardCuts >= 1);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-continuity-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const take = buildTake();
  const withGap = new Float32Array(take.samples);
  withGap.fill(0, Math.round(4.1 * RATE), Math.round(4.5 * RATE));
  const input = path.join(dir, "take.wav");
  const output = path.join(dir, "clean.wav");
  fs.writeFileSync(input, encodeWav(withGap, RATE));
  const original = fs.readFileSync(input);
  const report = autoTrim(input, output, { polish: true });
  assert.ok(original.equals(fs.readFileSync(input)), "the original recording is never written");
  assert.ok(report.keptSegments.length > 1, "the long pauses are shortened");
  assert.ok(report.keptSegments.slice(1).every((segment) => segment.crossfadeSec > 0), "every cut is crossfaded");
  assert.equal(report.continuity?.breathsLowered, 1);
  assert.equal(report.polishBackend, "ffmpeg");
  assert.ok(report.neuralSkipped, "the report says why the neural enhancer did not run");
  assert.equal(report.transcriptSource, "silence-only");
  assert.ok(report.whisperSkipped, "the report says why whisper-cli did not run");

  const raw = readSamples(input);
  const clean = readSamples(output);
  const before = measureCleanliness(raw.samples, RATE, raw.channels, [take.breath]);
  const after = measureCleanliness(clean.samples, RATE, clean.channels, mapSpansThroughEdit([take.breath], report.keptSegments));
  assert.equal(after.hardCuts, 0);
  assert.equal(after.digitalSilenceSec, 0);
  assert.equal(after.noiseSwitches, 0);
  assert.ok(before.breathBelowSpeechDb !== null && after.breathBelowSpeechDb !== null);
  assert.ok(after.breathBelowSpeechDb < before.breathBelowSpeechDb - 6, "mastering never lifts the breath back up");
  // A quiet room is only lightly denoised; the room must never come up against the speech (1 dB measuring tolerance).
  assert.ok(after.noiseBelowSpeechDb <= before.noiseBelowSpeechDb + 1, "room noise is no louder against the speech than before");
});

test("keepTiming cleans without a single cut, so the output is exactly as long as the input", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-keep-timing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "narration.wav");
  const output = path.join(dir, "clean.wav");
  const take = buildTake();
  fs.writeFileSync(input, encodeWav(take.samples, RATE));
  const report = autoTrim(input, output, { polish: true, keepTiming: true });
  assert.equal(report.keptTiming, true);
  assert.equal(report.keptSegments.length, 1);
  assert.equal(readSamples(output).samples.length, take.samples.length);
});

test("property: over 40 seeded takes the continuity pass never boosts a sample outside filled gaps, never changes the length, and leaves no interior digital silence where room tone exists", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const next = noiseSource(seed * 7919);
    const seconds = 2 + Math.floor(((next() + 1) / 2) * 3);
    const samples = new Float32Array(seconds * RATE);
    const roomDb = -70 + ((next() + 1) / 2) * 20;
    const room = atLevel(Float32Array.from({ length: samples.length }, () => next()), roomDb);
    samples.set(room);
    // Random voiced phrases, breath-like bursts and exact-zero gaps at random places.
    for (let k = 0; k < 4; k++) {
      const at = Math.floor(((next() + 1) / 2) * (samples.length - RATE));
      const part = k % 2 ? burst(0.2 + 0.3 * ((next() + 1) / 2), 1500 + 1000 * next(), 0.8, -40 + 8 * next(), seed * 31 + k) : vowel(0.5, -20 + 4 * next());
      for (let i = 0; i < part.length; i++) samples[at + i] += part[i];
    }
    const gapAt = Math.floor(((next() + 1) / 2) * (samples.length - RATE / 2)) + RATE / 10;
    const gapEnd = Math.min(samples.length - 1, gapAt + Math.floor(RATE * (0.05 + 0.3 * ((next() + 1) / 2))));
    samples.fill(0, gapAt, gapEnd);

    const { samples: out, report } = improveContinuity(samples, RATE);
    assert.equal(out.length, samples.length, `seed ${seed}: length changed`);
    // Only digital-silence runs (the gap plus any neighbouring sample already under the threshold) may gain room tone.
    const filled = digitalSilenceRuns(samples, RATE);
    assert.ok(filled.some((run) => run.start <= gapAt && run.end >= gapEnd), `seed ${seed}: the gap was not found`);
    for (let i = 0; i < out.length; i++) {
      if (filled.some((run) => i >= run.start && i < run.end)) continue;
      assert.ok(Math.abs(out[i]) <= Math.abs(samples[i]) + 1e-9, `seed ${seed}: sample ${i} was boosted`);
    }
    if ((report.roomToneAvailableSec ?? 0) > 0) {
      assert.equal(measureCleanliness(out, RATE).digitalSilenceSec, 0, `seed ${seed}: digital silence left behind`);
    }
  }
});
