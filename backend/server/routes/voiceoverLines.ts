/**
 * File Description: Records the lines of a Studio voiceover: the voice chain of the Studio (the cloned voice, Kokoro through the worker every request shares, Deepgram, macOS say), one recording per line kept under voiceover_lines/ by content fingerprint, and the count of lines another voice spoke because the requested one failed.
 * Inputs and outputs: a package folder, the lines to speak, the voice and the facts of the resolved cloned voice -> the recorded lines, how many were recorded and reused, and the other voices that spoke.
 * Used by: backend/server/routes/voiceover.ts.
 */

import { splitSentencesForTTS } from "../../narrationFlow";
import { DEFAULT_PRONUNCIATION_LEXICON, toSpokenForm } from "../../narrationPronunciation";
import { decodeWav, timeStretch, trimSilence } from "../../pcm";
import { stripSpokenMarkup } from "../../../src/dl/spokenMarkup";
import { kokoroWorkerSynthesizer, readContainerMemoryLimit, sayToWav, STUDIO_KOKORO_SPEED, synthesizeVoiceover } from "../../voiceSynthesis";
import type { VcdLanguagePreference } from "../../vcdClient";
import { lineSpeakerKeys, type SpokenLine, synthesizeLines } from "../../voiceLines";
import { studioLineCacheKey } from "../studioVoice";

// Studio Kokoro runs in its own worker process (backend/kokoroWorker.mjs), shared by every voiceover request.
const studioKokoro = kokoroWorkerSynthesizer();

/** What the recording of the lines needs to know of the request and of the voice that was resolved for it. */
export interface RecordStudioLinesInput {
  pkgDir: string;
  /** The narration lines to record, one recording per line. */
  texts: string[];
  voice: string;
  /** The key of the requested voice in the line cache. */
  cacheVoiceKey: string;
  isClonedVoice: boolean;
  /** The film's narration rate: every sentence is re-paced to it. */
  narrationRate: number;
  deepgramKey: string;
  resolvedVcdUrl?: string;
  resolvedVcdVoiceId?: string;
  resolvedVcdLanguage?: VcdLanguagePreference;
}

/** Records (or reuses) every line in the voice the Studio chose, falling through its chain of voices when one fails. */
export async function recordStudioLines(input: RecordStudioLinesInput) {
  const { pkgDir, texts: narrationLinesToSpeak, voice, cacheVoiceKey, isClonedVoice, narrationRate, deepgramKey, resolvedVcdUrl, resolvedVcdVoiceId, resolvedVcdLanguage } = input;
  const otherVoices: { voice: string; lines: number }[] = [];
    const synthDeps = {
      fetch,
      kokoro: studioKokoro,
      say: sayToWav,
      memoryLimitBytes: readContainerMemoryLimit,
      platform: process.platform,
    };
    // One recording per line, kept under videos/<id>/voiceover_lines/ by content fingerprint: a line whose
    // words and voice are unchanged is reused as is, so only edited or new lines are recorded again.
    // A line is stored under the voice that actually spoke it, so a fallback voice is never reused as the requested one.
    const recordLine = async (text: string): Promise<SpokenLine> => {
      const sentences = splitSentencesForTTS(text, 1800);
      const chunks: Array<{ text: string; samples: Float32Array }> = [];
      let sampleRate = 24000;
      const speakers: string[] = [];
      for (const sentence of sentences) {
        const spoken = await synthesizeVoiceover(
          {
            text: toSpokenForm(sentence, DEFAULT_PRONUNCIATION_LEXICON),
            voice,
            kokoroSpeed: STUDIO_KOKORO_SPEED,
            ...(resolvedVcdUrl ? { vcdUrl: resolvedVcdUrl } : {}),
            ...(resolvedVcdVoiceId ? { vcdVoiceId: resolvedVcdVoiceId } : {}),
            ...(resolvedVcdLanguage ? { language: resolvedVcdLanguage } : {}),
            deepgramKey,
            chunk: splitSentencesForTTS,
            trimSilence,
          },
          synthDeps,
        );
        const wav = decodeWav(spoken.wav);
        sampleRate = wav.sampleRate;
        speakers.push(spoken.provider === 'vcd' ? cacheVoiceKey : spoken.voiceKey);
        // Studio voices have no speaking-rate setting here, so every sentence is re-paced to the film's rate.
        chunks.push({
          text: stripSpokenMarkup(sentence),
          samples: timeStretch(wav.samples, narrationRate, wav.sampleRate),
        });
      }
      return {
        audio: { sampleRate, chunks },
        voiceKey: studioLineCacheKey(speakers, isClonedVoice, narrationRate),
      };
    };
    const requestedLineKey = studioLineCacheKey([cacheVoiceKey], isClonedVoice, narrationRate);
    const lineResult = await synthesizeLines({ pkgDir, texts: narrationLinesToSpeak, voiceKey: requestedLineKey, synthesize: recordLine });
    const lineSummary = { total: lineResult.lines.length, recorded: lineResult.recorded, reused: lineResult.reused };
    // Lines another voice spoke because the requested one failed, so the studio can say so.
    for (const line of lineResult.lines) {
      for (const voiceName of lineSpeakerKeys(line.voiceKey)) {
        if (voiceName === cacheVoiceKey) continue;
        const entry = otherVoices.find((v) => v.voice === voiceName);
        if (entry) entry.lines += 1;
        else otherVoices.push({ voice: voiceName, lines: 1 });
      }
    }

  return { lineResult, lineSummary, otherVoices };
}
