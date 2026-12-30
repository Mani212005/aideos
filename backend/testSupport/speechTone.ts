/**
 * File Description: A steady sine buffer at the narration sample rate that passes the audio pipeline's flow check as speech.
 * Inputs and outputs: length in seconds, amplitude and pitch -> Float32Array of samples.
 * Used by: backend/narrationCleanup.test.ts, backend/narrationPronunciation.test.ts.
 */

import { PCM_SAMPLE_RATE } from "../tts";

/** A steady non-silent tone of `seconds` at PCM_SAMPLE_RATE. */
export function steadyTone(seconds: number, amplitude = 0.25, frequency = 220): Float32Array {
  const out = new Float32Array(Math.round(seconds * PCM_SAMPLE_RATE));
  for (let i = 0; i < out.length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / PCM_SAMPLE_RATE);
  }
  return out;
}
