/**
 * File Description: Tests of what the Studio and the production pipeline share when they publish a narration: the pipeline gives the standing checks the language the voice really spoke, and a Studio voiceover is brought to the review loudness even when the voice clean-up is switched off.
 * Inputs and outputs: a stub voice with a language, and the Studio's voiceover route on the deterministic fake voice service -> the notes of the pronunciation check and the measured loudness of the published voiceover.wav.
 * Used by: npm test (found by glob).
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NARRATION_LOUDNESS_TARGET, produceAudioPipeline } from "./audio";
import { narrationLineNotes } from "./narrationPronunciation";
import { measureLoudness } from "./review/media";
import { voiceOfChoiceChildEnv } from "./testSupport/fakeVcd";
import { startEditor } from "./testSupport/studioDriver";
import { PCM_SAMPLE_RATE, type TtsBackend } from "./tts";

test("the pipeline gives the checks the language the voice really spoke, not only the one that was asked for", async () => {
  const pkg = fs.mkdtempSync(path.join(os.tmpdir(), "narration-language-"));
  const hindiVoice: TtsBackend = {
    name: "hindi-test-voice",
    language: "hi",
    maxChars: 800,
    async synthesize() {
      return new Float32Array(PCM_SAMPLE_RATE * 4).fill(0.05);
    },
  };
  try {
    // The request names no language: the voice's own says it speaks Hindi, so a line written in Latin letters cannot be judged as English.
    const result = await produceAudioPipeline("The first line of the story.", pkg, {
      ttsBackendInstance: hindiVoice,
      pronunciationTranscriber: async () => ({ engine: "test-whisper", model: "small.en", transcript: "The first line of the story." }),
    });
    const notes = narrationLineNotes(result.pronunciationCheck!);
    assert.ok(notes.some((note) => /NOT CHECKED.*narrated in "hi"/.test(note)), `the check was told the narration is Hindi: ${notes.join(" | ")}`);
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});

test("a Studio voiceover is brought to the review loudness even when the voice clean-up is switched off", async () => {
  const videosDir = path.resolve(".tmp", `narration-loudness-${process.pid}`);
  fs.mkdirSync(videosDir, { recursive: true });
  const previousOptions = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = voiceOfChoiceChildEnv().NODE_OPTIONS;
  let server: Awaited<ReturnType<typeof startEditor>> | undefined;
  try {
    server = await startEditor(videosDir);
    const line = "The first line of the story goes on for a good while so that the narration is long enough to measure.";
    const response = await fetch(new URL("/api/generate-voiceover", server.url), {
      method: "POST",
      headers: { "content-type": "application/json", origin: new URL(server.url).origin },
      body: JSON.stringify({ projectId: "loud-studio", voice: "vcd-my-voice", spokenTextOverride: [line, line, line].join("\n\n") }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { cleanup?: { status: string } };
    assert.equal(body.cleanup?.status, "disabled", "the test host switches the voice clean-up off");
    const loudness = measureLoudness(path.join(videosDir, "loud-studio", "voiceover.wav"));
    assert.ok(loudness, "the voiceover has audio");
    assert.ok(Math.abs(loudness.integratedLufs - NARRATION_LOUDNESS_TARGET.integratedLufs) <= 1, `integrated loudness ${loudness.integratedLufs} LUFS is at the review target ${NARRATION_LOUDNESS_TARGET.integratedLufs}`);
  } finally {
    if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousOptions;
    server?.stop();
    fs.rmSync(videosDir, { recursive: true, force: true });
  }
});
