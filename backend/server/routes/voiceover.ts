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
import { narratorForShape } from "../../../src/dl/productionControls";
import { voiceForShape } from "../../../src/vision";
import { readVision } from "../../vision/store";
import { isNarrationDeliveryError, type ProduceAudioResult, publishAssembledNarration } from "../../audio";
import { DEFAULT_PRONUNCIATION_LEXICON, narrationLineNotes } from "../../narrationPronunciation";
import { drawnShortMismatch, keepOwnRecording, materializeShortFilm } from "../../audio/voiceBooth/attachTake";
import { assertFilmTakes, giveVoice, VoiceNotUsedError } from "../../filmRetime";
import { autoCheckpointFilm } from "../../filmVersions/store";
import { holdVoice } from "../../voiceVersions";
import { ownVoiceState } from "../../ownVoice";
import { readReelFilm } from "../../reelCut/store";
import { teamRunner } from "../../team/studioTeam";
import { requestedVoiceKey, VoiceSynthesisError } from "../../voiceSynthesis";
import { AideosConfigError, resolveVoiceCloneSettings } from "../../aideosConfig";
import { isVcdStudioVoice, resolveVcdVoiceId, type VcdLanguagePreference, vcdStudioVoiceLanguage, VcdUnavailableError, vcdVoiceCacheKey } from "../../vcdClient";
import { extractSpokenBlocks as extractSpokenVoiceoverBlocks, plainTextToTaggedScript } from "../../scriptIntake";
import { checkVoiceoverIntake } from "../../voiceoverIntake";
import { probeDuration } from "../../media/probe";
import { readScriptText, writeScriptWithLog, writeShortScriptWithLog } from "../../narrationLog";
import { narratingVoiceKey, resampleLinear } from "../../voiceLines";
import { narrationGapsAt } from "../../../src/dl/pacingProfile";
import { assembleSegments, DEFAULT_ASSEMBLE_OPTIONS, deriveShotDurations, encodeWav, padShortScenes } from "../../pcm";
import { voiceService } from "../../vcdService";
import { traceBus } from "../../agentBridge/index";
import { MIN_SCENE_DURATION_SEC, type Film } from "../../../src/dl/schema";
import { timedWordsToVtt } from "../../../src/dl/captionsParser";
import { isLocalStudioPage, isOwnerClick } from "../../studioApiGuard";
import { getVideosDir } from "../../videoPackageLoader";
import { SAFE_ID as FILM_ID } from "../../studioRequest";
import { readBody, sendJson } from "../http";
import { brandVoiceKey, DEFAULT_VOICE_KEY, filmNarrationRate } from "../studioVoice";
import { recordStudioLines } from "./voiceoverLines";

/** The film as it is after it was timed to the new voice, or the answer to give when it could not be: then the old voice is put back. */
function timeFilmToVoice(input: {
  projectId: string;
  narrated: Pick<ProduceAudioResult, 'segments' | 'shotDurations' | 'words'>;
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
    const captions = timedWordsToVtt(narrated.words) || undefined;
    const written = giveVoice(
      projectId,
      { lines: narrated.segments.map((segment) => segment.text), startOffsets: narrated.segments.map((segment) => segment.startOffset), shotDurations: narrated.shotDurations, totalSec: measuredDuration },
      { src: `videos/${projectId}/${outFilename}`, volume: 1, speed: 1, voice, ...(resolvedVcdLanguage ? { language: resolvedVcdLanguage } : {}) },
      { captions },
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
  format?: "long" | "reel";
  spokenTextOverride?: string;
  language?: string;
  replaceOwnRecording?: unknown;
  /** Speaks the lines to be listened to and changes nothing of the film. The lines are kept, so using the voice afterwards speaks the same takes. */
  preview?: unknown;
  /** The owner listened and said yes: the team goes on, as it does after a recording. */
  accepted?: unknown;
}

/** What the route says back: a status and a JSON body. */
export interface Answer {
  status: number;
  body: unknown;
}

/** A request that passed every check: what to speak, in which voice, and where the film lives. */
interface VoiceoverRequest {
  projectId: string;
  format: "long" | "reel";
  script: string | undefined;
  voice: string;
  requestedLanguage: string | undefined;
  /** The narration lines to record, one recording per line. */
  narrationLinesToSpeak: string[];
  cleanText: string;
  intakeNotices: unknown;
  pkgDir: string;
  /** True when the film is spoken by the owner's own recording and the owner said it may be replaced. */
  replacesOwnRecording: boolean;
  narrationRate: number;
  preview: boolean;
  accepted: boolean;
}

/** The narration that was made and published, with what the answer needs to say about it. */
interface MadeNarration {
  narrated: Pick<ProduceAudioResult, 'segments' | 'shotDurations' | 'words'>;
  narrationChecks: Pick<Awaited<ReturnType<typeof publishAssembledNarration>>, 'cleanup' | 'flowCheck' | 'pronunciationCheck'>;
  lineSummary: { total: number; recorded: number; reused: number };
  otherVoices: { voice: string; lines: number }[];
  cacheVoiceKey: string;
  resolvedVcdLanguage: VcdLanguagePreference | undefined;
  /** Puts the film's earlier voice back when the film cannot be timed to the new one. */
  putVoiceBack: () => void;
}

const OUT_FILENAME = 'voiceover.wav';

/** Checks the request: the answer to give when it is refused (a bad id, no words, a title leak, no narration, the owner's own recording), else the request to carry out. */
function readVoiceoverRequest(body: unknown, videosDir: string): { answer: Answer } | { request: VoiceoverRequest } {
  const { script, voice: chosenVoice, projectId, format: rawFormat, spokenTextOverride, language: requestedLanguage } = (body as GenerateVoiceoverBody | null) || {};
  const format: "long" | "reel" = rawFormat === "reel" ? "reel" : "long";
  if (!projectId || !FILM_ID.test(projectId)) {
    return { answer: { status: 400, body: { error: `Invalid project ID: "${projectId}"` } } };
  }
  if ((!script || !script.trim()) && (!spokenTextOverride || !spokenTextOverride.trim())) {
    return { answer: { status: 400, body: { error: 'Script text or spoken words are required to generate voiceover.' } } };
  }

  const voice = chosenVoice ?? brandVoiceKey(readStoredFilm(projectId)?.film ?? null) ?? DEFAULT_VOICE_KEY;
  const intake = checkVoiceoverIntake(script || '');
  const { intakeNotices } = intake;
  if (!intake.ok) {
    return { answer: { status: intake.status, body: { error: intake.error, intakeNotices } } };
  }

  // The narration lines to record: only the spoken lines of a tagged script, the paragraphs of a plain
  // story, or the spoken text override, one recording per line.
  const narrationLinesToSpeak: string[] = spokenTextOverride && typeof spokenTextOverride === 'string' && spokenTextOverride.trim()
    ? spokenTextOverride.split(/\n\s*\n+/).map((t: string) => t.trim()).filter(Boolean)
    : extractSpokenVoiceoverBlocks(script || '');
  const cleanText = narrationLinesToSpeak.join('\n\n');

  if (!cleanText || !cleanText.trim()) {
    return { answer: { status: 400, body: { error: 'No narration found in the script. Write your story as paragraphs, or ask your agent to write it.' } } };
  }

  const pkgDir = path.join(videosDir, projectId);
  if (!fs.existsSync(pkgDir)) fs.mkdirSync(pkgDir, { recursive: true });

  // Drawn Short guard: check before synthesizing or writing anything under reel/ so film and voice stay together.
  if (format === "reel") {
    const mismatch = drawnShortMismatch(projectId, narrationLinesToSpeak.length, "voice");
    if (mismatch) {
      return {
        answer: {
          status: 422,
          body: {
            code: "short_scenes_mismatch",
            needsScenes: true,
            error: mismatch.message,
          },
        },
      };
    }
  }

  // Another voice replaces the owner's own recording (or a shape the owner chose to record themselves) only on their clear word.
  const preview = (body as GenerateVoiceoverBody).preview === true;
  const storedFilm = readStoredFilm(projectId)?.film ?? null;
  const shapeNarrator = narratorForShape(storedFilm?.production, format);
  const shapeVisionVoice = voiceForShape(readVision(projectId)?.answers, format);
  const ownsThisShape =
    ownVoiceState(pkgDir, format === "reel" ? "short" : "film") !== null ||
    shapeNarrator === "owner" ||
    shapeVisionVoice === "own-recording";
  const replacesOwnRecording = !preview && ownsThisShape;
  if (replacesOwnRecording && (body as GenerateVoiceoverBody).replaceOwnRecording !== true) {
    return {
      answer: {
        status: 409,
        body: {
          code: 'own_recording',
          error: format === "reel"
            ? 'This Short is spoken by your own recording. Record it on the Script page instead.'
            : 'This film is spoken by your own recording. Record it in the Voice Booth instead.',
        },
      },
    };
  }

  return {
    request: {
      projectId, format, script, voice, requestedLanguage, narrationLinesToSpeak, cleanText, intakeNotices, pkgDir, replacesOwnRecording,
      narrationRate: filmNarrationRate(projectId),
      preview,
      accepted: (body as GenerateVoiceoverBody).accepted === true,
    },
  };
}

/** Speaks the lines in the chosen voice, reusing those already spoken, and joins them with the film's pauses. Nothing of the film changes. */
const speakNarration = (request: VoiceoverRequest) => voiceService.speaking(() => speakLines(request));

async function speakLines(request: VoiceoverRequest) {
  const { format, voice, requestedLanguage, narrationLinesToSpeak, pkgDir, narrationRate } = request;
  const outDir = format === "reel" ? path.join(pkgDir, "reel") : pkgDir;
  if (format === "reel") fs.mkdirSync(outDir, { recursive: true });
  const deepgramKey = environment.DEEPGRAM_API_KEY || '';
  let resolvedVcdVoiceId: string | undefined;
  let resolvedVcdUrl: string | undefined;
  let resolvedVcdLanguage: VcdLanguagePreference | undefined;
  let cacheVoiceKey = requestedVoiceKey(voice);
  const isClonedVoice = isVcdStudioVoice(voice);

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
    pkgDir: outDir, texts: narrationLinesToSpeak, voice, cacheVoiceKey, isClonedVoice, narrationRate, deepgramKey,
    resolvedVcdUrl, resolvedVcdVoiceId, resolvedVcdLanguage,
  });
  const lineResult = recorded.lineResult;
  const lineSummary = recorded.lineSummary;
  const otherVoices = recorded.otherVoices;

  const rate = lineResult.lines[0].audio.sampleRate;
  const segmentChunks = lineResult.lines.map((line) =>
    line.audio.chunks.map((chunk) => ({
      text: chunk.text,
      samples: resampleLinear(chunk.samples, line.audio.sampleRate, rate),
    })),
  );
  const { gapMs, chapterGapMs, chunkGapMs } = narrationGapsAt(narrationRate);
  // A line shorter than the shortest scene gets just enough silence after it: the film keeps one scene for every line.
  const assembled = padShortScenes(
    assembleSegments(segmentChunks, {
      ...DEFAULT_ASSEMBLE_OPTIONS,
      segmentGapMs: gapMs,
      chapterGapMs,
      chunkGapMs,
      sampleRate: rate,
    }),
    MIN_SCENE_DURATION_SEC,
  );
  return { assembled, outDir, cacheVoiceKey, resolvedVcdVoiceId, resolvedVcdLanguage, lineResult, lineSummary, otherVoices };
}

/** Records the lines in the chosen voice, checks that the film can follow the result, publishes it and writes its record. Throws what the voice, the film or the checks refuse with. */
async function makeNarration(request: VoiceoverRequest): Promise<MadeNarration> {
  const { projectId, format, voice, cleanText, pkgDir, replacesOwnRecording } = request;
  const isClonedVoice = isVcdStudioVoice(voice);
  const { assembled, outDir, cacheVoiceKey, resolvedVcdVoiceId, resolvedVcdLanguage, lineResult, lineSummary, otherVoices } = await speakNarration(request);
  const lines = assembled.segments.map((segment) => segment.text);
  if (format === "reel") {
    const mismatch = drawnShortMismatch(projectId, assembled.segments.length, "voice");
    if (mismatch) throw new VoiceNotUsedError(mismatch.message);
  }
  const filmNow = format === "long" ? readStoredFilm(projectId) : null;
  if (filmNow) assertFilmTakes(filmNow.film, { lines, startOffsets: assembled.segments.map((segment) => segment.startSec), shotDurations: deriveShotDurations(assembled.segments, assembled.totalSec), totalSec: assembled.totalSec });
  const putVoiceBack = format === "long" ? holdVoice(pkgDir, filmNow?.film) : () => {};
  // The same last part the production pipeline runs: peak, loudness, cleanup, then the gap and pronunciation checks on the final audio, then publish and the timing files.
  // The owner chose to replace their own recording; a copy of it is kept before the file can be replaced.
  const record = await publishAssembledNarration({
    outDir,
    assembled,
    lexicon: DEFAULT_PRONUNCIATION_LEXICON,
    language: resolvedVcdLanguage,
    // The voice that actually spoke (not the requested one) is the narrator of record.
    backend: { name: narratingVoiceKey(lineResult.lines, cacheVoiceKey), voice: resolvedVcdVoiceId, speed: undefined },
    stretch: 1,
    lineCounts: { recorded: lineSummary.recorded, reused: lineSummary.reused },
    beforeReplacing: () => {
      autoCheckpointFilm(projectId, format === "reel" ? "Before new Short voice" : "Before new voice");
      keepOwnRecording(pkgDir, format === "reel" ? "short" : "long");
    },
  });
  const narrationChecks = { cleanup: record.cleanup, flowCheck: record.flowCheck, pronunciationCheck: record.pronunciationCheck };
  console.log(`[TTS] voice cleanup: ${narrationChecks.cleanup.summary}`);
  console.log(`[TTS] flow check: ${narrationChecks.flowCheck.summary}`);
  console.log(`[TTS] pronunciation check (${narrationChecks.pronunciationCheck.status}): ${narrationChecks.pronunciationCheck.reason ?? narrationChecks.pronunciationCheck.method}`);
  for (const note of narrationLineNotes(narrationChecks.pronunciationCheck)) console.log(`[TTS] ${note}`);

  // A built-in voice leaves the pipeline's narration record as it was, unless that record still names the recording it replaced.
  if (isClonedVoice || replacesOwnRecording) {
    fs.writeFileSync(path.join(outDir, 'narration.json'), JSON.stringify(record, null, 2), 'utf8');
  }

  console.log(`[TTS] voiceover: ${lineSummary.recorded} line(s) recorded, ${lineSummary.reused} reused (${cleanText.length} chars)`);
  return {
    narrated: { segments: record.segments, shotDurations: record.shotDurations, words: record.words },
    narrationChecks, lineSummary, otherVoices, cacheVoiceKey, resolvedVcdLanguage, putVoiceBack,
  };
}

/** The answer when no provider could speak: the one reason when only the cloned voice was asked, else every reason. */
function synthesisFailureAnswer(err: VoiceSynthesisError | undefined): Answer {
  const vcdOnly = err?.attempts.length === 1 && err.attempts[0].provider === 'vcd';
  return {
    status: 503,
    body: {
      error: vcdOnly ? err!.attempts[0].reason : 'Failed to synthesize voiceover audio.',
      detail: vcdOnly ? undefined : err?.message,
      attempts: err?.attempts,
    },
  };
}

/** The answer for a narration that could not be made: the film cannot follow the voice (422), the voice service or a delivery check refused (503) or no provider could speak (503 with every reason). */
export function answerForFailure(err: unknown): Answer {
  console.warn('[TTS] synthesis failed:', err instanceof VcdUnavailableError || err instanceof AideosConfigError || err instanceof VoiceNotUsedError || isNarrationDeliveryError(err) ? err.message : err);
  if (err instanceof VoiceNotUsedError) return { status: 422, body: { error: err.message, code: err.code } };
  if (isNarrationDeliveryError(err)) return { status: 503, body: { error: voiceErrorInWords(err), code: err.name } };
  if (err instanceof VcdUnavailableError || err instanceof AideosConfigError) {
    return {
      status: 503,
      body: {
        error: err.message,
        ...(err instanceof VcdUnavailableError ? { code: err.code } : {}),
        attempts: [{ provider: 'vcd', reason: err.message }],
      },
    };
  }
  return synthesisFailureAnswer(err instanceof VoiceSynthesisError ? err : undefined);
}

/** After the narration is published: keeps the script, measures the file, times the film to it and builds the answer. */
async function finishVoiceover(request: VoiceoverRequest, made: MadeNarration): Promise<Answer> {
  const { projectId, format, script, voice, cleanText, pkgDir, intakeNotices } = request;
  const { narrated, narrationChecks, lineSummary, otherVoices, cacheVoiceKey, resolvedVcdLanguage, putVoiceBack } = made;
  const outFilename = format === "reel" ? `reel/${OUT_FILENAME}` : OUT_FILENAME;
  const publicPath = path.join(pkgDir, outFilename);
  const isClonedVoice = isVcdStudioVoice(voice);
  if (script) {
    if (format === "reel") writeShortScriptWithLog(pkgDir, plainTextToTaggedScript(script));
    else writeScriptWithLog(pkgDir, plainTextToTaggedScript(script));
  }

  // Measure exact audio duration via ffprobe; on failure keep the published audio and leave film.json untouched
  let probedDuration: number;
  try {
    probedDuration = probeDuration(publicPath);
  } catch (probeErr) {
    console.warn('[TTS] Could not measure the published voiceover duration:', probeErr);
    return {
      status: 500,
      body: { error: 'The voiceover was generated, but its duration could not be measured, so the film was not updated. Try again.' },
    };
  }
  const measuredDuration = Number(probedDuration.toFixed(3));

  if (format === "reel") {
    const vttPath = path.join(pkgDir, "reel", "captions.vtt");
    const captionsVttContent = fs.existsSync(vttPath) ? fs.readFileSync(vttPath, "utf8") : undefined;
    const mat = await materializeShortFilm(projectId, pkgDir, {
      readScript: script,
      narration: {
        segments: narrated.segments,
        shotDurations: narrated.shotDurations,
        totalAudioDuration: measuredDuration,
        captionsVttContent,
        words: narrated.words,
      },
      durationSec: measuredDuration,
      voice,
      language: resolvedVcdLanguage,
    });
    const reelFilm = readReelFilm(projectId);
    teamRunner().reconsider(projectId);
    return {
      status: 200,
      body: {
        ok: true,
        filename: outFilename,
        audioSrc: `/videos/${projectId}/${outFilename}?t=${Date.now()}`,
        scriptFile: `videos/${projectId}/reel/script.md`,
        spokenWordCount: cleanText.split(/\s+/).filter(Boolean).length,
        estimatedDurationSec: Math.round(measuredDuration),
        actualDurationSec: measuredDuration,
        ...(isClonedVoice ? { voice, voiceKey: cacheVoiceKey } : {}),
        lines: lineSummary,
        ...narrationChecks,
        otherVoices,
        intakeNotices,
        shots: reelFilm?.shots,
        reelFilm,
        shortStatus: mat.outcome,
        ...(mat.needsScenes ? { needsScenes: true } : {}),
        ...(mat.plainTemplateNotice ? { plainTemplateNotice: true } : {}),
        ...(mat.message ? { notice: mat.message } : {}),
      },
    };
  }

  // Automatically scale film shot durations to match the newly synthesized audio (Axiom 2 / D4 Master Clock Invariant)
  const timed = timeFilmToVoice({ projectId, narrated, measuredDuration, outFilename: OUT_FILENAME, voice, resolvedVcdLanguage, putVoiceBack });
  if ('failure' in timed) return { status: 500, body: timed.failure };

  teamRunner().reconsider(projectId);
  return {
    status: 200,
    body: {
      ok: true,
      filename: OUT_FILENAME,
      audioSrc: `/videos/${projectId}/${OUT_FILENAME}?t=${Date.now()}`,
      scriptFile: `videos/${projectId}/script.md`,
      spokenWordCount: cleanText.split(/\s+/).filter(Boolean).length,
      estimatedDurationSec: Math.round(measuredDuration),
      actualDurationSec: measuredDuration,
      ...(isClonedVoice ? { voice, voiceKey: cacheVoiceKey } : {}),
      lines: lineSummary,
      ...narrationChecks,
      otherVoices,
      intakeNotices,
      shots: timed.shots,
      film: timed.film,
      ...(timed.rev ? { rev: timed.rev, order: traceBus.getFilmUpdateOrder(projectId) } : {}),
    },
  };
}

/** Films currently synthesizing narration via /api/generate-voiceover. */
const generatingVoiceover = new Set<string>();

/** True while /api/generate-voiceover is actively synthesizing narration for `filmId`. */
export function isGeneratingVoiceover(filmId: string): boolean {
  return generatingVoiceover.has(filmId);
}

/**
 * Synthesizes and attaches a computer voice automatically for an Auto-mode pasted script (cloned or Studio voice).
 * Never runs for a shape whose owner chose "own-recording" or "no-voice".
 */
export async function synthesizeAutoVoice(
  projectId: string,
  format: "long" | "reel",
  voiceAnswer: "cloned-voice" | "other-voice",
): Promise<void> {
  const videosDir = getVideosDir();
  const pkgDir = path.join(videosDir, projectId);
  const script = (format === "reel" && readScriptText(path.join(pkgDir, "reel")).trim()) || readScriptText(pkgDir);
  if (!script.trim()) throw new Error("Cannot synthesize voice: script.md is empty.");
  const film = readStoredFilm(projectId)?.film ?? null;
  const brandVoice = brandVoiceKey(film);
  const voice =
    voiceAnswer === "cloned-voice"
      ? "vcd-my-voice"
      : brandVoice && !isVcdStudioVoice(brandVoice)
        ? brandVoice
        : DEFAULT_VOICE_KEY;
  const read = readVoiceoverRequest({ projectId, format, script, voice }, videosDir);
  if ("answer" in read) {
    const errBody = read.answer.body as { error?: string };
    throw new Error(errBody.error || `Could not synthesize voice (${read.answer.status}).`);
  }
  generatingVoiceover.add(projectId);
  try {
    const made = await makeNarration(read.request);
    const done = await finishVoiceover(read.request, made);
    if (done.status !== 200) {
      const errBody = done.body as { error?: string };
      throw new Error(errBody.error || `Could not finish voiceover (${done.status}).`);
    }
  } finally {
    generatingVoiceover.delete(projectId);
  }
}

/** Answers /api/generate-voiceover and returns true, or returns false when the request is for another handler. */
export function handleVoiceoverRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // The folder is read on each request, after the Studio has loaded .env.
  const videosDir = getVideosDir();

  // Whether there is a cloned voice to choose here. It only looks; nothing starts.
  if (url === '/api/voice-service' && req.method === 'GET') {
    if (!isLocalStudioPage(req)) {
      sendJson(res, 403, { error: 'Your voice is only in the Studio on your own machine.' });
      return true;
    }
    void voiceService.isSetUp()
      .then((setUp) => sendJson(res, 200, { setUp }))
      .catch((err) => sendJson(res, 500, { error: String(err) }));
    return true;
  }

  // Starting the service takes much memory: only the owner's own click in the local Studio may do it.
  if (url === '/api/voice-service/wake' && req.method === 'POST') {
    if (!isOwnerClick(req)) {
      sendJson(res, 403, { ok: false, error: 'Only your own click in the Studio on your machine can wake your voice.' });
      return true;
    }
    void voiceService.wake()
      .then((woken) => sendJson(res, woken.ok ? 200 : 503, woken))
      .catch((err) => sendJson(res, 503, { ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  // Handle /api/generate-voiceover (AI Voice Synthesis with My voice [vcd] / Kokoro / Deepgram / macOS TTS)
  if (url === '/api/generate-voiceover' && req.method === 'POST') {
    void readBody(req).then(async (body) => {
      const read = readVoiceoverRequest(body, videosDir);
      if ('answer' in read) {
        sendJson(res, read.answer.status, read.answer.body);
        return;
      }
      const { projectId } = read.request;
      generatingVoiceover.add(projectId);
      let made: MadeNarration;
      try {
        try {
          if (read.request.preview) {
            const { assembled, otherVoices } = await speakNarration(read.request);
            sendJson(res, 200, {
              ok: true,
              audioBase64: encodeWav(assembled.samples, assembled.sampleRate).toString("base64"),
              durationSec: assembled.totalSec,
              otherVoices,
            });
            return;
          }
          made = await makeNarration(read.request);
        } catch (err) {
          const failed = answerForFailure(err);
          sendJson(res, failed.status, failed.body);
          return;
        }
        const done = await finishVoiceover(read.request, made);
        if (read.request.accepted && done.status === 200) {
          const team = await teamRunner().startWithAcceptedVoice(projectId, read.request.format === "reel" ? "short" : "long");
          if (team.refused) (done.body as Record<string, unknown>).teamRefused = team.refused;
        }
        sendJson(res, done.status, done.body);
      } finally {
        generatingVoiceover.delete(projectId);
      }
    }).catch(err => sendJson(res, 500, { error: String(err) }));
    return true;
  }

  return false;
}
