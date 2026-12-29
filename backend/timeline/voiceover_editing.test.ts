/**
 * File Description: Comprehensive Test Suite for Phase L-4 Voiceover Editing & Close-Gap Shifts.
 * Asserts L4-3, L4-4, L4-6 and L4-7:
 * - Close-gap with multi-track dependency shifting (U-9).
 * - Real PCM waveform peak extraction.
 * Inputs and outputs: voiceover gap scenarios -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { closeAudioGapWithDependencies } from "./voiceover_engine";
import { extractAudioPeaksAsync } from "./waveform";
import { validateLayeredFilm } from "../../src/dl/validateLayeredFilm";
import type { LayeredFilm } from "../../src/dl/layeredSchema";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeWav } from "../pcm";

function createMockAudioFilm(): LayeredFilm {
  return {
    id: "test-audio-film",
    title: "Test Audio Film",
    fps: 30,
    accent: "#FF6B00",
    canvas: {
      nodes: [
        { id: "n1", label: "Node 1", x: 0, y: 0, w: 190, h: 62 },
        { id: "n2", label: "Node 2", x: 200, y: 0, w: 190, h: 62 },
      ],
      edges: [{ from: "n1", to: "n2" }],
    },
    chapters: ["Ch 1"],
    layers: [
      { id: "layer-audio", number: 0, label: "Audio", locked: false, hidden: false, muted: false, height: 48 },
      { id: "layer-anim", number: 10, label: "Animation", locked: false, hidden: false, muted: false, height: 72 },
      { id: "layer-subs", number: 20, label: "Subtitles", locked: false, hidden: false, muted: false, height: 40 },
    ],
    clips: [
      {
        id: "clip-vo-main",
        layerId: "layer-audio",
        position: 0,
        start: 0,
        end: 15.0,
        kind: "audio",
        payload: { src: "voiceover.wav", channel: "voiceover" },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-anim-1",
        layerId: "layer-anim",
        position: 0,
        start: 0,
        end: 6.0,
        kind: "animation",
        payload: {
          shotId: "shot-1",
          stage: "frame",
          look: "n1",
          move: "cut",
          drift: false,
          zoom: 1,
          blocks: [{ c: "StatCounter", to: 90, label: "Speed", format: "plain" }],
        },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-anim-2",
        layerId: "layer-anim",
        position: 6.0,
        start: 0,
        end: 9.0,
        kind: "animation",
        payload: {
          shotId: "shot-2",
          stage: "frame",
          look: "n2",
          move: "pan",
          drift: false,
          zoom: 1,
          blocks: [{ c: "StatCounter", to: 99, label: "Efficiency", format: "plain" }],
        },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-sub-1",
        layerId: "layer-subs",
        position: 1.0,
        start: 0,
        end: 2.0,
        kind: "subtitle",
        payload: { text: "Welcome to Aideos", startFrame: 30, endFrame: 90 },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-sub-2",
        layerId: "layer-subs",
        position: 7.0,
        start: 0,
        end: 3.0,
        kind: "subtitle",
        payload: { text: "Autonomous video director", startFrame: 210, endFrame: 300 },
        volume: 1,
        opacity: 1,
      },
    ],
  };
}

/** The voiceover cut into 0..4s and 7..15s: the 4s..7s section is gone and leaves a 3s silent gap. */
function withVoiceoverGap(film: LayeredFilm): LayeredFilm {
  const vo = film.clips.find((c) => c.id === "clip-vo-main")!;
  const before = { ...vo, id: "clip-vo-main-part1", end: 4.0 };
  const after = { ...vo, id: "clip-vo-main-part2-part2", position: 7.0, start: 7.0 };
  return { ...film, clips: film.clips.flatMap((c) => (c === vo ? [before, after] : [c])) };
}

test("L4-3 & L4-4: Close-gap shifts following audio AND dependent animation/subtitles left by exact gap", () => {
  const film = createMockAudioFilm();
  // Split and delete 4s..7s section (3.0s gap)
  const withGap = withVoiceoverGap(film);
  const { film: closedFilm } = closeAudioGapWithDependencies(withGap, 4.0, 3.0);

  // 1. Audio part 2 shifted from 7.0s to 4.0s (-3.0s)
  const audioPart2 = closedFilm.clips.find((c) => c.id === "clip-vo-main-part2-part2")!;
  assert.equal(audioPart2.position, 4.0);

  // 2. Dependent animation clip 2 shifted from 6.0s (inside gap) to 4.0s (following anim1 which was trimmed to 0..4.0s)
  const anim2 = closedFilm.clips.find((c) => c.id === "clip-anim-2")!;
  assert.equal(anim2.position, 4.0);

  // 3. Dependent subtitle clip 2 shifted from 7.0s to 4.0s (-3.0s)
  const sub2 = closedFilm.clips.find((c) => c.id === "clip-sub-2")!;
  assert.equal(sub2.position, 4.0);

  // 4. Earlier clip 1s before gap remain untouched
  const anim1 = closedFilm.clips.find((c) => c.id === "clip-anim-1")!;
  const sub1 = closedFilm.clips.find((c) => c.id === "clip-sub-1")!;
  assert.equal(anim1.position, 0);
  assert.equal(sub1.position, 1.0);

  assert.doesNotThrow(() => validateLayeredFilm(closedFilm));
});

test("L4-6: Waveform extraction reads the real amplitude of a known tone", async () => {
  // One second of a 440 Hz tone at half scale: every peak bucket spans several cycles, so each one reads 0.5.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-peaks-tone-"));
  try {
    const sampleRate = 48000;
    const tone = Float32Array.from({ length: sampleRate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
    const file = path.join(dir, "tone.wav");
    fs.writeFileSync(file, encodeWav(tone, sampleRate));
    const waveData = await extractAudioPeaksAsync(file, 50);
    assert.equal(waveData.peaks.length, 50);
    assert.ok(Math.abs(waveData.durationSec - 1) < 0.01, `duration ${waveData.durationSec}`);
    for (const p of waveData.peaks) {
      assert.ok(Math.abs(p - 0.5) <= 0.02, `Peak ${p} must read the tone's 0.5 amplitude`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("L4-7: Closing a gap leaves the film it was given unchanged, dependent tracks included", () => {
  const film = createMockAudioFilm();

  const withGap = withVoiceoverGap(film);
  const before = structuredClone(withGap);

  closeAudioGapWithDependencies(withGap, 4.0, 3.0);
  assert.deepEqual(withGap, before);

  // Dependent animation 2 stays at 6.0s and subtitle 2 at 7.0s in the film that was passed in.
  assert.equal(withGap.clips.find((c) => c.id === "clip-anim-2")!.position, 6.0);
  assert.equal(withGap.clips.find((c) => c.id === "clip-sub-2")!.position, 7.0);
});
