/**
 * File Description: Test-only speech-cadence signal generator locked to word timings so offline tests can exercise ducking, loudness metering, and beat-aligned cuts without real voice audio.
 * Inputs and outputs: TimedWord[], durationSec, sampleRate -> mono Float32Array PCM buffer (imported by tests alone, never by product code).
 * Used by: backend/cinema/audioSynth.test.ts, backend/cinema/cameraSound.test.ts, backend/cinema/production.test.ts, backend/cinema/lenses/lenses.test.ts, backend/preview/cinemaPreview.test.ts.
 */

import type { TimedWord } from "../pcm";

// Deterministically generates a speech-cadence test signal locked to word timings for offline tests and fixtures only.
export function synthesizeCadenceNarration(
  words: readonly TimedWord[],
  durationSec: number,
  sampleRate = 48000,
): Float32Array {
  const totalSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const out = new Float32Array(totalSamples);

  for (let idx = 0; idx < words.length; idx++) {
    const w = words[idx];
    const s0 = Math.max(0, Math.round(w.start * sampleRate));
    const s1 = Math.min(totalSamples, Math.round(w.end * sampleRate));
    const len = s1 - s0;
    if (len < 16) continue;

    // Pick a natural speaking pitch contour (135-163 Hz) varying smoothly per word.
    const f0 = 135 + ((idx * 17) % 28);
    const f1 = 480 + ((idx * 97) % 260);
    const f2 = 1350 + ((idx * 181) % 620);

    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const u = i / len;
      const pitch = f0 * (1 + 0.04 * Math.sin(u * Math.PI));
      const env = Math.sin(u * Math.PI) * (0.72 + 0.28 * Math.sin(u * Math.PI * 3));
      const glottal =
        0.55 * Math.sin(2 * Math.PI * pitch * t) +
        0.3 * Math.sin(2 * Math.PI * f1 * t) * Math.sin(2 * Math.PI * pitch * t) +
        0.15 * Math.sin(2 * Math.PI * f2 * t) * Math.sin(2 * Math.PI * pitch * t);
      out[s0 + i] += glottal * env * 0.28;
    }
  }
  return out;
}
