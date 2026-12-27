/**
 * File Description: Audio-first narration pipeline. Splits a script into shot-scoped segments,
 * synthesizes each through a pluggable TTS backend with per-line caching (voiceover_lines/), re-paces a
 * backend that has no speaking-rate setting to the house narration rate (pitch-preserving, per line),
 * assembles the result in the sample domain (trim, fade, exact-offset concatenation, loudness
 * and peak normalization), and emits voiceover.wav, captions.vtt, voiceover_words.json and the
 * shot duration spine the film timeline is locked to. Script-to-synthesis callers share the
 * script-intake assertion, with this boundary covering pipeline resumes and Studio /api/generate-voiceover.
 * Inputs and outputs: screenplay text and audio options -> voiceover.wav, captions.vtt, voiceover_words.json, and shot duration spine.
 * Used by: backend/pipeline/run.ts, backend/cli.ts, backend/server/routes/media.ts, backend/server/studioVoice.ts, backend/server/routes/voiceover.ts.
 *
 * Assembly happens on samples rather than on encoded files on purpose: the old ffmpeg concat
 * path could stitch together chunks with different sample rates or channel layouts, left the
 * TTS engine's own leading and trailing silence in place, and measured the total back off the
 * encoded file. Those three together are what produced audible stutter at segment boundaries
 * and a growing drift between the narration and the visuals describing it.
 */

import { callerWorkingDirectory, REPO_ROOT as repositoryRoot } from "./paths";

import * as fs from "fs/promises";
import * as path from "path";
import { type Film, parseFilm } from "../src/dl/schema";
import { buildAtempoFilter, getRetimedAudioFilename } from "../src/dl/audio/retime";
import { assertScriptReadyForSynthesis, detectChapterStartsFromScript, extractSpokenBlocks, hasScreenplayTags, plainTextToTaggedScript } from "./scriptIntake";
import type { ScriptIssue } from "./screenplayLines";
import { LEXICON_KEY_MARK, pacedVoiceKey, synthesizeLines } from "./voiceLines";
import { hearWithBooth, learnTake, linesToRecord, OwnVoiceLinesError, ownNarration, ownVoiceState, type OwnVoicePart } from "./ownVoice";
import { OWN_RECORDING } from "./voiceOfChoice";
import { wordsOfTake } from "./audio/voiceBooth/takeWords";
import { takesVoiceKey, withTakes, type TakeChoice, type TakeSelector, type TakeSynthesizer } from "./narrationTakes";
import { createTtsBackend, PCM_SAMPLE_RATE, type TtsBackend, type TtsBackendName } from "./tts";
import type { VcdLanguagePreference } from "./vcdClient";
import { HOUSE_PACE } from "../src/dl/pacingProfile";
import { stripSpokenMarkup } from "../src/dl/spokenMarkup";
import {
  checkNarrationFlow,
  DEFAULT_MAX_IN_SENTENCE_GAP_SEC,
  NarrationFlowError,
  splitSentencesForTTS,
  type NarrationFlowReport,
  type SentenceSpan,
} from "./narrationFlow";
import {
  checkNarrationPronunciation,
  DEFAULT_PRONUNCIATION_LEXICON,
  lexiconFingerprint,
  mergePronunciationLexicon,
  PronunciationAsrUnavailableError,
  PronunciationCheckError,
  toSpokenForm,
  type PronunciationCheckReport,
  type PronunciationEntry,
  type PronunciationTranscriber,
} from "./narrationPronunciation";
import {
  applyNarrationCleanup,
  NarrationCleanupError,
  type NarrationCleanupOptions,
  type NarrationCleanupReport,
} from "./narrationCleanup";
import * as fsSync from "fs";
import {
  assembleSegments,
  deriveShotDurations,
  encodeWav,
  decodeWav,
  shotDurationsOnMillisecondGrid,
  normalizePeak,
  timeStretch,
  DEFAULT_ASSEMBLE_OPTIONS,
  narrationWordTimings,
  type AssembledSegment,
  type PcmChunk,
  type SegmentAudioInfo,
  type TimedWord,
  type UtteranceInfo,
} from "./pcm";

export { trimSilence, CHAPTER_BREATH_GAP_MS } from "./pcm";
export { detectChapterStartsFromScript } from "./scriptIntake";
export { splitIntoSentences, splitSentencesForTTS, checkNarrationFlow, NarrationFlowError } from "./narrationFlow";
export {
  toSpokenForm,
  checkNarrationPronunciation,
  DEFAULT_PRONUNCIATION_LEXICON,
  PronunciationCheckError,
  PronunciationAsrUnavailableError,
  narrationLineNotes,
} from "./narrationPronunciation";
export {
  applyNarrationCleanup,
  NarrationCleanupError,
  narrationCleanupFingerprint,
  resolveNarrationCleanupConfig,
  NARRATION_CLEANUP_ENV,
  NARRATION_CLEANUP_CMD_ENV,
} from "./narrationCleanup";

/** A narrated word with its offsets in seconds (the shared TimedWord). */
export type WordInfo = TimedWord;
export type { SegmentAudioInfo, UtteranceInfo };

export interface ProduceAudioResult {
  segments: SegmentAudioInfo[];
  shotDurations: number[];
  totalAudioDuration: number;
  voiceoverPath: string;
  captionsPath: string;
  captionsVttContent: string;
  /** Absolute-timeline word list, mirrored to voiceover_words.json. */
  words: WordInfo[];
  /** Sidecar path holding the absolute word timings. */
  wordsPath: string;
  /** Which synthesizer produced the narration, for provenance in logs and manifests. */
  ttsBackend: string;
  /** The voice id the synthesizer used (null when it has no voices), so a later line can match it. */
  voice: string | null;
  /** The pace multiplier the synthesizer applied (null when it has no pace control). */
  speed: number | null;
  /** The pitch-preserving time-stretch applied to every line, when the synthesizer has no pace control of its own. */
  timeStretch?: number;
  /** How many lines were recorded in this run and how many reused a stored recording. */
  lines?: { recorded: number; reused: number };
  /** Standing measured check for unwanted silence gaps inside sentences on the joined narration. */
  flowCheck?: NarrationFlowReport;
  /** Standing offline ASR verification of the terms in the pronunciation lexicon. */
  pronunciationCheck?: PronunciationCheckReport;
  /** Local post-synthesis voice cleanup outcome on the generated narration WAV. */
  cleanup?: NarrationCleanupReport;
}

/** Knobs the production pipeline and the editor both drive the narration synthesis with. */
export interface ProduceAudioOptions {
  /** Original user input when the caller has already normalized the script for synthesis. */
  intakeSource?: string;
  /** Receives non-blocking line-classifier notices before any synthesis begins. */
  onIntakeNotice?: (issue: ScriptIssue) => void;
  /** Silence between two segments, in milliseconds. */
  gapMs?: number;
  /** Silence between segments at a chapter boundary, in milliseconds (decision D4). */
  chapterGapMs?: number;
  /**
   * Optional boolean array marking which segment indices start a new chapter.
   * If omitted and script is a screenplay, chapter boundaries are inferred from script sections.
   */
  isChapterStart?: boolean[];
  /** Silence between chunks inside one segment, in milliseconds. */
  chunkGapMs?: number;
  /** Pin a specific synthesizer instead of auto-selecting. */
  backend?: TtsBackendName;
  /** Voice id, interpreted by the chosen backend. */
  voice?: string;
  /** Language preference for multi-language backends such as vcd ("auto", "en", or "hi"). */
  language?: VcdLanguagePreference;
  /** Narration pace multiplier. Below 1 slows delivery, which reads better for explainer copy. */
  speed?: number;
  /**
   * Narration speed for a synthesizer with no speaking-rate setting of its own (the cloned voice, say, Google,
   * the tone placeholder), applied to every line by a pitch-preserving time-stretch before the line is cached.
   * Defaults to the house rate (src/dl/pacingProfile.ts); 1 leaves the audio as the synthesizer spoke it.
   * A synthesizer that sets its own pace (Kokoro, through `speed`) is never stretched.
   */
  narrationRate?: number;
  /**
   * Natural-narration take selection (backend/narrationTakes.ts): speak each line as up
   * to `maxTakes` takes and keep the one the selector chooses. Only a backend with `synthesizeTake` makes more than one
   * take; any other is deterministic and is held to a single take (still judged by the gates and the scorer). Off by default; the chosen take is cached under a
   * voice key that carries the selector, so changing it re-records the lines and an unchanged one reuses them.
   */
  takeSelector?: TakeSelector;
  /** Receives the decision for every line a take selector recorded this run (lines reused from the store are not decided again). */
  onTakeChoice?: (choice: TakeChoice) => void;
  /** Called once per synthesized chunk so long runs can report progress. */
  onProgress?: (done: number, total: number, label: string) => void;
  /** A synthesizer to use instead of creating one from `backend` (tests inject a counting one). */
  ttsBackendInstance?: TtsBackend;
  /** Optional custom pronunciation entries merged over DEFAULT_PRONUNCIATION_LEXICON for spoken-form synthesis and checks. */
  pronunciationLexicon?: readonly PronunciationEntry[];
  /** Compact unwanted engine-inserted mid-sentence silences during assembly (default true). */
  compactInternalPauses?: boolean;
  /** Maximum silence (seconds) allowed strictly inside a sentence before the standing flow gate fails (default 0.35 s). */
  maxInSentenceGapSec?: number;
  /** Optional transcriber for the standing pronunciation check (tests inject a deterministic stub; production uses offline Whisper; AIDEOS_PRONUNCIATION_CHECK=off turns the check off). */
  pronunciationTranscriber?: PronunciationTranscriber;
  /** Local post-synthesis voice cleanup options (defaults to ON via AIDEOS_NARRATION_CLEANUP_CMD / aideos.config.json; AIDEOS_NARRATION_CLEANUP=off disables). */
  cleanup?: NarrationCleanupOptions;
}

/** Loudness target inside the measured review window, with safe true-peak headroom. */
export const NARRATION_LOUDNESS_TARGET = { integratedLufs: -16, truePeakDb: -1 } as const;

/** FFmpeg loudnorm needs a three-second window to start its dynamic gain and peak limiting. */
const LOUDNORM_WINDOW_SEC = 3;

/** Reserve half a dB for peaks reconstructed when the short master is resampled to 24 kHz. */
const SHORT_NARRATION_TRUE_PEAK_DB = NARRATION_LOUDNESS_TARGET.truePeakDb - 0.5;

/** Normalizes a narration WAV to the review loudness target without changing its duration. */
export function normalizeNarrationLoudness(inputPath: string, outputPath: string): void {
  const durationSec = Number(execFileSyncBounded("ffprobe", [
    "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=duration",
    "-of", "csv=p=0", inputPath,
  ], { encoding: "utf8" }).trim());
  const short = durationSec > 0 && durationSec < LOUDNORM_WINDOW_SEC;
  const { integratedLufs, truePeakDb } = NARRATION_LOUDNESS_TARGET;
  const peak = short ? SHORT_NARRATION_TRUE_PEAK_DB : truePeakDb;
  const loudnorm = `loudnorm=I=${integratedLufs}:TP=${peak}:LRA=11`;
  // An isolated peak can make loudnorm's short-input gain collapse. Give the limiter a
  // full window, then remove its padding on the output sample grid that locks the captions.
  const filters = short ? [
    `aformat=channel_layouts=mono:sample_rates=${PCM_SAMPLE_RATE}`,
    `apad=whole_dur=${LOUDNORM_WINDOW_SEC}`,
    loudnorm,
    `aresample=${PCM_SAMPLE_RATE}`,
    `atrim=end_sample=${Math.round(durationSec * PCM_SAMPLE_RATE)}`,
  ] : [loudnorm];
  execFileSyncBounded("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-i", inputPath,
    "-af", filters.join(","),
    "-ar", String(PCM_SAMPLE_RATE), "-ac", "1", "-c:a", "pcm_s16le", outputPath,
  ], { stdio: "pipe" });
}

/** Shots shorter than the schema's floor get merged into their neighbour. */
const SCHEMA_MIN_DUR = 0.5;

/**
 * Split a narration script into distinct segments (one per shot/beat).
 * Accepts either an explicit string[] (one per shot) or a string script.
 * Rejects empty scripts or scripts containing mid-script empty/textless segments.
 */
export function splitScriptIntoSegments(script: string | string[]): string[] {
  if (Array.isArray(script)) {
    const list = script.map((s) => s.trim()).filter(Boolean);
    if (list.length === 0) {
      throw new Error("A shot with no narration is not allowed mid-script in v1");
    }
    return list;
  }

  if (!script || typeof script !== "string") {
    throw new Error("A shot with no narration is not allowed mid-script in v1");
  }
  const trimmed = script.trim();
  if (!trimmed) {
    throw new Error("A shot with no narration is not allowed mid-script in v1");
  }

  // Tagged screenplays ([VISUAL]/[NARRATION]/[ON SCREEN], VO:/Voiceover:/Narrator:) are segmented
  // strictly by their narration beats so visual and on-screen directions never leak into TTS input.
  // A plain-text story is segmented by the same rule after its deterministic conversion, so its
  // paragraphs are the segments and a "#Start" style marker is never spoken.
  const rawSegments: string[] = hasScreenplayTags(trimmed)
    ? extractSpokenBlocks(trimmed)
    : extractSpokenBlocks(plainTextToTaggedScript(trimmed));

  for (const p of rawSegments) {
    if (!p) {
      // Empty paragraph mid-script
      throw new Error("A shot with no narration is not allowed mid-script in v1");
    }
  }

  if (rawSegments.length === 0) {
    throw new Error("A shot with no narration is not allowed mid-script in v1");
  }

  for (const seg of rawSegments) {
    if (!seg || seg.replace(/[^\p{L}\p{N}]/gu, "").length === 0) {
      throw new Error("A shot with no narration is not allowed mid-script in v1");
    }
  }

  return rawSegments;
}

/** Format seconds to WEBVTT timestamp string (HH:MM:SS.mmm). */
export function formatTime(seconds: number): string {
  const pad = (n: number, z = 2) => String(n).padStart(z, "0");
  const totalMs = Math.round(seconds * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`;
}

/**
 * The time-stretch a backend's lines get: the requested narration rate when the backend has no pace control of
 * its own, otherwise 1 (Kokoro already spoke at the house pace through its speed setting).
 */
export function lineStretchFor(backend: Pick<TtsBackend, "speed">, narrationRate: number | undefined): number {
  const rate = narrationRate ?? HOUSE_PACE.narrationRate;
  if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) throw new Error(`narration rate must be between 0.5 and 2, got ${rate}`);
  return backend.speed === undefined ? rate : 1;
}

/** Tags a voice key with the active pronunciation lexicon digest, so a line spoken under other pronunciation rules is a different recording. */
export function lexiconVoiceKey(voiceKey: string, lexicon: readonly PronunciationEntry[] = DEFAULT_PRONUNCIATION_LEXICON): string {
  return `${voiceKey}${LEXICON_KEY_MARK}${lexiconFingerprint(lexicon)}`;
}

/**
 * The per-line cache key for one synthesizer setup. The time-stretch and active pronunciation lexicon are part
 * of it, so a line re-paced at another rate or spoken under updated pronunciation rules is a different recording.
 */
export function lineVoiceKey(
  backend: Pick<TtsBackend, "name" | "voice" | "speed" | "maxChars" | "synthesizeTake">,
  stretch: number,
  selector?: TakeSelector,
  lexicon: readonly PronunciationEntry[] = DEFAULT_PRONUNCIATION_LEXICON,
): string {
  const effective = selector ? effectiveTakeSelector(backend, selector) : undefined;
  return pacedVoiceKey(
    takesVoiceKey(lexiconVoiceKey(`${backend.name}|${backend.voice ?? ""}|${backend.speed ?? ""}|${backend.maxChars}|${PCM_SAMPLE_RATE}`, lexicon), effective),
    stretch,
  );
}

/**
 * The selector a backend can actually honour. Only a backend with `synthesizeTake` makes distinct takes; any other
 * is deterministic, so a second take would repeat the first, and its selector is held to one take (the gates and the
 * scorer still judge that take, and the cache key reflects the one take).
 */
export function effectiveTakeSelector(backend: Pick<TtsBackend, "synthesizeTake">, selector: TakeSelector): TakeSelector {
  return backend.synthesizeTake || selector.maxTakes === 1 ? selector : { ...selector, maxTakes: 1 };
}

/** Synthesizes one segment's text sentence by sentence in spoken form, re-paced by `stretch`. */
async function synthesizeChunks(
  text: string,
  backend: TtsBackend,
  stretch: number,
  lexicon: readonly PronunciationEntry[],
  onChunk?: (text: string) => void,
): Promise<PcmChunk[]> {
  return (await synthesizeTakeChunks(text, backend, stretch, null, lexicon, onChunk)).chunks;
}

/**
 * Synthesizes one take of a segment as whole sentences (falling back to clause boundaries only when a single
 * sentence exceeds backend.maxChars). Spoken-form pronunciation rules are applied only to the text sent to TTS,
 * while each returned PcmChunk retains the clean written text for captions and word timings.
 */
async function synthesizeTakeChunks(
  text: string,
  backend: TtsBackend,
  stretch: number,
  take: number | null,
  lexicon: readonly PronunciationEntry[],
  onChunk?: (text: string) => void,
): Promise<{ chunks: PcmChunk[]; reportedScore?: number }> {
  const synthesized: PcmChunk[] = [];
  let reportedScore: number | undefined;
  for (const rawChunk of splitSentencesForTTS(text, backend.maxChars)) {
    const writtenChunk = stripSpokenMarkup(rawChunk);
    const spokenChunk = toSpokenForm(rawChunk, lexicon);
    let spoken: Float32Array;
    if (take !== null && backend.synthesizeTake) {
      const result = await backend.synthesizeTake(spokenChunk, take);
      spoken = result.samples;
      if (typeof result.score === "number") reportedScore = reportedScore === undefined ? result.score : Math.min(reportedScore, result.score);
    } else {
      spoken = await backend.synthesize(spokenChunk);
    }
    if (spoken.length === 0) {
      throw new Error(`TTS backend "${backend.name}" returned no audio for: "${writtenChunk.slice(0, 60)}..."`);
    }
    // Stretch the chunk with its own edge silence still on, so the frames at the first and last word are whole.
    const samples = Math.abs(stretch - 1) < 1e-6 ? spoken : timeStretch(spoken, stretch, PCM_SAMPLE_RATE);
    synthesized.push({ text: writtenChunk, samples });
    onChunk?.(writtenChunk);
  }
  return { chunks: synthesized, ...(reportedScore !== undefined ? { reportedScore } : {}) };
}

/** Default take-choice handler: says on stderr which line had no clean take and why, so a reviewer can listen to it. */
function logDegradedTake(choice: TakeChoice): void {
  if (!choice.degraded) return;
  const chosen = choice.takes[choice.chosenIndex];
  console.error(`[narration] no clean take for "${choice.text.slice(0, 48)}": kept take ${choice.chosenIndex + 1} of ${choice.takes.length} (${chosen.violations.join(", ")})`);
}

/**
 * Synthesize every segment's sentences through the backend, reporting progress as it goes. With a line
 * store, a segment whose fingerprint (its words plus the voice, pace, lexicon and chunk limit) already has a
 * recording is reused and the backend is not called for it.
 */
async function synthesizeSegments(
  segmentTexts: string[],
  backend: TtsBackend,
  stretch: number,
  lexicon: readonly PronunciationEntry[],
  onProgress?: ProduceAudioOptions["onProgress"],
  store?: { pkgDir: string },
  takes?: { selector: TakeSelector; onChoice?: (choice: TakeChoice) => void },
): Promise<{ chunks: PcmChunk[][]; lines?: { recorded: number; reused: number } }> {
  const total = segmentTexts.reduce((sum, text) => sum + splitSentencesForTTS(text, backend.maxChars).length, 0);
  let done = 0;
  const report = (text: string) => {
    done += 1;
    onProgress?.(done, total, text.slice(0, 48));
  };

  if (!store) {
    const out: PcmChunk[][] = [];
    for (const text of segmentTexts) out.push(await synthesizeChunks(text, backend, stretch, lexicon, report));
    return { chunks: out };
  }

  const selector = takes ? effectiveTakeSelector(backend, takes.selector) : undefined;
  const voiceKey = lineVoiceKey(backend, stretch, selector, lexicon);
  const synthesizeOne = async (text: string) => ({ sampleRate: PCM_SAMPLE_RATE, chunks: await synthesizeChunks(text, backend, stretch, lexicon, report) });
  const synthesizeTake: TakeSynthesizer | null = takes
    ? async (text, take) => {
        // Only the first take reports progress: later takes are retries of a line already counted.
        const spoken = await synthesizeTakeChunks(text, backend, stretch, take, lexicon, take === 0 ? report : undefined);
        return { audio: { sampleRate: PCM_SAMPLE_RATE, chunks: spoken.chunks }, reportedScore: spoken.reportedScore };
      }
    : null;
  const result = await synthesizeLines({
    pkgDir: store.pkgDir,
    texts: segmentTexts,
    voiceKey,
    synthesize: takes && selector && synthesizeTake ? withTakes(synthesizeTake, selector, takes.onChoice) : synthesizeOne,
    onLine: (_n, _total, text, reused) => {
      if (reused) for (const chunk of splitSentencesForTTS(text, backend.maxChars)) report(stripSpokenMarkup(chunk));
    },
  });
  return { chunks: result.lines.map((line) => line.audio.chunks), lines: { recorded: result.recorded, reused: result.reused } };
}

/**
 * Merge any segment whose assembled audio falls under the schema's minimum shot duration
 * into its neighbour. Merging joins already-synthesized chunk lists rather than re-running
 * TTS, so the audio is bit-identical and the pass is effectively free.
 */
function mergeShortSegments(
  segmentChunks: PcmChunk[][],
  durations: number[],
): PcmChunk[][] | null {
  const shortIdx = durations.findIndex((d) => d < SCHEMA_MIN_DUR);
  if (shortIdx < 0 || segmentChunks.length < 2) return null;
  const target = shortIdx > 0 ? shortIdx - 1 : 0;
  const merged = segmentChunks.map((c) => c.slice());
  merged[target] = [...merged[target], ...merged[target + 1]];
  merged.splice(target + 1, 1);
  return merged;
}

// Lists every sentence placement of an assembled narration as a flow-check span, in timeline order.
export function narrationSentenceSpans(segments: AssembledSegment[]): SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  segments.forEach((seg, segIdx) => {
    const pieces = seg.chunks && seg.chunks.length > 0
      ? seg.chunks
      : [{ text: seg.text, startSec: seg.startSec, durationSec: seg.durationSec }];
    for (const piece of pieces) {
      spans.push({
        text: piece.text,
        startSec: piece.startSec,
        endSec: piece.startSec + piece.durationSec,
        segmentIndex: segIdx,
        sentenceIndex: spans.length,
      });
    }
  });
  return spans;
}

/** True for a narration delivery failure (cleanup, in-sentence gap or pronunciation) whose message is meant to be shown to the user as is. */
export function isNarrationDeliveryError(err: unknown): err is Error {
  return (
    err instanceof NarrationCleanupError ||
    err instanceof NarrationFlowError ||
    err instanceof PronunciationCheckError ||
    err instanceof PronunciationAsrUnavailableError
  );
}

/** Inputs for the shared last step that cleans, verifies and publishes a staged narration WAV. */
export interface VerifyAndPublishNarrationInput {
  /** Where the narration was written before it is allowed to become the voiceover (removed on any failure). */
  stagedPath: string;
  /** Where the cleaned and verified narration is published. */
  publishPath: string;
  /** The assembled segments the staged audio was built from (written text and exact sentence placements). */
  segments: AssembledSegment[];
  lexicon: readonly PronunciationEntry[];
  cleanup?: NarrationCleanupOptions;
  maxInSentenceGapSec?: number;
  pronunciationTranscriber?: PronunciationTranscriber;
  /** True when the synthesizer carries no speech (the tone placeholder). */
  speechless?: boolean;
  /** The narration language, when it was chosen. */
  language?: string;
}

/**
 * The one last step of narration delivery for the pipeline and the Studio: local voice cleanup, then the standing
 * in-sentence gap check and pronunciation check on the FINAL cleaned audio, then publish. A narration that fails any
 * step is never published and its staged file is removed.
 */
export async function verifyAndPublishNarration(
  input: VerifyAndPublishNarrationInput,
): Promise<{ cleanup: NarrationCleanupReport; flowCheck: NarrationFlowReport; pronunciationCheck: PronunciationCheckReport }> {
  try {
    const cleanup = await applyNarrationCleanup(input.stagedPath, input.cleanup, normalizeNarrationLoudness);

    const finalWav = decodeWav(await fs.readFile(input.stagedPath));
    const flowCheck = checkNarrationFlow(finalWav.samples, finalWav.sampleRate, narrationSentenceSpans(input.segments), {
      maxGapSec: input.maxInSentenceGapSec ?? DEFAULT_MAX_IN_SENTENCE_GAP_SEC,
    });
    if (!flowCheck.passed) throw new NarrationFlowError(flowCheck);

    const pronunciationCheck = await checkNarrationPronunciation(input.segments.map((s) => s.text).join(" "), input.stagedPath, {
      lexicon: input.lexicon,
      transcriber: input.pronunciationTranscriber,
      speechless: input.speechless,
      lines: input.segments,
      language: input.language,
    });
    if (pronunciationCheck.status === "failed") throw new PronunciationCheckError(pronunciationCheck);

    await fs.rename(input.stagedPath, input.publishPath);
    return { cleanup, flowCheck, pronunciationCheck };
  } catch (err) {
    await fs.rm(input.stagedPath, { force: true });
    throw err;
  }
}

/** Writes the timing files that belong beside a voiceover.wav: the captions and the words. Every narration, whoever speaks it, is written through here. */
export function writeNarrationTimings(dir: string, words: WordInfo[]): Pick<ProduceAudioResult, "captionsPath" | "captionsVttContent" | "wordsPath" | "words"> {
  const captionsVttContent = buildCaptionsVtt(words);
  const captionsPath = path.join(dir, "captions.vtt"), wordsPath = path.join(dir, "voiceover_words.json");
  fsSync.writeFileSync(captionsPath, captionsVttContent, "utf-8");
  fsSync.writeFileSync(wordsPath, JSON.stringify({ words }, null, 2), "utf-8");
  return { captionsPath, captionsVttContent, wordsPath, words };
}

/**
 * Makes the owner's recording the narration of a package: voiceover.wav, its word times, captions and narration.json. Throws
 * OwnVoiceLinesError, with nothing written, when a line of the script is not recorded. The Short's narration goes into reel/. `beforeReplacing` runs once it is certain
 * that voiceover.wav will change.
 */
export function publishOwnNarration(pkgDir: string, texts: readonly string[], beforeReplacing: () => void = () => {}, part: OwnVoicePart = "film"): ProduceAudioResult {
  const own = ownNarration(pkgDir, texts, part);
  const dir = part === "short" ? path.join(pkgDir, "reel") : pkgDir;
  fsSync.mkdirSync(dir, { recursive: true });
  const voiceoverPath = path.join(dir, "voiceover.wav");
  const wav = own.wholeTake ? fsSync.readFileSync(path.join(pkgDir, "voice-booth", "takes", own.wholeTake, "master.wav")) : own.wav();
  if (!fsSync.existsSync(voiceoverPath) || !fsSync.readFileSync(voiceoverPath).equals(wav)) {
    beforeReplacing();
    fsSync.writeFileSync(`${voiceoverPath}.own.tmp`, wav);
    fsSync.renameSync(`${voiceoverPath}.own.tmp`, voiceoverPath);
  }
  const result: ProduceAudioResult = {
    segments: own.segments,
    shotDurations: own.shotDurations,
    totalAudioDuration: own.totalSec,
    voiceoverPath,
    ...writeNarrationTimings(dir, own.words),
    ttsBackend: OWN_RECORDING,
    voice: null,
    speed: null,
    pronunciationCheck: {
      status: "passed", method: "the words recognised in the owner's recording, compared line by line", transcript: null, terms: [], failures: [], lines: own.lines,
    },
  };
  fsSync.writeFileSync(path.join(dir, "narration.json"), JSON.stringify(result, null, 2), "utf8");
  return result;
}

/** The narration of a film, or of its Short, that the owner recorded, for these lines; null when another voice speaks it. It never lets another voice take over. */
export async function keptOwnNarration(pkgDir: string, texts: readonly string[], part: OwnVoicePart = "film"): Promise<ProduceAudioResult | null> {
  // A Short is spoken by whoever speaks its film, unless the owner recorded it separately.
  const state = ownVoiceState(pkgDir, part) ?? (part === "short" ? ownVoiceState(pkgDir) : null);
  if (!state) return null;
  if (state.state === "untimed") {
    const heard = await wordsOfTake(path.join(pkgDir, "voice-booth", "takes", state.takeId)).catch((err: unknown) => { throw new Error(untimedOwnVoice(err instanceof Error ? err.message : String(err))); });
    if (!heard) throw new Error(untimedOwnVoice("no speech recognizer (whisper-cli with a model) was found on this computer"));
    const { refused } = await learnTake({ pkgDir, takeId: state.takeId, texts, words: heard.words, hearAgain: hearWithBooth() });
    const missing = linesToRecord(pkgDir, texts);
    if (missing.length > 0) throw new OwnVoiceLinesError(missing.map((entry) => refused.find(({ line }) => line === entry.line) ?? entry), part);
  }
  return publishOwnNarration(pkgDir, texts, undefined, part);
}

// Says that the owner's recording stays although the film cannot be timed to it.
function untimedOwnVoice(reason: string): string {
  return `This film is spoken by your own recording, but its words could not be timed: ${reason}. Your recording was kept and no other voice was used.`;
}

/**
 * Audio-first synthesis: script in, narration track plus the exact timing spine out.
 *
 * A package whose voice is the owner's own recording keeps it: nothing is synthesized, and a line it does not say stops the run.
 *
 * Each narration line is cached under voiceover_lines/ by content fingerprint (backend/voiceLines.ts),
 * so only changed lines are re-recorded.
 *
 * The returned shot durations are boundary-to-boundary, so shot i starts at exactly the sample
 * where segment i's speech starts and the inter-segment gap lands at the tail of shot i rather
 * than pushing shot i+1's visuals late. Their sum equals the audio duration exactly.
 */
export async function produceAudioPipeline(
  script: string | string[],
  outDir: string,
  options?: ProduceAudioOptions,
): Promise<ProduceAudioResult> {
  const intakeSource = options?.intakeSource ?? (Array.isArray(script) ? script.join("\n") : script);
  assertScriptReadyForSynthesis(intakeSource, options?.onIntakeNotice);
  const segmentTexts = splitScriptIntoSegments(script);
  const gapMs = options?.gapMs ?? DEFAULT_ASSEMBLE_OPTIONS.segmentGapMs;
  const chapterGapMs = options?.chapterGapMs ?? DEFAULT_ASSEMBLE_OPTIONS.chapterGapMs;
  const chunkGapMs = options?.chunkGapMs ?? DEFAULT_ASSEMBLE_OPTIONS.chunkGapMs;

  let chapterStarts: boolean[] | undefined;
  if (options?.isChapterStart) {
    chapterStarts = [...options.isChapterStart];
  } else if (typeof script === "string" && hasScreenplayTags(script)) {
    chapterStarts = detectChapterStartsFromScript(script);
  }

  await fs.mkdir(outDir, { recursive: true });

  const own = await keptOwnNarration(outDir, segmentTexts);
  if (own) {
    console.error(`[narration] keeping the owner's recording (${own.totalAudioDuration.toFixed(2)} s, ${own.segments.length} segment(s))`);
    return own;
  }

  const backend =
    options?.ttsBackendInstance ??
    (await createTtsBackend({
      backend: options?.backend,
      voice: options?.voice,
      speed: options?.speed,
      language: options?.language,
    }));
  let stretch: number;
  try {
    stretch = lineStretchFor(backend, options?.narrationRate);
  } catch (err) {
    await backend.close?.();
    throw err;
  }
  console.error(`[narration] synthesizing ${segmentTexts.length} segment(s) with ${backend.name}${stretch !== 1 ? ` at ${stretch}x (pitch-preserving stretch)` : ""}`);

  const lexicon = mergePronunciationLexicon(options?.pronunciationLexicon);
  const compactInternalPauses = options?.compactInternalPauses ?? DEFAULT_ASSEMBLE_OPTIONS.compactInternalPauses;
  const maxInSentenceGapSec = options?.maxInSentenceGapSec ?? DEFAULT_MAX_IN_SENTENCE_GAP_SEC;

  let segmentChunks: PcmChunk[][];
  let lineCounts: { recorded: number; reused: number } | undefined;
  try {
    const synthesized = await synthesizeSegments(
      segmentTexts,
      backend,
      stretch,
      lexicon,
      options?.onProgress,
      { pkgDir: outDir },
      options?.takeSelector ? { selector: options.takeSelector, onChoice: options.onTakeChoice ?? logDegradedTake } : undefined,
    );
    segmentChunks = synthesized.chunks;
    lineCounts = synthesized.lines;
    if (lineCounts) console.error(`[narration] ${lineCounts.recorded} line(s) recorded, ${lineCounts.reused} reused`);
  } finally {
    await backend.close?.();
  }

  const assembleOptions = {
    ...DEFAULT_ASSEMBLE_OPTIONS,
    sampleRate: PCM_SAMPLE_RATE,
    segmentGapMs: gapMs,
    chapterGapMs,
    isChapterStart: chapterStarts,
    chunkGapMs,
    compactInternalPauses,
  };

  let assembled = assembleSegments(segmentChunks, assembleOptions);
  for (;;) {
    const shortIdx = assembled.segments.findIndex((s) => s.durationSec < SCHEMA_MIN_DUR);
    if (shortIdx < 0 || segmentChunks.length < 2) break;
    const target = shortIdx > 0 ? shortIdx - 1 : 0;
    const merged = mergeShortSegments(segmentChunks, assembled.segments.map((s) => s.durationSec));
    if (!merged) break;
    console.error(`[narration] a segment fell under ${SCHEMA_MIN_DUR}s; merging it into its neighbour`);
    segmentChunks = merged;
    if (chapterStarts && chapterStarts.length > target + 1) {
      chapterStarts.splice(target + 1, 1);
      assembleOptions.isChapterStart = chapterStarts;
    }
    assembled = assembleSegments(segmentChunks, assembleOptions);
  }

  const normalized = normalizePeak(assembled.samples);

  const voiceoverPath = path.join(outDir, "voiceover.wav");
  const stagedPath = path.join(outDir, "voiceover.pending.wav");
  const normalizedStagedPath = `${stagedPath}.loudnorm.wav`;
  try {
    await fs.writeFile(stagedPath, encodeWav(normalized, assembled.sampleRate));
    normalizeNarrationLoudness(stagedPath, normalizedStagedPath);
    await fs.rename(normalizedStagedPath, stagedPath);
  } catch (err) {
    await fs.rm(stagedPath, { force: true });
    throw err;
  } finally {
    await fs.rm(normalizedStagedPath, { force: true });
  }

  // Last audio processing step: local voice cleanup on the generated narration only (never reference recordings; no
  // plain-and-cleaned pair), then the standing flow and pronunciation checks on the FINAL cleaned audio, then publish.
  const { cleanup, flowCheck, pronunciationCheck } = await verifyAndPublishNarration({
    stagedPath,
    publishPath: voiceoverPath,
    segments: assembled.segments,
    lexicon,
    cleanup: options?.cleanup,
    maxInSentenceGapSec,
    pronunciationTranscriber: options?.pronunciationTranscriber,
    speechless: backend.name === "tone",
    language: options?.language,
  });

  // Shot durations run boundary to boundary so every shot starts exactly where its narration
  // does, and the final shot absorbs the tail. Summing them reproduces the audio length exactly.
  const shotDurations = deriveShotDurations(assembled.segments, assembled.totalSec);
  const { words: absoluteWords, segments } = narrationWordTimings(assembled.segments);

  return {
    segments,
    shotDurations,
    totalAudioDuration: assembled.totalSec,
    voiceoverPath,
    ...writeNarrationTimings(outDir, absoluteWords),
    ttsBackend: backend.name,
    voice: backend.voice ?? null,
    speed: backend.speed ?? null,
    ...(stretch !== 1 ? { timeStretch: stretch } : {}),
    ...(lineCounts ? { lines: lineCounts } : {}),
    cleanup,
    flowCheck,
    pronunciationCheck,
  };
}

/**
 * Builds readable WebVTT cues from absolute word timings.
 *
 * Cues break on sentence punctuation or after seven words, whichever comes first, so a cue is
 * a phrase a viewer can read rather than a whole ten-second paragraph pinned to the screen.
 */
export function buildCaptionsVtt(words: WordInfo[]): string {
  const lines = ["WEBVTT", ""];
  let chunk: WordInfo[] = [];

  const flush = () => {
    if (chunk.length === 0) return;
    lines.push(`${formatTime(chunk[0].start)} --> ${formatTime(chunk[chunk.length - 1].end)}`);
    lines.push(chunk.map((w) => w.punctuated_word || w.word).join(" "));
    lines.push("");
    chunk = [];
  };

  for (const word of words) {
    chunk.push(word);
    const text = word.punctuated_word || word.word;
    if (/[.!?]["')\]]?$/.test(text) || chunk.length >= 7) flush();
  }
  flush();

  return lines.join("\n");
}

import { buildBriefFromSegmentFallback } from "./ideation/segmentSync";
import { generateRelationshipAwareCanvas, type ConceptEntity } from "./ideation/graphLayout";
import { getVideosDir } from "./videoPackageLoader";
import { execFileSyncBounded } from "./proc";

export { buildAtempoFilter };

/**
 * The part of a narration result a film is built from: the spoken segments and their
 * durations. Narrowed from ProduceAudioResult so callers (and tests) can construct a film
 * from a timing spine without also having to produce a wav on disk.
 */
export type FilmTimingSpine = Pick<
  ProduceAudioResult,
  "segments" | "shotDurations" | "totalAudioDuration"
>;

/** Construct a valid Film schema object from produce result. */
export function buildFilmFromAudioResult(
  title: string,
  audioResult: FilmTimingSpine,
  options?: {
    music?: { src: string; volume?: number; duckUnderVoiceover?: boolean };
    sfx?: Array<{ timeSec: number; src: string; volume?: number }>;
  },
): Film {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "produced-film";

  const numShots = audioResult.segments.length;
  // Create 2-6 concept entities reflecting screenplay structure
  const conceptEntities: ConceptEntity[] = audioResult.segments.slice(0, Math.min(8, Math.max(3, numShots))).map((seg, i) => {
    const words = seg.text.replace(/[^\p{L}\p{N}\p{M}\s-]/gu, "").split(/\s+/).filter(Boolean);
    const label = words.slice(0, 3).join(" ") || `Concept ${i + 1}`;
    const sub = words.slice(3, 7).join(" ");
    const isContrast = seg.text.toLowerCase().includes("contrast") || seg.text.toLowerCase().includes("versus") || seg.text.toLowerCase().includes("however");
    return {
      id: `concept-${i + 1}`,
      label: label.charAt(0).toUpperCase() + label.slice(1),
      sub: sub ? sub.charAt(0).toUpperCase() + sub.slice(1) : undefined,
      chapterIndex: Math.floor((i * 3) / numShots),
      relationship: isContrast ? ("contrast" as const) : ("sequential" as const),
      relatedTo: i > 0 ? `concept-${i}` : undefined,
    };
  });

  const { nodes, edges } = generateRelationshipAwareCanvas(conceptEntities);
  const chapters = Array.from(new Set(conceptEntities.map((c) => `chapter-${(c.chapterIndex ?? 0) + 1}`)));

  // Shot lengths on the millisecond grid of the narration's own offsets, so rounding never accumulates behind its words.
  const gridDurations = shotDurationsOnMillisecondGrid(audioResult.segments.map((seg) => seg.startOffset), audioResult.shotDurations);

  // Create shots with segment-scoped visual brief mapping
  const shots = audioResult.segments.map((seg, i) => {
    const chIndex = Math.floor((i * chapters.length) / numShots);
    const chName = chapters[chIndex] || "chapter-1";
    const isChapterStart = i === 0 || Math.floor(((i - 1) * chapters.length) / numShots) !== chIndex;
    const targetNodeId = nodes[Math.min(i, nodes.length - 1)].id;
    const brief = buildBriefFromSegmentFallback(seg.text, `shot-${i + 1}`);

    return {
      id: `shot-${i + 1}`,
      ch: chName,
      dur: gridDurations[i],
      stage: "frame" as const,
      look: targetNodeId,
      move: isChapterStart ? ("cut" as const) : ("pan" as const),
      scriptText: seg.text,
      visualDirection: brief.visualDirection,
      blocks: brief.blocks,
    };
  });

  const filmRaw = {
    id: slug,
    title,
    fps: 30 as const,
    chapters,
    canvas: { nodes, edges },
    shots,
    voiceover: { src: "voiceover.wav", volume: 1, durationSec: audioResult.totalAudioDuration },
    captions: "bottom",
    ...(options?.music ? { music: options.music } : {}),
    ...(options?.sfx ? { sfx: options.sfx } : {}),
  };

  return parseFilm(filmRaw);
}

/** Result of pitch-corrected WSOLA time-stretching for an audio track. */
export interface RetimedAudioResult {
  filePath: string;
  durationSec: number;
}

/**
 * Repo root, resolved from this module's own location rather than `process.cwd()`. The editor's
 * dev server is launched with `cd editor && npm run dev`, so its cwd is `editor/`, not the repo
 * root the pipeline CLI and tests run from; a cwd-only lookup silently failed to find any footage
 * asset (audio peaks, transcription) whenever the source was resolved from inside the editor.
 */
const REPO_ROOT = repositoryRoot;

/** Resolve an audio source URL or file reference to an absolute path on disk. */
export function resolveAudioSourcePath(src: string): string {
  const cleanSrc = src.split("?")[0].split("#")[0];
  const bases = [callerWorkingDirectory(), REPO_ROOT];
  const candidates = [path.resolve(cleanSrc)];
  for (const base of bases) {
    candidates.push(
      path.resolve(base, cleanSrc.replace(/^\//, "")),
      path.resolve(base, "public", cleanSrc.replace(/^\//, "")),
      path.resolve(base, "videos", cleanSrc.replace(/^\/?videos\/?/, "")),
      path.resolve(getVideosDir(), cleanSrc.replace(/^\/?videos\/?/, "")),
      path.resolve(base, ".tmp_audio", cleanSrc.replace(/^\/?(\.tmp_audio|api\/audio)\/?/, "")),
    );
  }
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  throw new Error(`Audio source file not found: ${src}`);
}

/** Synchronously retimes an audio file using FFmpeg WSOLA-based atempo filter and caches the result. */
export function retimeAudioSync(
  src: string,
  speed: number,
  options?: { cacheDir?: string; outPath?: string }
): RetimedAudioResult {
  if (speed <= 0 || !Number.isFinite(speed)) {
    throw new Error(`Invalid speed: ${speed}`);
  }

  const resolved = resolveAudioSourcePath(src);
  const cacheDir = options?.cacheDir || path.resolve(callerWorkingDirectory(), ".tmp_audio");
  if (!fsSync.existsSync(cacheDir)) {
    fsSync.mkdirSync(cacheDir, { recursive: true });
  }

  // If 1.0x speed, measure original duration and return original file
  if (Math.abs(speed - 1.0) < 0.001) {
    let dur = 0;
    try {
      const buf = fsSync.readFileSync(resolved);
      const dec = decodeWav(buf);
      dur = Number((dec.samples.length / dec.sampleRate).toFixed(3));
    } catch {
      dur = 0;
    }
    return { filePath: resolved, durationSec: dur };
  }

  const outFilename = getRetimedAudioFilename(src, speed);
  const outPath = options?.outPath || path.join(cacheDir, outFilename);

  // Return cached result if already rendered and valid
  if (fsSync.existsSync(outPath) && fsSync.statSync(outPath).size > 44) {
    let dur = 0;
    try {
      const buf = fsSync.readFileSync(outPath);
      const dec = decodeWav(buf);
      dur = Number((dec.samples.length / dec.sampleRate).toFixed(3));
    } catch {
      dur = 0;
    }
    return { filePath: outPath, durationSec: dur };
  }

  const filter = buildAtempoFilter(speed);
  execFileSyncBounded("ffmpeg", ["-y", "-i", resolved, "-filter:a", filter, "-vn", "-c:a", "pcm_s16le", outPath], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  let durationSec = 0;
  try {
    const buf = fsSync.readFileSync(outPath);
    const decoded = decodeWav(buf);
    durationSec = Number((decoded.samples.length / decoded.sampleRate).toFixed(3));
  } catch {
    const durOutput = execFileSyncBounded("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      outPath,
    ])
      .toString()
      .trim();
    durationSec = Number(parseFloat(durOutput).toFixed(3));
  }

  return { filePath: outPath, durationSec };
}

/** Pre-renders all retimed audio tracks in a film (the voiceover, timeline clips and the sound of sped up or slowed imported video clips) so either renderer can read them statically; `cacheDir` writes them to that folder instead of the working directory's `.tmp_audio`. */
export function ensureRetimedAudio(film: Film, options: { cacheDir?: string } = {}): void {
  if (film.voiceover?.src && film.voiceover.speed && Math.abs(film.voiceover.speed - 1.0) > 0.001) {
    try {
      retimeAudioSync(film.voiceover.src, film.voiceover.speed, options);
    } catch {
      // Best-effort pre-render
    }
  }
  if (film.audioClips) {
    for (const clip of film.audioClips) {
      if (clip.src && clip.speed && Math.abs(clip.speed - 1.0) > 0.001) {
        try {
          retimeAudioSync(clip.src, clip.speed, options);
        } catch {
          // Best-effort pre-render
        }
      }
    }
  }
  // The native mixer plays an imported clip's own sound track at its speed from this copy (backend/renderIr/emitClipLanes.ts).
  for (const clip of film.videoClips ?? []) {
    if (clip.src && !clip.muted && clip.speed && Math.abs(clip.speed - 1.0) > 0.001) {
      try {
        retimeAudioSync(clip.src, clip.speed, options);
      } catch {
        // Best-effort pre-render: a clip with no sound track has nothing to retime
      }
    }
  }
}

