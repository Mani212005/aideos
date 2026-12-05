/**
 * File Description: Reproduces quiet end-card speech when a short narration line has an isolated peak.
 * Inputs and outputs: synthetic narration samples -> published CTA WAV loudness, peak and duration assertions.
 * Used by: npm run test:journeys.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey } from "./harness";
import { NARRATION_LOUDNESS_TARGET, produceAudioPipeline } from "../audio";
import { END_CARD_DIR, synthesizeEndCardLine } from "../endCard/voice";
import { decodeWav } from "../pcm";
import { measureLoudness } from "../review/media";
import { PCM_SAMPLE_RATE } from "../tts";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";

// A modulated, speech-band signal with one brief plosive peak, independent of any TTS provider.
function shortLineSamples(): Float32Array {
  return Float32Array.from({ length: 2 * PCM_SAMPLE_RATE }, (_, index) => {
    const time = index / PCM_SAMPLE_RATE;
    const phase = 2 * Math.PI * time;
    const envelope = 0.6 + 0.4 * Math.sin(3 * phase);
    const voice = 0.08 * envelope * (0.6 * Math.sin(190 * phase) + 0.3 * Math.sin(570 * phase) + 0.1 * Math.sin(1520 * phase));
    const plosive = time >= 0.72 && time < 0.721 ? 0.85 * Math.sin(1400 * phase) : 0;
    return voice + plosive;
  });
}

journey("end card: short spoken CTA with a plosive reaches narration loudness without clipping or retiming", async (ctx) => {
  const line = DELIVERY_CONFIG.endCard.spokenLine;
  const record = await synthesizeEndCardLine(ctx.workDir, line, { backend: "vcd", voice: null, speed: null },
    (text, outDir, options) => produceAudioPipeline(text, outDir, {
      ...options,
      cleanup: { enabled: false },
      narrationRate: 1,
      pronunciationTranscriber: () => ({ engine: "fixture", model: "fixture", transcript: line }),
      ttsBackendInstance: {
        name: "vcd:fixture",
        maxChars: 200,
        synthesize: async () => shortLineSamples(),
      },
    }),
  );

  const wavPath = path.join(ctx.workDir, END_CARD_DIR, "voiceover.wav");
  const wav = decodeWav(fs.readFileSync(wavPath));
  assert.equal(wav.samples.length / wav.sampleRate, record.durationSec);
  assert.ok(record.durationSec > 1 && record.durationSec < 3);
  assert.equal(record.words[record.words.length - 1]?.word, "subscribe.");
  const loudness = measureLoudness(wavPath);
  assert.ok(loudness, "the CTA WAV must have measurable audio");
  assert.ok(Math.abs(loudness.integratedLufs - NARRATION_LOUDNESS_TARGET.integratedLufs) <= 2, `CTA at ${loudness.integratedLufs} LUFS`);
  assert.ok(loudness.truePeakDb <= NARRATION_LOUDNESS_TARGET.truePeakDb, `CTA true peak at ${loudness.truePeakDb} dBFS`);
});
