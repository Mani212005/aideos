/**
 * File Description: The Studio's voiceover route, /api/generate-voiceover, as it was in editor/vite.config.ts, with the Kokoro worker that every voiceover request shares.
 * Inputs and outputs: Incoming HTTP requests -> synthesized narration written to the package and the film retimed to it, as a JSON reply, or false when the request is not this route.
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { environment } from "../../env";
import { voiceErrorInWords } from "../../narrationCleanup";
import fs from "node:fs";
import path from "node:path";
import { readStoredFilm } from "../../pipeline/filmStore";
import { isNarrationDeliveryError, type ProduceAudioResult, verifyAndPublishNarration, writeNarrationTimings } from "../../audio";
import { DEFAULT_PRONUNCIATION_LEXICON, narrationLineNotes } from "../../narrationPronunciation";
import { keepOwnRecording } from "../../audio/voiceBooth/attachTake";
import { assertFilmTakes, giveVoice, VoiceNotUsedError } from "../../filmRetime";
import { holdVoice } from "../../voiceVersions";
import { ownVoiceState } from "../../ownVoice";
import { teamRunner } from "../../team/studioTeam";
import { requestedVoiceKey, VoiceSynthesisError } from "../../voiceSynthesis";
import { AideosConfigError, resolveVoiceCloneSettings } from "../../aideosConfig";
import { isVcdStudioVoice, resolveVcdVoiceId, type VcdLanguagePreference, vcdStudioVoiceLanguage, VcdUnavailableError, vcdVoiceCacheKey } from "../../vcdClient";
import { extractSpokenBlocks as extractSpokenVoiceoverBlocks, plainTextToTaggedScript } from "../../scriptIntake";
import { checkVoiceoverIntake } from "../../voiceoverIntake";
import { probeDuration } from "../../media/probe";
import { writeScriptWithLog } from "../../narrationLog";
import { narratingVoiceKey, resampleLinear } from "../../voiceLines";
import { narrationGapsAt } from "../../../src/dl/pacingProfile";
import { assembleSegments, DEFAULT_ASSEMBLE_OPTIONS, deriveShotDurations, encodeWav, narrationWordTimings, normalizePeak } from "../../pcm";
import { traceBus } from "../../agentBridge/index";
import type { Film } from "../../../src/dl/schema";
import { getVideosDir } from "../../videoPackageLoader";
import { SAFE_ID as FILM_ID } from "../../studioRequest";
import { readBody, sendJson } from "../http";
import { DEFAULT_VOICE_KEY, filmNarrationRate } from "../studioVoice";
import { recordStudioLines } from "./voiceoverLines";

/** The film as it is after it was timed to the new voice, or the answer to give when it could not be: then the old voice is put back. */
function timeFilmToVoice(input: {
  projectId: string;
  narrated: Pick<ProduceAudioResult, 'segments' | 'shotDurations'>;
  measuredDuration: number;
  outFilename: string;
  voice: string;
  resolvedVcdLanguage: VcdLanguagePreference | undefined;
  putVoiceBack: () => void;
}): { film?: Film; shots?: Film['shots']; rev?: string } | { failure: { code: string; error: string } } {
  const { projectId, narrated, measuredDuration, outFilename, voice, resolvedVcdLanguage, putVoiceBack } = input;
  let updatedFilm: Film | undefined = undefined;
  let updatedRev: string | undefined = undefined;
  let updatedShots: Film['shots'] | undefined = undefined;
  try {
    // The studio adopts exactly the film written here at its revision, instead of saving it again on a stale one.
    const written = giveVoice(
      projectId,
      { lines: narrated.segments.map((segment) => segment.text), startOffsets: narrated.segments.map((segment) => segment.startOffset), shotDurations: narrated.shotDurations, totalSec: measuredDuration },
      { src: `videos/${projectId}/${outFilename}`, volume: 1, speed: 1, voice, ...(resolvedVcdLanguage ? { language: resolvedVcdLanguage } : {}) },
    );
    if (written) {
      updatedFilm = written.film;
      updatedShots = written.film.shots;
      updatedRev = written.rev;
    }
  } catch (syncErr) {
    // A film must never play to a voice it is not timed to.
    putVoiceBack();
    console.warn('[TTS] The film was not timed to the new voice:', syncErr);
    return {
      failure: {
        code: 'voice_not_used',
        error: `The film could not be timed to the new voice: ${syncErr instanceof Error ? syncErr.message : String(syncErr)} The film and its voice are as they were. Make the voice again; the lines spoken now are kept.`,
      },
    };
  }
  return { film: updatedFilm, shots: updatedShots, rev: updatedRev };
}

/** The body of POST /api/generate-voiceover as the studio sends it; the checks in the route are its only validation. */
interface GenerateVoiceoverBody {
  script?: string;
  voice?: string;
  projectId?: string;
  spokenTextOverride?: string;
  language?: string;
  replaceOwnRecording?: unknown;
}

/** Answers /api/generate-voiceover and returns true, or returns false when the request is for another handler. */
export function handleVoiceoverRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // The folder is read on each request, after the Studio has loaded .env.
  const videosDir = getVideosDir();

  // Handle /api/generate-voiceover (AI Voice Synthesis with My voice [vcd] / Kokoro / Deepgram / macOS TTS)
  if (url === '/api/generate-voiceover' && req.method === 'POST') {
    void readBody(req).then(async (body) => {
      const { script, voice = DEFAULT_VOICE_KEY, projectId, spokenTextOverride, language: requestedLanguage } = (body as GenerateVoiceoverBody | null) || {};
      if (!projectId || !FILM_ID.test(projectId)) {
        sendJson(res, 400, { error: `Invalid project ID: "${projectId}"` });
        return;
      }
      if ((!script || !script.trim()) && (!spokenTextOverride || !spokenTextOverride.trim())) {
        sendJson(res, 400, { error: 'Script text or spoken words are required to generate voiceover.' });
        return;
      }

      const intake = checkVoiceoverIntake(script || '');
      const { intakeNotices } = intake;
      if (!intake.ok) {
        sendJson(res, intake.status, { error: intake.error, intakeNotices });
        return;
      }

      // The narration lines to record: only the spoken lines of a tagged script, the paragraphs of a plain
      // story, or the spoken text override, one recording per line.
      const narrationLinesToSpeak: string[] = spokenTextOverride && typeof spokenTextOverride === 'string' && spokenTextOverride.trim()
        ? spokenTextOverride.split(/\n\s*\n+/).map((t: string) => t.trim()).filter(Boolean)
        : extractSpokenVoiceoverBlocks(script || '');
      const cleanText = narrationLinesToSpeak.join('\n\n');

      if (!cleanText || !cleanText.trim()) {
        sendJson(res, 400, { error: 'No narration found in the script. Write your story as paragraphs, or ask your agent to write it.' });
        return;
      }

      const pkgDir = path.join(videosDir, projectId);
      if (!fs.existsSync(pkgDir)) fs.mkdirSync(pkgDir, { recursive: true });

      // Another voice replaces the owner's own recording only on their clear word.
      const replacesOwnRecording = ownVoiceState(pkgDir) !== null;
      if (replacesOwnRecording && (body as GenerateVoiceoverBody).replaceOwnRecording !== true) {
        sendJson(res, 409, {
          code: 'own_recording',
          error: 'This film is spoken by your own recording. To keep it, record only the changed lines in the Voice Booth.',
        });
        return;
      }

      const outFilename = 'voiceover.wav';
      const publicPath = path.join(pkgDir, outFilename);

      let generated = false;
      let synthesisError: VoiceSynthesisError | undefined;
      let vcdError: Error | undefined;
      let narrationError: Error | undefined;
      let putVoiceBack = () => {};

      const deepgramKey = environment.DEEPGRAM_API_KEY || '';

      let lineSummary = { total: narrationLinesToSpeak.length, recorded: 0, reused: 0 };
      const otherVoices: { voice: string; lines: number }[] = [];
      let resolvedVcdVoiceId: string | undefined;
      let resolvedVcdUrl: string | undefined;
      let resolvedVcdLanguage: VcdLanguagePreference | undefined;
      let cacheVoiceKey = requestedVoiceKey(voice);
      let narrated: Pick<ProduceAudioResult, 'segments' | 'shotDurations'> | undefined;
      let narrationChecks: Awaited<ReturnType<typeof verifyAndPublishNarration>> | undefined;
      const isClonedVoice = isVcdStudioVoice(voice);
      const narrationRate = filmNarrationRate(projectId);

      try {
        if (isClonedVoice) {
          const settings = resolveVoiceCloneSettings();
          const resolved = await resolveVcdVoiceId({ url: settings.url, voiceId: settings.voiceId });
          resolvedVcdUrl = resolved.url;
          resolvedVcdVoiceId = resolved.voiceId;
          const resolvedLang: VcdLanguagePreference =
            requestedLanguage === 'en' || requestedLanguage === 'hi' || requestedLanguage === 'auto'
              ? requestedLanguage
              : vcdStudioVoiceLanguage(voice, settings.language);
          resolvedVcdLanguage = resolvedLang;
          cacheVoiceKey = vcdVoiceCacheKey(resolved.voiceId, resolvedLang);
        }

        const recorded = await recordStudioLines({
          pkgDir, texts: narrationLinesToSpeak, voice, cacheVoiceKey, isClonedVoice, narrationRate, deepgramKey,
          resolvedVcdUrl, resolvedVcdVoiceId, resolvedVcdLanguage,
        });
        const lineResult = recorded.lineResult;
        lineSummary = recorded.lineSummary;
        otherVoices.push(...recorded.otherVoices);

        const rate = lineResult.lines[0].audio.sampleRate;
        const segmentChunks = lineResult.lines.map((line) =>
          line.audio.chunks.map((chunk) => ({
            text: chunk.text,
            samples: resampleLinear(chunk.samples, line.audio.sampleRate, rate),
          })),
        );
        const { gapMs, chapterGapMs, chunkGapMs } = narrationGapsAt(narrationRate);
        const assembled = assembleSegments(segmentChunks, {
          ...DEFAULT_ASSEMBLE_OPTIONS,
          segmentGapMs: gapMs,
          chapterGapMs,
          chunkGapMs,
          sampleRate: rate,
        });
        const lines = assembled.segments.map((segment) => segment.text);
        const filmNow = readStoredFilm(projectId);
        if (filmNow) assertFilmTakes(filmNow.film, { lines, startOffsets: assembled.segments.map((segment) => segment.startSec), shotDurations: deriveShotDurations(assembled.segments, assembled.totalSec), totalSec: assembled.totalSec });
        putVoiceBack = holdVoice(pkgDir, filmNow?.film);
        const normalized = normalizePeak(assembled.samples);
        const stagedPath = path.join(pkgDir, 'voiceover.pending.wav');
        fs.writeFileSync(stagedPath, encodeWav(normalized, rate));
        // The owner chose to replace their own recording; a copy of it is kept.
        keepOwnRecording(pkgDir);
        // The same last step the production pipeline runs: cleanup, then the gap and pronunciation checks on the final audio, then publish.
        narrationChecks = await verifyAndPublishNarration({
          stagedPath,
          publishPath: publicPath,
          segments: assembled.segments,
          lexicon: DEFAULT_PRONUNCIATION_LEXICON,
          language: resolvedVcdLanguage,
        });
        console.log(`[TTS] voice cleanup: ${narrationChecks.cleanup.summary}`);
        console.log(`[TTS] flow check: ${narrationChecks.flowCheck.summary}`);
        console.log(`[TTS] pronunciation check (${narrationChecks.pronunciationCheck.status}): ${narrationChecks.pronunciationCheck.reason ?? narrationChecks.pronunciationCheck.method}`);
        for (const note of narrationLineNotes(narrationChecks.pronunciationCheck)) console.log(`[TTS] ${note}`);

        // The word timings and captions always follow the audio that was just published, whoever speaks it.
        const { words, segments } = narrationWordTimings(assembled.segments);
        narrated = { segments, shotDurations: deriveShotDurations(assembled.segments, assembled.totalSec) };
        const timings = writeNarrationTimings(pkgDir, words);
        const record: ProduceAudioResult = {
          ...narrated,
          totalAudioDuration: assembled.totalSec,
          voiceoverPath: publicPath,
          ...timings,
          // The voice that actually spoke (not the requested one) is the narrator of record.
          ttsBackend: narratingVoiceKey(lineResult.lines, cacheVoiceKey),
          voice: resolvedVcdVoiceId ?? null,
          speed: null,
          lines: { recorded: lineSummary.recorded, reused: lineSummary.reused },
          ...narrationChecks,
        };
        // A built-in voice leaves the pipeline's narration record as it was, unless that record still names the recording it replaced.
        if (isClonedVoice || replacesOwnRecording) {
          fs.writeFileSync(path.join(pkgDir, 'narration.json'), JSON.stringify(record, null, 2), 'utf8');
        }

        generated = true;
        console.log(`[TTS] voiceover: ${lineSummary.recorded} line(s) recorded, ${lineSummary.reused} reused (${cleanText.length} chars)`);
      } catch (err) {
        if (err instanceof VcdUnavailableError || err instanceof AideosConfigError) vcdError = err;
        else if (err instanceof VoiceSynthesisError) synthesisError = err;
        else if (err instanceof VoiceNotUsedError || isNarrationDeliveryError(err)) narrationError = err;
        console.warn('[TTS] synthesis failed:', err instanceof VcdUnavailableError || err instanceof AideosConfigError || err instanceof VoiceNotUsedError || isNarrationDeliveryError(err) ? err.message : err);
      }

      if (generated) {
        if (script) writeScriptWithLog(pkgDir, plainTextToTaggedScript(script));

        // Measure exact audio duration via ffprobe; on failure keep the published audio and leave film.json untouched
        let probedDuration: number;
        try {
          probedDuration = probeDuration(publicPath);
        } catch (probeErr) {
          console.warn('[TTS] Could not measure the published voiceover duration:', probeErr);
          sendJson(res, 500, {
            error: 'The voiceover was generated, but its duration could not be measured, so the film was not updated. Try again.',
          });
          return;
        }
        const measuredDuration = Number(probedDuration.toFixed(3));

        // Automatically scale film shot durations to match the newly synthesized audio (Axiom 2 / D4 Master Clock Invariant)
        let updatedFilm: Film | undefined = undefined;
        let updatedRev: string | undefined = undefined;
        let updatedShots: Film['shots'] | undefined = undefined;

        const timed = timeFilmToVoice({ projectId, narrated: narrated!, measuredDuration, outFilename, voice, resolvedVcdLanguage, putVoiceBack });
        if ('failure' in timed) {
          sendJson(res, 500, timed.failure);
          return;
        }
        updatedFilm = timed.film;
        updatedShots = timed.shots;
        updatedRev = timed.rev;

        teamRunner().reconsider(projectId);
        sendJson(res, 200, {
          ok: true,
          filename: outFilename,
          audioSrc: `/videos/${projectId}/${outFilename}?t=${Date.now()}`,
          scriptFile: `videos/${projectId}/script.md`,
          spokenWordCount: cleanText.split(/\s+/).filter(Boolean).length,
          estimatedDurationSec: Math.round(measuredDuration),
          actualDurationSec: measuredDuration,
          ...(isClonedVoice ? { voice, voiceKey: cacheVoiceKey } : {}),
          lines: lineSummary,
          ...narrationChecks,
          otherVoices,
          intakeNotices,
          shots: updatedShots,
          film: updatedFilm,
          ...(updatedRev ? { rev: updatedRev, order: traceBus.getFilmUpdateOrder(projectId) } : {}),
        });
      } else if (narrationError) {
        if (narrationError instanceof VoiceNotUsedError) sendJson(res, 422, { error: narrationError.message, code: narrationError.code });
        else sendJson(res, 503, { error: voiceErrorInWords(narrationError), code: narrationError.name });
      } else if (vcdError) {
        sendJson(res, 503, {
          error: vcdError.message,
          ...(vcdError instanceof VcdUnavailableError ? { code: vcdError.code } : {}),
          attempts: [{ provider: 'vcd', reason: vcdError.message }],
        });
      } else {
        const vcdOnly = synthesisError?.attempts.length === 1 && synthesisError.attempts[0].provider === 'vcd';
        sendJson(res, 503, {
          error: vcdOnly ? synthesisError!.attempts[0].reason : 'Failed to synthesize voiceover audio.',
          detail: vcdOnly ? undefined : synthesisError?.message,
          attempts: synthesisError?.attempts,
        });
      }
    }).catch(err => sendJson(res, 500, { error: String(err) }));
    return true;
  }

  return false;
}
