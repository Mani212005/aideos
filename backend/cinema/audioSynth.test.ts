/**
 * File Description: Unit tests for pure TypeScript Cinema procedural soundtrack synthesis, LUFS normalization, stem separation, and cue-bound SFX shifting.
 * Inputs and outputs: Cartridge Swap timeline and shifted word timings -> assertions on LUFS/dBTP loudness targets and +0.50 s SFX peak tracking.
 * Used by: bun run test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../paths";
import type { TimedWord } from "../pcm";
import { resolveCinemaTimeline, shiftWordTimings } from "./cues";
import {
  findWavPeakTimeInWindow,
  renderCinemaSoundtrack,
  synthesizeCadenceNarration,
} from "./craft/audioSynth";
import { parseCinemaManifest } from "./schema";

const FIXTURE_DIR = path.join(REPO_ROOT, "test_fixtures/cinema/cartridge-swap");

test("pure TS synth renders 4 stems within -18..-14 LUFS and <= -1.0 dBTP, and shifts latch peak by +0.50 s", () => {
  const manifest = parseCinemaManifest(
    JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "manifest.json"), "utf8")),
  );
  const words = (JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "words.json"), "utf8")) as { words: TimedWord[] }).words;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-audio-"));
  try {
    const baseTimeline = resolveCinemaTimeline(manifest, words);
    const baseNarration = synthesizeCadenceNarration(words, baseTimeline.durationSec, baseTimeline.sampleRate);
    const baseMetrics = renderCinemaSoundtrack(baseTimeline, baseNarration, baseTimeline.sampleRate, path.join(tmp, "base"));

    for (const stemPath of Object.values(baseMetrics.stems)) {
      assert.ok(fs.existsSync(stemPath), `expected stem WAV at ${stemPath}`);
      assert.ok(fs.statSync(stemPath).size > 44, `expected non-empty WAV at ${stemPath}`);
    }

    assert.ok(
      baseMetrics.integratedLufs >= -18 && baseMetrics.integratedLufs <= -14,
      `expected integrated LUFS in [-18, -14], got ${baseMetrics.integratedLufs}`,
    );
    assert.ok(
      baseMetrics.truePeakDbtp <= -1.0,
      `expected true peak <= -1.0 dBTP, got ${baseMetrics.truePeakDbtp}`,
    );

    const baseLatchCue = baseTimeline.audioCues.find((c) => c.id === "sfx-swap-latch")!;
    const basePeak = findWavPeakTimeInWindow(baseMetrics.stems.fxPath, baseLatchCue.timeSec - 0.1, baseLatchCue.timeSec + 0.2);

    const shiftedWords = shiftWordTimings(words, "swap", 0.5);
    const shiftedTimeline = resolveCinemaTimeline(manifest, shiftedWords);
    const shiftedNarration = synthesizeCadenceNarration(shiftedWords, shiftedTimeline.durationSec, shiftedTimeline.sampleRate);
    const shiftedMetrics = renderCinemaSoundtrack(shiftedTimeline, shiftedNarration, shiftedTimeline.sampleRate, path.join(tmp, "shifted"));

    const shiftedLatchCue = shiftedTimeline.audioCues.find((c) => c.id === "sfx-swap-latch")!;
    const shiftedPeak = findWavPeakTimeInWindow(shiftedMetrics.stems.fxPath, shiftedLatchCue.timeSec - 0.1, shiftedLatchCue.timeSec + 0.2);

    const deltaSec = shiftedPeak.peakTimeSec - basePeak.peakTimeSec;
    assert.ok(
      Math.abs(deltaSec - 0.5) <= 1 / 30,
      `expected FX latch peak shift of +0.50 s (+/- 33 ms), got ${deltaSec.toFixed(4)} s (base=${basePeak.peakTimeSec}, shifted=${shiftedPeak.peakTimeSec})`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
