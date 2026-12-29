/**
 * File Description: Makes sure backend/testSupport/fixtures/test_audio.wav exists (2 s of a 440 Hz tone at 48 kHz), since *.wav files are not committed.
 * Inputs and outputs: nothing -> the path of the file, written when it is missing.
 * Used by: backend/audio.test.ts, backend/studioSaveAssets.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { encodeWav } from "../pcm";

const FIXTURE_AUDIO = path.resolve(process.cwd(), "backend/testSupport/fixtures", "test_audio.wav");

/** Writes the fixture tone when the file is missing and returns its path. */
export function ensureFixtureAudio(): string {
  if (fs.existsSync(FIXTURE_AUDIO)) return FIXTURE_AUDIO;
  fs.mkdirSync(path.dirname(FIXTURE_AUDIO), { recursive: true });
  const sampleRate = 48000;
  const samples = new Float32Array(sampleRate * 2);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5;
  fs.writeFileSync(FIXTURE_AUDIO, encodeWav(samples, sampleRate));
  return FIXTURE_AUDIO;
}
