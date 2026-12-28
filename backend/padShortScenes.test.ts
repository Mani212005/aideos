/**
 * File Description: Tests of padShortScenes: a line whose scene would be shorter than the shortest scene gets just enough silence after it, nothing else moves out of place, and audio with no short scene is returned as it is.
 * Inputs and outputs: assembled audio built from tone chunks -> the padded audio, its segment placements and its samples.
 * Used by: npm test (found by glob).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { assembleSegments, deriveShotDurations, padShortScenes, shotDurationsOnMillisecondGrid } from "./pcm";

const RATE = 24000;
const MIN = 0.5;
// A tone of the given length whose pitch is its own, so a moved piece can be recognised sample for sample.
const tone = (seconds: number, hz: number) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => 0.2 * Math.sin((2 * Math.PI * hz * i) / RATE));
const lines = (seconds: number[]) => seconds.map((s, i) => [{ text: `line ${i + 1}`, samples: tone(s, 200 + i * 50) }]);
const options = { sampleRate: RATE, segmentGapMs: 170, chapterGapMs: 750, chunkGapMs: 90, fadeMs: 0, silenceThreshold: 0.001 } as Parameters<typeof assembleSegments>[1];

test("audio with no short scene is returned as it is: the same samples, the same placements", () => {
  const audio = assembleSegments(lines([1.2, 0.9, 1.5]), options);
  assert.equal(padShortScenes(audio, MIN), audio);
});

test("a short line in the middle gets just enough silence after it, and every line after it starts where its scene starts", () => {
  const audio = assembleSegments(lines([1.2, 0.2, 1.5, 0.9]), options);
  const before = deriveShotDurations(audio.segments, audio.totalSec);
  assert.ok(before[1] < MIN, `the second scene is ${before[1]} s before`);
  const padded = padShortScenes(audio, MIN);
  const durations = deriveShotDurations(padded.segments, padded.totalSec);
  assert.ok(durations[1] >= MIN && durations[1] < MIN + 0.002, `the second scene is ${durations[1]} s after: just long enough`);
  assert.deepEqual(durations.filter((_, i) => i !== 1).map((d) => Number(d.toFixed(6))), before.filter((_, i) => i !== 1).map((d) => Number(d.toFixed(6))), "no other scene changed its length");
  // Every line starts where its scene starts, on the millisecond grid the film uses.
  const grid = shotDurationsOnMillisecondGrid(padded.segments.map((s) => s.startSec), durations);
  let clock = 0;
  padded.segments.forEach((segment, i) => {
    assert.ok(Math.abs(clock - segment.startSec) < 0.0006, `scene ${i + 1} starts at ${clock} s, its line at ${segment.startSec} s`);
    clock += grid[i];
  });
  assert.ok(grid.every((d) => d >= MIN), "every scene on the millisecond grid is at least the minimum");
  // Each line's own samples moved whole: the speech at its new place is the speech it was.
  audio.segments.forEach((segment, i) => {
    const moved = padded.segments[i];
    assert.deepEqual(padded.samples.subarray(moved.startSample, moved.startSample + segment.lengthSamples), audio.samples.subarray(segment.startSample, segment.startSample + segment.lengthSamples));
    moved.chunks?.forEach((chunk, c) => assert.equal(chunk.startSample - moved.startSample, segment.chunks![c].startSample - segment.startSample, "chunks keep their place inside the line"));
  });
});

test("a short last line gets its silence at the end of the audio", () => {
  const audio = assembleSegments(lines([1.2, 1.5, 0.2]), options);
  const padded = padShortScenes(audio, MIN);
  const durations = deriveShotDurations(padded.segments, padded.totalSec);
  assert.ok(durations[2] >= MIN && durations[2] < MIN + 0.002);
  assert.equal(padded.samples.length, Math.round(padded.totalSec * RATE));
  assert.deepEqual(padded.samples.subarray(0, audio.samples.length), audio.samples, "everything before the added silence is untouched");
  assert.ok(padded.samples.subarray(audio.samples.length).every((v) => v === 0), "what was added is silence");
});
