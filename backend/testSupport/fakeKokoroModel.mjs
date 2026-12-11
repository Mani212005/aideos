/**
 * File Description: A deterministic stand-in for the kokoro-js model, plus the module resolve hook that hands it to any process importing "kokoro-js". The real Kokoro worker (backend/kokoroWorker.mjs) loads it unchanged, so a test exercises the worker protocol and the Studio Kokoro path without downloading or running the real model.
 * Inputs and outputs: text and a voice name -> a quiet 24 kHz tone sized from the word count (never speech); "kokoro-js" specifiers -> this file's URL.
 * Used by: backend/testSupport/fakeKokoroPreload.mjs (registers the hook) and backend/voiceOfChoice.test.ts (through the Studio dev server).
 */

const SAMPLE_RATE = 24000;
const WORDS_PER_MINUTE = 150;
const MIN_SECONDS = 0.4;

/** The voice the fake model has, so a request for any other voice is refused like the real model refuses it. */
export const FAKE_KOKORO_VOICE = "af_heart";

// Redirects the kokoro-js package to this fake; every other specifier resolves normally.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "kokoro-js") return { url: import.meta.url, shortCircuit: true };
  return nextResolve(specifier, context);
}

// Renders a quiet, slowly modulated tone sized from the words of a line.
function toneFor(text) {
  const words = String(text).split(/\s+/).filter(Boolean).length || 1;
  const seconds = Math.max(MIN_SECONDS, (words / WORDS_PER_MINUTE) * 60);
  const samples = new Float32Array(Math.round(seconds * SAMPLE_RATE));
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    samples[i] = 0.05 * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 1.7 * t));
  }
  return samples;
}

/** The fake model, with the from_pretrained, voices and generate surface the worker uses. */
export class KokoroTTS {
  voices = { [FAKE_KOKORO_VOICE]: {} };

  // Returns a loaded fake model for any model id.
  static async from_pretrained() {
    return new KokoroTTS();
  }

  // Speaks a line as a tone in the one voice the fake has.
  async generate(text, options = {}) {
    const voice = options.voice ?? FAKE_KOKORO_VOICE;
    if (!(voice in this.voices)) throw new Error(`fake Kokoro has no voice "${voice}"`);
    return { audio: toneFor(text), sampling_rate: SAMPLE_RATE };
  }
}
