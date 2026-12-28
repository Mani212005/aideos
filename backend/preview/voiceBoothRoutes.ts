/**
 * File Description: Studio HTTP route handlers for the Guided Voice Booth (/api/voice-booth/split, /lines, /follow, /progress, /process, /clean-narration, /said, /attach, /audio/:filmId/:takeId/:file). /said tells before the attach which lines the owner said in other words. /follow hears a few seconds of speech on this machine for the teleprompter and keeps nothing. Recording a take only writes under voice-booth/takes/<takeId>/ and never touches a film's narration; /attach is the one explicit action that makes a take the film's narration. Every take is cleaned by the shared voice cleanup (autoTrim with Studio Polish): room tone over digital gaps, lowered breaths, crossfaded cuts and the best local denoise engine, and the report says only what really ran.
 * Inputs and outputs: HTTP requests with script text, base64 audio takes, a film narration to clean or a take to attach -> cue-tagged teleprompter decks, per-take raw/master WAV files with loudness, trim, cleanup and measured before/after metrics, and an attach result (kept earlier narration, saved, kept or out-of-date word timings). A cleaned take is recognised in the background (takeWords.ts), so /attach finds its words ready and never blocks the server.
 * Used by: backend/server/studioServer.ts, backend/server/routes/voiceover.ts and backend/voiceBoothRoutes.test.ts.
 */

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { publishOwnNarration, splitScriptIntoSegments, writeNarrationTimings } from "../audio";
import { buildDesign } from "../designSpec/build";
import { assertFilmTakes, giveVoice, VoiceNotUsedError, type NarrationSpine } from "../filmRetime";
import { describeLines, hearWithBooth, learnTake, linesToRecord, moveOwnLinesTo, ownNarration, ownVoiceState, type LineToRecord, type SaidLine } from "../ownVoice";
import type { SegmentAudioInfo } from "../pcm";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { readScriptText, writeScriptWithLog } from "../narrationLog";
import { buildFilmPartsFromScript, isDesigned, plainTextToTaggedScript, withBuiltScenes } from "../scriptIntake";
import { scriptSaying } from "../storyScript";
import type { Film } from "../../src/dl/schema";
import { sameBytes } from "../audio/voiceBooth/attachedTake";
import { falseStarts } from "../audio/voiceBooth/falseStarts";
import { cliChild, probeAudioDurationSecAsync, runAsync, type BoothChild } from "../audio/voiceBooth/childRun";
import { followVoiceStatus, getReadyToFollow, hearVoice, stopFollowing } from "../audio/voiceBooth/followVoice";
import { recordedTakes } from "../audio/voiceBooth/recordedTakes";
import { recogniseInBackground, setRecognitionAside, wordsOfTake } from "../audio/voiceBooth/takeWords";
import { CLEANUP_STEPS, type CleanupStep, type TrimReport } from "../audio/voiceBooth/trimPlan";
import type { CleanlinessMetrics } from "../audio/voiceBooth/voiceContinuity";
import { isSafeId, readJsonBody, resolveInside, safeDecodeURIComponent } from "../studioRequest";
import type { TranscribedWord } from "../transcribe";
import { RespeakError } from "../filmRespeak";
import { respeakFromRecording } from "../spokenLine";
import { awaitedLine } from "../studioChat/chat";
import { teamRunner } from "../team/studioTeam";
import { resolvePackageDir } from "../videoPackageLoader";
import { holdVoice } from "../voiceVersions";
import { splitScriptIntoDecks } from "../audio/voiceBooth/teleprompterDecks";
import { sha256File } from "../sha256";

/** Shared Studio route helper callbacks injected from editor/vite.config.ts. */
export interface VoiceBoothRouteDeps {
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string, contentType: string) => void;
  /** Replaces the local recogniser child; tests inject a stand-in. */
  recogniser?: BoothChild;
}

/** What the shared voice cleanup really did to one take; every field is taken from what ran, never from what was asked for. */
export interface VoiceBoothCleanup {
  /** Denoise and tone engine that ran: the local neural enhancer, or the FFmpeg adaptive chain. */
  denoise: "neural" | "ffmpeg";
  /** Device the neural enhancer ran on, when it ran. */
  neuralDevice?: "mps" | "cpu";
  /** Cleanup strength the FFmpeg chain applied, chosen from the room measured on the uncut take and the Booth room switch. */
  ffmpegStrength?: "quiet" | "moderate" | "noisy-room";
  /** Why the neural enhancer did not run on this machine. */
  neuralSkipped?: string;
  /** A new alignment, saved word timings, or pauses only. */
  alignment: "whisper-cli" | "supplied" | "none";
  /** Why whisper-cli did not run on this machine. */
  alignmentSkipped?: string;
  /** Cuts made in the take; each one is crossfaded. */
  cuts: number;
  /** Longest crossfade used at a cut, in milliseconds (0 when there was no cut). */
  crossfadeMs: number;
  /** Fillers and restarts removed (whisper-cli only). */
  removedFillers: number;
  removedRetakes: number;
  retakeCuts?: TrimReport["retakeCuts"];
  breathsLowered: number;
  maxBreathReductionDb: number;
  /** Digital-silence gaps filled with the take's own room tone. */
  digitalGapsFilled: number;
  roomToneFilledSec: number;
  /** True when no cut was made, so the master keeps the source timing exactly. */
  keptTiming: boolean;
  /** Plain sentences, one per step, saying what ran and what did not. */
  steps: string[];
}

/** Processed audio metrics returned after Voice Booth cleanup. */
export interface VoiceBoothProcessMetrics {
  rawDurationSec: number;
  masterDurationSec: number;
  trimmedSec: number;
  roomNoiseMode: "quiet" | "busy";
  /** "whisper" only when whisper-cli really aligned the take; "silence" when cuts came from pauses alone. */
  autoTrimMode: "whisper" | "silence" | "supplied";
  integratedLufs: number;
  truePeakDbtp: number;
  cleanup: VoiceBoothCleanup;
  /** Measured noise floor, breath level and cut discontinuity of the raw take and of the master. */
  measured: { raw: CleanlinessMetrics; master: CleanlinessMetrics };
}

/** Response payload returned by POST /api/voice-booth/process and /clean-narration: the take lives under its own name and the film is untouched. */
export interface VoiceBoothProcessResult {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  /** Where the raw audio came from: a recording or upload, or a copy of the film's current narration. */
  source: "recording" | "film-narration";
  rawUrl: string;
  masterUrl: string;
  metrics: VoiceBoothProcessMetrics;
}

/** What attaching did to the timing: "retimed" timed the whole film to the recording; "saved" only wrote word timings and captions.vtt, because the recording does not say the film's script; "kept" changed nothing because the timing did not change; "out-of-date" could not hear the words; "waiting" keeps the film's voice until every line is recorded. */
export interface VoiceBoothCaptionStatus {
  status: "retimed" | "saved" | "kept" | "out-of-date" | "waiting";
  wordCount?: number;
  /** Plain-language account of what happened to the timings and what the film still needs. */
  message: string;
}

/** Response payload returned by POST /api/voice-booth/attach. */
export interface VoiceBoothAttachResult {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  /** Film-relative path the take was attached as (voiceover.wav or reel/voiceover.wav). */
  attachedPath: string;
  /** True when the film already carried exactly this audio, so nothing was replaced. */
  alreadyAttached: boolean;
  /** Film-relative folder holding the narration this attach replaced, or null when the film had none. */
  keptPreviousPath: string | null;
  captions: VoiceBoothCaptionStatus;
  /** Lines of the script that still need the owner's recording; the film keeps its voice until they are there. */
  linesToRecord?: LineToRecord[];
  /** Lines the owner said in other words; the script says them that way now. */
  said?: SaidLine[];
  /** Set when the team had waited for this recording and works on. */
  teamGoesOn?: true;
}

/** Aligns a WAV to word timings; undefined means no local recognizer is available. Injected by tests. */
export type VoiceBoothAligner = (wavPath: string, durationSec: number) => TranscribedWord[] | undefined | Promise<TranscribedWord[] | undefined>;

const MAX_AUDIO_JSON_BYTES = 48 * 1024 * 1024;
/** Room for about 15 s of 16 kHz speech as base64; the teleprompter sends about 4 s. */
const MAX_FOLLOW_JSON_BYTES = 640 * 1024;
/** Take folder names: kind, UTC second, and a random suffix so two takes in one second never collide. */
const TAKE_ID = /^(long|short)-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const TAKE_FILES = new Set(["raw.wav", "master.wav"]);
/** Flat file names written by earlier Booth versions; still served so old sessions keep playing. */
const LEGACY_AUDIO_FILES = new Set([
  "long-raw.wav",
  "long-master.wav",
  "short-raw.wav",
  "short-master.wav",
]);

/** Longest a child cleanup may run: whisper-cli (up to 10 min) plus the neural enhancer (up to 30 min) plus the FFmpeg passes. */
export const VOICE_CLEANUP_TIMEOUT_MS = 45 * 60_000;

// Measures integrated LUFS and true peak dBTP of a WAV file with the FFmpeg loudnorm analysis pass, without blocking the event loop.
async function measureAudioLoudness(wavPath: string): Promise<{ integratedLufs: number; truePeakDbtp: number }> {
  const res = await new Promise<string>((resolve) => {
    const child = spawn("ffmpeg", ["-v", "info", "-i", wavPath, "-af", "loudnorm=I=-16:TP=-1.5:LRA=9:print_format=json", "-f", "null", "-"],
      { stdio: ["ignore", "ignore", "pipe"] });
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", () => { clearTimeout(timer); resolve(""); });
    child.on("close", () => { clearTimeout(timer); resolve(Buffer.concat(err).toString("utf8")); });
  });
  const match = /\{[\s\S]*"input_i"\s*:\s*"([^"]+)"[\s\S]*"input_tp"\s*:\s*"([^"]+)"[\s\S]*\}/.exec(res);
  const integratedLufs = match ? Number.parseFloat(match[1]) : -16;
  const truePeakDbtp = match ? Number.parseFloat(match[2]) : -1.5;
  return {
    integratedLufs: Number.isFinite(integratedLufs) ? Number(integratedLufs.toFixed(1)) : -16,
    truePeakDbtp: Number.isFinite(truePeakDbtp) ? Number(truePeakDbtp.toFixed(1)) : -1.5,
  };
}

// Describes in plain sentences what the cleanup really ran, including what is missing on this machine.
function cleanupSteps(report: TrimReport): string[] {
  const steps: string[] = [];
  const continuity = report.continuity;
  if (continuity) {
    if (continuity.digitalGapsFilled > 0) {
      steps.push(`Filled ${continuity.digitalGapsFilled} digital-silence gap(s) (${continuity.roomToneFilledSec.toFixed(2)} s) with room tone from this take.`);
    } else if (continuity.roomToneAvailableSec === 0) {
      steps.push("Found digital-silence gaps but no room tone in this take to fill them with; they were left as they were.");
    }
    steps.push(continuity.breathsLowered > 0
      ? `Lowered ${continuity.breathsLowered} breath(s) by up to ${continuity.maxBreathReductionDb.toFixed(1)} dB; nothing was boosted.`
      : "No breaths needed lowering; nothing was boosted.");
  }
  if (report.hushedPauses) {
    steps.push(`Turned ${report.hushedPauses.count} pause(s) between phrases down to room level (breaths, rustles and clicks by up to ${report.hushedPauses.maxReductionDb.toFixed(1)} dB).`);
  }
  const cuts = Math.max(0, report.keptSegments.length - 1);
  if (report.keptTiming) steps.push("Made no cuts, so the timing matches the source exactly.");
  else if (cuts > 0) {
    const fadeMs = Math.round(Math.max(...report.keptSegments.map((segment) => segment.crossfadeSec)) * 1000);
    steps.push(`Shortened pauses with ${cuts} cut(s), each crossfaded (up to ${fadeMs} ms), keeping the take's own room tone in every pause.`);
  } else if (!report.removedRetakes && !report.removedFillers) steps.push("Made no cuts: there were no long pauses to shorten.");
  if (report.keptTiming) {
    steps.push("Word alignment was not needed: nothing was cut.");
  } else if (report.transcriptSource === "supplied") {
    steps.push(`Used the original word timings. Removed ${report.removedFillers} filler(s) and ${report.removedRetakes} restart(s).`);
  } else if (report.transcriptSource === "whisper-cli") {
    steps.push(`Aligned words with whisper-cli; removed ${report.removedFillers} filler(s) and ${report.removedRetakes} restart(s).`);
  } else {
    steps.push(`Did not align words (${report.whisperSkipped ?? "whisper-cli was not used"}); cuts came from pauses only and no fillers or restarts were removed.`);
  }
  if (report.polishBackend === "mps" || report.polishBackend === "cpu") {
    steps.push(`Cleaned room noise and echo from the voice with the local neural enhancer (${report.polishBackend}).`);
  } else if (report.polishBackend === "ffmpeg") {
    steps.push(`Denoised with the FFmpeg chain at ${report.polishStrength ?? "measured"} strength, chosen from the room measured on the uncut take${report.neuralSkipped ? `; the neural enhancer did not run because ${report.neuralSkipped}` : ""}.`);
  }
  if (report.tone) {
    const moves = Object.entries(report.tone.gainsDb).filter(([, gain]) => Math.abs(gain) >= 0.3)
      .map(([name, gain]) => `${name} ${gain > 0 ? "+" : ""}${gain.toFixed(1)} dB`);
    steps.push(`Matched the voice to a clear, warm narration tone (${moves.join(", ") || "it already matched"}) and softened "s" sounds by up to ${report.tone.deEssDb.toFixed(1)} dB.`);
    steps.push("Evened out loud words with light downward compression.");
  }
  steps.push("Mastered at constant gain with a true-peak limiter; no compressor makeup gain lifts quiet sounds.");
  return steps;
}

// Builds the truthful cleanup record from the shared cleanup report.
function cleanupRecord(report: TrimReport): VoiceBoothCleanup {
  const neural = report.polishBackend === "mps" || report.polishBackend === "cpu";
  const cuts = Math.max(0, report.keptSegments.length - 1);
  return {
    denoise: neural ? "neural" : "ffmpeg",
    ...(neural ? { neuralDevice: report.polishBackend as "mps" | "cpu" } : {}),
    ...(report.polishStrength ? { ffmpegStrength: report.polishStrength } : {}),
    ...(report.neuralSkipped ? { neuralSkipped: report.neuralSkipped } : {}),
    alignment: report.transcriptSource === "supplied" ? "supplied" : report.transcriptSource === "whisper-cli" ? "whisper-cli" : "none",
    ...(report.whisperSkipped ? { alignmentSkipped: report.whisperSkipped } : {}),
    cuts,
    crossfadeMs: cuts ? Math.round(Math.max(...report.keptSegments.map((segment) => segment.crossfadeSec)) * 1000) : 0,
    removedFillers: report.removedFillers,
    removedRetakes: report.removedRetakes,
    retakeCuts: report.retakeCuts,
    breathsLowered: report.continuity?.breathsLowered ?? 0,
    maxBreathReductionDb: report.continuity?.maxBreathReductionDb ?? 0,
    digitalGapsFilled: report.continuity?.digitalGapsFilled ?? 0,
    roomToneFilledSec: report.continuity?.roomToneFilledSec ?? 0,
    keptTiming: report.keptTiming === true,
    steps: cleanupSteps(report),
  };
}

/** What the child cleanup prints: the shared cleanup report and the measured raw take and master. */
interface BoothChildResult {
  report: TrimReport;
  measured: { raw: CleanlinessMetrics; master: CleanlinessMetrics };
}

/** What the clean-up that runs for a film does now. */
const cleaningNow = new Map<string, CleanupStep>();

// Runs the shared Booth cleanup for one take in a child process (voice-clean --booth-room), so the Studio never blocks on whisper-cli, the neural enhancer or the sample scans; raw.wav is only read. Writes take.json.
async function cleanTake(opts: {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  takeDir: string;
  source: "recording" | "film-narration";
  roomNoiseMode: "quiet" | "busy";
  useWhisper: boolean;
  keepTiming: boolean;
  child?: BoothChild;
  extra?: Record<string, unknown>;
}): Promise<VoiceBoothProcessResult> {
  const rawWavPath = path.join(opts.takeDir, "raw.wav");
  const masterWavPath = path.join(opts.takeDir, "master.wav");
  const child = opts.child ?? cliChild("voice-clean", VOICE_CLEANUP_TIMEOUT_MS);
  const edits = path.join(opts.takeDir, "edits.json");
  const args = [...child.prefixArgs, rawWavPath, "--out", masterWavPath, "--booth-room", opts.roomNoiseMode,
    ...(fs.existsSync(edits) ? ["--booth-edits", edits] : []),
    ...(opts.useWhisper ? [] : ["--no-whisper"]), ...(opts.keepTiming ? ["--keep-timing"] : [])];
  let result: BoothChildResult;
  try {
    const stdout = await runAsync(child.program, args, {
      timeoutMs: child.timeoutMs,
      onOutput: (text) => {
        const step = [...CLEANUP_STEPS].reverse().find((one) => text.includes(`step ${one}\n`));
        if (step) cleaningNow.set(opts.filmId, step);
      },
    }, "Voice cleanup");
    const json = stdout.slice(stdout.indexOf("{"));
    result = JSON.parse(json) as BoothChildResult;
    if (!result?.report || !result.measured || !fs.existsSync(masterWavPath)) throw new Error("Voice cleanup finished without a master take or its report.");
  } catch (err) {
    fs.rmSync(masterWavPath, { force: true });
    throw new Error(err instanceof SyntaxError ? "Voice cleanup printed an unreadable report." : err instanceof Error ? err.message : String(err));
  } finally {
    cleaningNow.delete(opts.filmId);
  }

  const report = result.report;
  const rawDurationSec = await probeAudioDurationSecAsync(rawWavPath);
  const masterDurationSec = await probeAudioDurationSecAsync(masterWavPath);
  const loudness = await measureAudioLoudness(masterWavPath);
  const metrics: VoiceBoothProcessMetrics = {
    rawDurationSec,
    masterDurationSec,
    trimmedSec: Number(Math.max(0, rawDurationSec - masterDurationSec).toFixed(2)),
    roomNoiseMode: opts.roomNoiseMode,
    autoTrimMode: report.transcriptSource === "supplied" ? "supplied" : report.transcriptSource === "whisper-cli" ? "whisper" : "silence",
    integratedLufs: loudness.integratedLufs,
    truePeakDbtp: loudness.truePeakDbtp,
    cleanup: cleanupRecord(report),
    measured: result.measured,
  };
  await fs.promises.writeFile(
    path.join(opts.takeDir, "take.json"),
    JSON.stringify({
      takeId: opts.takeId, takeKind: opts.takeKind, filmId: opts.filmId, source: opts.source,
      createdAt: new Date().toISOString(), ...opts.extra, metrics,
    }, null, 2),
  );

  const base = `/api/voice-booth/audio/${encodeURIComponent(opts.filmId)}/${opts.takeId}`;
  return {
    filmId: opts.filmId,
    takeId: opts.takeId,
    takeKind: opts.takeKind,
    source: opts.source,
    rawUrl: `${base}/raw.wav`,
    masterUrl: `${base}/master.wav`,
    metrics,
  };
}

// Rebuild from the original WAV and the same word timings, leaving both earlier versions available.
async function restoreRestart(filmId: string, takeKind: "long" | "short", takeId: string, start: number): Promise<VoiceBoothProcessResult> {
  const root = path.join(resolvePackageDir(filmId), "voice-booth", "takes");
  const source = path.join(root, takeId);
  const take: VoiceBoothProcessResult = JSON.parse(await fs.promises.readFile(path.join(source, "take.json"), "utf8"));
  if (take.takeKind !== takeKind || take.source !== "recording" || !take.metrics.cleanup.retakeCuts?.some((cut) => cut.start === start)) {
    throw new Error("This restart is not in the selected take.");
  }
  const edits = JSON.parse(await fs.promises.readFile(path.join(source, "edits.json"), "utf8"));
  if (!edits.transcript) throw new Error("The original word timings are missing.");
  const next = createTakeDir(root, takeKind);
  await fs.promises.copyFile(path.join(source, "raw.wav"), path.join(next.takeDir, "raw.wav"), fs.constants.COPYFILE_EXCL);
  await fs.promises.writeFile(path.join(next.takeDir, "edits.json"), JSON.stringify({
    ...edits, restoredStarts: [...edits.restoredStarts, start],
  }));
  return cleanTake({ ...next, filmId, takeKind, source: "recording", roomNoiseMode: take.metrics.roomNoiseMode,
    useWhisper: false, keepTiming: false, extra: { restoredFrom: takeId } });
}

/** Takes that are being cleaned again, so two questions about one take clean it once. */
const cleaningAgain = new Map<string, Promise<string>>();

// The take to go on with. One that was cleaned by other lines than the script has now, and still holds false starts, is cleaned once more from its raw recording with the right lines; the new take stands in its place and the earlier one stays on the disk. A take the owner restored something in stays as they made it.
function takeWithoutFalseStarts(filmId: string, takeId: string, words: ReadonlyArray<{ word: string }> | undefined): Promise<string> {
  const root = path.join(resolvePackageDir(filmId), "voice-booth", "takes"), source = path.join(root, takeId), lines = filmLines(resolvePackageDir(filmId));
  const running = cleaningAgain.get(source);
  if (running) return running;
  const again = async (): Promise<string> => {
    const file = path.join(source, "edits.json");
    if (!takeId.startsWith("long-") || !words?.length || !fs.existsSync(file) || !fs.existsSync(path.join(source, "raw.wav"))) return takeId;
    const { expectedLines, restoredStarts } = JSON.parse(await fs.promises.readFile(file, "utf8")) as { expectedLines: string[]; restoredStarts: number[] };
    const take: VoiceBoothProcessResult & { createdAt: string } = JSON.parse(await fs.promises.readFile(path.join(source, "take.json"), "utf8"));
    const flat = (all: string[]) => all.join(" ").replace(/\s+/g, " ").trim();
    if (take.source !== "recording" || restoredStarts.length > 0 || flat(expectedLines) === flat(lines) || falseStarts(words, lines).length === 0) return takeId;
    const done = recordedTakes(resolvePackageDir(filmId)).find(({ cleanedFrom }) => cleanedFrom === takeId);
    if (done) return done.id;
    const next = createTakeDir(root, "long");
    try {
      await fs.promises.copyFile(path.join(source, "raw.wav"), path.join(next.takeDir, "raw.wav"), fs.constants.COPYFILE_FICLONE);
      await fs.promises.writeFile(path.join(next.takeDir, "edits.json"), JSON.stringify({ expectedLines: lines, restoredStarts: [] }));
      await cleanTake({ ...next, filmId, takeKind: "long", source: "recording", roomNoiseMode: take.metrics.roomNoiseMode, useWhisper: true, keepTiming: false,
        extra: { createdAt: take.createdAt, cleanedFrom: takeId } });
    } catch (err) {
      // The take as it is can still be used.
      console.warn(`[voice-booth] Could not clean ${takeId} again: ${err instanceof Error ? err.message : String(err)}`);
      await fs.promises.rm(next.takeDir, { recursive: true, force: true });
      return takeId;
    }
    teamRunner().reconsider(filmId);
    return next.takeId;
  };
  const mine = again().finally(() => cleaningAgain.delete(source));
  cleaningAgain.set(source, mine);
  return mine;
}

// Converts an uploaded audio buffer to 48 kHz mono WAV and runs the shared voice cleanup in a child process, keeping the upload and raw.wav as they were, writing the master under its own name and never touching the film's narration.
export async function processVoiceBoothTake(opts: {
  filmId: string;
  takeKind: "long" | "short";
  audioBuffer: Buffer;
  expectedLines?: string[];
  mimeType?: string;
  roomNoiseMode?: "quiet" | "busy";
  useWhisper?: boolean;
  child?: BoothChild;
}): Promise<VoiceBoothProcessResult> {
  if (!isSafeId(opts.filmId)) {
    throw new Error("Invalid filmId");
  }
  if (opts.takeKind !== "long" && opts.takeKind !== "short") {
    throw new Error("takeKind must be 'long' or 'short'");
  }
  if (opts.audioBuffer.length < 44) {
    throw new Error("Recorded audio payload is empty or too short");
  }

  const pkgDir = resolvePackageDir(opts.filmId);
  const { takeId, takeDir } = createTakeDir(path.join(pkgDir, "voice-booth", "takes"), opts.takeKind);

  const ext = opts.mimeType?.includes("webm")
    ? "webm"
    : opts.mimeType?.includes("ogg")
      ? "ogg"
      : opts.mimeType?.includes("mp4") || opts.mimeType?.includes("m4a")
        ? "m4a"
        : "wav";
  const uploadPath = path.join(takeDir, `upload.${ext}`);
  const rawWavPath = path.join(takeDir, "raw.wav");

  await fs.promises.writeFile(uploadPath, opts.audioBuffer);
  await fs.promises.writeFile(path.join(takeDir, "edits.json"), JSON.stringify({ expectedLines: opts.expectedLines ?? [], restoredStarts: [] }));

  // Decode uploaded browser blob (WebM/Opus/M4A/WAV) to standard 48 kHz mono WAV.
  try {
    await runAsync("ffmpeg", ["-y", "-loglevel", "error", "-i", uploadPath, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", rawWavPath],
      { timeoutMs: 120_000 }, "Decoding the recording");
  } catch (err) {
    throw new Error(`Could not decode recorded audio: ${err instanceof Error ? err.message : String(err)}`);
  }

  return cleanTake({
    filmId: opts.filmId,
    takeId,
    takeKind: opts.takeKind,
    takeDir,
    source: "recording",
    roomNoiseMode: opts.roomNoiseMode === "busy" ? "busy" : "quiet",
    useWhisper: opts.useWhisper !== false,
    keepTiming: false,
    child: opts.child,
  });
}

/** Thrown when a film has no narration to clean, so the route answers 404 instead of 400. */
export class VoiceBoothNarrationNotFoundError extends Error {}

// Cleans the narration a film already uses into a new take: the film's file is only read, raw.wav is a byte copy of it, and the master keeps its exact timing so the film's word timings, captions and shot timing still fit.
export async function cleanFilmNarration(opts: {
  filmId: string;
  takeKind: "long" | "short";
  roomNoiseMode?: "quiet" | "busy";
  child?: BoothChild;
}): Promise<VoiceBoothProcessResult> {
  if (!isSafeId(opts.filmId)) throw new Error("Invalid filmId");
  if (opts.takeKind !== "long" && opts.takeKind !== "short") throw new Error("takeKind must be 'long' or 'short'");
  const pkgDir = resolvePackageDir(opts.filmId);
  const narrationPath = path.join(opts.takeKind === "long" ? pkgDir : path.join(pkgDir, "reel"), "voiceover.wav");
  const relNarration = opts.takeKind === "long" ? "voiceover.wav" : "reel/voiceover.wav";
  if (!fs.existsSync(narrationPath)) {
    throw new VoiceBoothNarrationNotFoundError(`${opts.filmId} has no ${relNarration} to clean.`);
  }
  const sourceSha256 = sha256File(narrationPath);
  const { takeId, takeDir } = createTakeDir(path.join(pkgDir, "voice-booth", "takes"), opts.takeKind);
  await fs.promises.copyFile(narrationPath, path.join(takeDir, "raw.wav"), fs.constants.COPYFILE_EXCL);
  return cleanTake({
    filmId: opts.filmId,
    takeId,
    takeKind: opts.takeKind,
    takeDir,
    source: "film-narration",
    roomNoiseMode: opts.roomNoiseMode === "busy" ? "busy" : "quiet",
    useWhisper: false,
    keepTiming: true,
    child: opts.child,
    extra: { sourcePath: relNarration, sourceSha256 },
  });
}

// Creates a new, never-before-used take folder named by kind, UTC time and a random suffix.
function createTakeDir(takesRoot: string, takeKind: "long" | "short"): { takeId: string; takeDir: string } {
  fs.mkdirSync(takesRoot, { recursive: true });
  for (let attempt = 0; attempt < 8; attempt++) {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const takeId = `${takeKind}-${stamp}-${crypto.randomBytes(3).toString("hex")}`;
    const takeDir = path.join(takesRoot, takeId);
    try {
      fs.mkdirSync(takeDir);
      return { takeId, takeDir };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new Error("Could not allocate a new take folder");
}

// The folder of a take a clean-up made.
function takeFolder(take: VoiceBoothProcessResult): string {
  return path.join(resolvePackageDir(take.filmId), "voice-booth", "takes", take.takeId);
}

/** Thrown when the take to attach does not exist, so the route answers 404 instead of 400. */
export class VoiceBoothTakeNotFoundError extends Error {}

/** The pipeline writes a narration and its timings in one run, so they are at most this far apart. */
const TIMING_WRITE_TOLERANCE_MS = 60_000;

/** Timing files a film carries beside one narration; the earlier ones are kept with it before they are replaced. */
const NARRATION_COMPANIONS = ["voiceover_words.json", "captions.vtt"] as const;

// True when the take was cleaned without cuts from exactly the narration now at dest and is just as long, so timings made for dest still fit it.
async function cleanedFromCurrentNarration(takeDir: string, dest: string, master: string): Promise<boolean> {
  if (!fs.existsSync(dest)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(takeDir, "take.json"), "utf8")) as {
      source?: unknown; sourceSha256?: unknown; metrics?: { cleanup?: { keptTiming?: unknown } };
    };
    if (meta.source !== "film-narration" || meta.metrics?.cleanup?.keptTiming !== true) return false;
    if (typeof meta.sourceSha256 !== "string" || meta.sourceSha256 !== sha256File(dest)) return false;
    return Math.abs(await probeAudioDurationSecAsync(dest) - await probeAudioDurationSecAsync(master)) <= 0.01;
  } catch {
    return false;
  }
}

// True when no timing file is clearly older than the narration. Earlier Booth versions replaced voiceover.wav without a log entry and left the old timings behind, which shows as a narration newer than its timings.
function timingsNotOlderThanNarration(destDir: string, narration: string): boolean {
  if (!fs.existsSync(narration)) return false;
  const written = fs.statSync(narration).mtimeMs;
  return NARRATION_COMPANIONS.every((name) => {
    const file = path.join(destDir, name);
    return fs.existsSync(file) && fs.statSync(file).mtimeMs >= written - TIMING_WRITE_TOLERANCE_MS;
  });
}

// Number of words in a saved voiceover_words.json, or undefined when it cannot be read.
function countSavedWords(file: string): number | undefined {
  try {
    const words = (JSON.parse(fs.readFileSync(file, "utf8")) as { words?: unknown }).words;
    return Array.isArray(words) ? words.length : undefined;
  } catch {
    return undefined;
  }
}

// Message for timings saved beside the narration: film.json is not re-timed, so the film's own captions and length still follow the earlier narration.
function savedTimingsMessage(wordCount: number, earlier: boolean): string {
  return `Word timings (${wordCount} words) and captions.vtt ${earlier ? "were already saved" : "were saved"} for this audio. `
    + "The film itself has not been re-timed: re-time or rebuild it before its captions and length match the new narration.";
}

// Reads the most recent attach-log entry for one narration path, or undefined when there is none.
function lastAttachFor(logPath: string, attachedPath: string): VoiceBoothAttachResult | undefined {
  if (!fs.existsSync(logPath)) return undefined;
  let last: VoiceBoothAttachResult | undefined;
  for (const line of fs.readFileSync(logPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as VoiceBoothAttachResult;
      if (entry && entry.attachedPath === attachedPath) last = entry;
    } catch {
      // A torn or foreign line says nothing about the current narration.
    }
  }
  return last;
}

interface AttachRequest {
  filmId: string;
  takeId: string;
  align?: VoiceBoothAligner;
  recogniser?: BoothChild;
  /** The script the take was read from, when the Booth knows it: only its lines are looked for. */
  readScript?: string;
  /** The owner takes the recording as it was spoken: where they said a line in other words, the script follows them. */
  asSpoken?: boolean;
}

// The status of the timings already beside the narration when they fit the take, so it needs no recognition; undefined when they do not.
async function timingsThatFit(takeId: string, takeDir: string, destDir: string, last: VoiceBoothAttachResult | undefined): Promise<VoiceBoothCaptionStatus | undefined> {
  const dest = path.join(destDir, "voiceover.wav");
  const master = path.join(takeDir, "master.wav");
  if (!NARRATION_COMPANIONS.every((name) => fs.existsSync(path.join(destDir, name)))) return undefined;
  const lastFits = last !== undefined && ["saved", "kept", "retimed"].includes(last.captions?.status);
  if (fs.existsSync(dest) && sameBytes(dest, master)) {
    // A repeat attach whose timings this take already saved keeps them instead of aligning again.
    if (!last || last.takeId !== takeId || !lastFits) return undefined;
    if (last.captions.status !== "saved") return last.captions;
    // A film with a script can be timed to a recording that an earlier version only saved the words of.
    if (filmLines(path.dirname(path.dirname(path.dirname(takeDir)))).length > 0) return undefined;
    const wordCount = last.captions.wordCount ?? 0;
    return { status: "saved", wordCount, message: savedTimingsMessage(wordCount, true) };
  }
  // A take cleaned from exactly this narration without any cut keeps its timing, so the timings beside it still fit,
  // but only when those timing files belong to that narration: an earlier attach that left them out of date means they do not.
  if (!(last ? lastFits : timingsNotOlderThanNarration(destDir, dest))) return undefined;
  if (!await cleanedFromCurrentNarration(takeDir, dest, master)) return undefined;
  const wordCount = countSavedWords(path.join(destDir, "voiceover_words.json"));
  // Timings saved for a new recording fit this copy too, but the film was not re-timed to that recording.
  return last?.captions.status === "saved" ? {
    status: "saved",
    ...(wordCount !== undefined ? { wordCount } : {}),
    message: savedTimingsMessage(wordCount ?? 0, true),
  } : {
    status: "kept",
    ...(wordCount !== undefined ? { wordCount } : {}),
    message: "This cleaned narration keeps the exact timing of the narration it replaces, so its word timings and captions.vtt were kept and still match. "
      + "The film does not need re-timing.",
  };
}

// Copies the narration and its timings to a folder of their own before they are replaced; null when the film had none.
function keepEarlierNarration(pkgDir: string, destDir: string, takeKind: "long" | "short"): string | null {
  const files = ["voiceover.wav", ...NARRATION_COMPANIONS].filter((name) => fs.existsSync(path.join(destDir, name)));
  if (!files.length) return null;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const keepDir = path.join(pkgDir, "voice-booth", "replaced", `${stamp}-${takeKind}-${crypto.randomBytes(3).toString("hex")}`);
  fs.mkdirSync(keepDir, { recursive: true });
  for (const name of files) fs.copyFileSync(path.join(destDir, name), path.join(keepDir, name));
  return keepDir;
}

// Keeps a copy of the owner's recording before another voice, chosen in the Studio, replaces it.
export function keepOwnRecording(pkgDir: string): void {
  if (ownVoiceState(pkgDir)) keepEarlierNarration(pkgDir, pkgDir, "long");
}

// The lines a script speaks, or none when it has none.
function spokenLines(script: string | undefined): string[] {
  try {
    return script?.trim() ? splitScriptIntoSegments(script) : [];
  } catch {
    return [];
  }
}

// The spoken lines of the script a package has now.
function filmLines(pkgDir: string): string[] {
  const file = path.join(pkgDir, "script.md");
  return fs.existsSync(file) ? spokenLines(fs.readFileSync(file, "utf8")) : [];
}

// The lines of the Short's own cut that are kept, or none when the Short plays the film's narration.
function shortLines(pkgDir: string): string[] {
  try {
    const cut = JSON.parse(fs.readFileSync(path.join(pkgDir, "reel", "cut.json"), "utf8")) as { shots?: Array<{ narration?: string }> };
    return (cut.shots ?? []).flatMap(({ narration }) => (narration ? [narration] : []));
  } catch {
    return [];
  }
}

// The lines of the Short's cut that the owner's voice still lacks, marked as the Short's.
function shortLinesToRecord(pkgDir: string, lines: string[]) {
  return linesToRecord(pkgDir, lines).map((entry) => ({ ...entry, short: true as const }));
}

// Every line the owner's voice still lacks: the script's, and the ones the Short's cut words differently.
function allLinesToRecord(pkgDir: string): LineToRecord[] {
  return [...linesToRecord(pkgDir, filmLines(pkgDir)), ...shortLinesToRecord(pkgDir, shortLines(pkgDir))];
}

// What a film needs to know of a narration to follow it.
function spineOf(segments: SegmentAudioInfo[], shotDurations: number[], totalSec: number): NarrationSpine {
  return { lines: segments.map((segment) => segment.text), startOffsets: segments.map((segment) => segment.startOffset), shotDurations, totalSec };
}

// Says why the film cannot take the owner's recording, before its voice is replaced; null when it can.
function refusedRecording(film: Film | undefined, pkgDir: string, texts: string[]): string | null {
  if (!film) return null;
  const own = ownNarration(pkgDir, texts);
  try {
    assertFilmTakes(film, spineOf(own.segments, own.shotDurations, own.totalSec));
    return null;
  } catch (error) {
    if (error instanceof VoiceNotUsedError) return error.message;
    throw error;
  }
}

// Times the film to its new narration and builds its design again, so the artwork, effects and cuts land on the spoken words. Says what the owner should know, or nothing.
function followNarration(filmId: string, narration: ReturnType<typeof publishOwnNarration>): string {
  const spine = spineOf(narration.segments, narration.shotDurations, narration.totalAudioDuration);
  const written = giveVoice(filmId, spine, { src: `videos/${filmId}/voiceover.wav`, volume: readStoredFilm(filmId)?.film.voiceover?.volume ?? 1, speed: 1 });
  if (!written) return "";
  const { film } = written;
  if (film.shots.length !== spine.shotDurations.length) return " The film has other scenes than the script has lines, so they were stretched evenly: check the cuts.";
  if (!film.design || film.design.source === "templates" || !fs.existsSync(path.join(resolvePackageDir(filmId), "design", "design.json"))) return "";
  const built = buildDesign(filmId, film.design.source);
  return built.state === "passed" ? "" : ` The artwork could not be timed to it yet: ${built.errors[0] ?? built.findings.find((finding) => finding.severity === "error")?.message ?? "the design check failed"}`;
}

// The film with the scenes of the words that are spoken now, or as it is when somebody designed it or its scenes match the lines already.
function scenesOf(film: Film, script: string, changed: boolean): Film {
  if (isDesigned(film) || (film.voiceover?.src && !changed)) return film;
  return withBuiltScenes(film, buildFilmPartsFromScript(plainTextToTaggedScript(script)));
}

// The words heard in the finished recording of a take.
async function wordsHeard({ filmId, align, recogniser }: Pick<AttachRequest, "filmId" | "align" | "recogniser">, takeId: string): Promise<TranscribedWord[] | undefined> {
  const takeDir = path.join(resolvePackageDir(filmId), "voice-booth", "takes", takeId), master = path.join(takeDir, "master.wav");
  if (!fs.existsSync(master)) throw new VoiceBoothTakeNotFoundError(`Take ${takeId} was not found for ${filmId}.`);
  return align ? align(master, await probeAudioDurationSecAsync(master)) : (await wordsOfTake(takeDir, recogniser))?.words;
}

/** What a take would change in the script: the lines the owner said in other words, and the ones it does not say at all. The film and its script stay as they are; a take with false starts is cleaned again first. */
export async function whatWasSaid(opts: Pick<AttachRequest, "filmId" | "takeId" | "align" | "recogniser">): Promise<{ said: SaidLine[]; linesToRecord: LineToRecord[] }> {
  const pkgDir = resolvePackageDir(opts.filmId), texts = filmLines(pkgDir);
  const first = await wordsHeard(opts, opts.takeId), takeId = await takeWithoutFalseStarts(opts.filmId, opts.takeId, first);
  const words = takeId === opts.takeId ? first : await wordsHeard(opts, takeId);
  if (!words?.length || texts.length === 0) return { said: [], linesToRecord: [] };
  const { said, refused } = await learnTake({ pkgDir, takeId, texts, words, hearAgain: opts.align ?? hearWithBooth(opts.recogniser), asSpoken: true, keep: false });
  return { said, linesToRecord: refused };
}

/**
 * Makes a take part of the film's own voice when it speaks lines of the film's script. Returns what happened, or undefined when it
 * speaks none of them. The film's voice changes only when every line of the script is recorded.
 */
async function attachOwnLines(opts: AttachRequest, pkgDir: string, takeDir: string, words: TranscribedWord[]): Promise<{ captions: VoiceBoothCaptionStatus; keptDir: string | null; linesToRecord?: LineToRecord[]; said?: SaidLine[] } | undefined> {
  const written = filmLines(pkgDir), forShort = shortLines(pkgDir);
  const isShort = opts.takeId.startsWith("short-");
  // The Short's lines are looked for in its own takes, and in any take that was read from them.
  const readFrom = spokenLines(opts.readScript);
  const lookFor = isShort ? forShort : [...written, ...forShort.filter((text) => !written.includes(text) && readFrom.includes(text))];
  if (lookFor.length === 0) return undefined;
  const { learned, refused, said } = await learnTake({
    pkgDir, takeId: path.basename(takeDir), texts: lookFor, words, readFrom, hearAgain: opts.align ?? hearWithBooth(opts.recogniser),
    asSpoken: opts.asSpoken === true && lookFor.length === written.length && !isShort,
  });
  if (learned === 0) return undefined;
  if (isShort) {
    const missing = shortLinesToRecord(pkgDir, forShort);
    if (missing.length > 0) {
      return {
        captions: { status: "waiting", message: `${learned} line(s) of this take are kept for the Short, which still has its earlier voice. Record only ${describeLines(missing)}.` },
        keptDir: null, linesToRecord: missing,
      };
    }
    let keptShort: string | null = null;
    const narration = publishOwnNarration(pkgDir, forShort, () => { keptShort = keepEarlierNarration(pkgDir, path.join(pkgDir, "reel"), "short"); }, "short");
    return {
      captions: { status: "saved", wordCount: narration.words.length, message: "The Short's narration is your recording now. The Short has not been re-timed yet: make it again and its captions, cuts and effects follow your words." },
      keptDir: keptShort,
    };
  }
  const script = said.length > 0 ? scriptSaying(readScriptText(pkgDir), said) : readScriptText(pkgDir), texts = said.length > 0 ? spokenLines(script) : written;
  const toRecord = linesToRecord(pkgDir, texts).map((entry) => refused.find(({ line }) => line === entry.line) ?? entry);
  if (toRecord.length > 0) {
    return {
      captions: { status: "waiting", message: `${learned} line(s) of this take are kept for the film, which still has its earlier voice. Record only ${describeLines(toRecord)}. Then the film changes to your voice.` },
      keptDir: null, linesToRecord: toRecord,
    };
  }
  let keptDir: string | null = null;
  const keep = (): void => { keptDir = keepEarlierNarration(pkgDir, pkgDir, "long"); };
  const stored = readStoredFilm(opts.filmId);
  const film = stored && opts.asSpoken ? scenesOf(stored.film, script, texts.length !== written.length) : stored?.film;
  // The words, the scenes and the voice change together or not at all.
  const putVoiceBack = holdVoice(pkgDir, stored?.film);
  // A film that is the owner's recording already keeps every scene, cut and edit; only the lines spoken anew move it.
  const awaited = awaitedLine(opts.filmId);
  let respoken: ReturnType<typeof respeakFromRecording>;
  try {
    if (said.length > 0) writeScriptWithLog(pkgDir, script);
    respoken = film === stored?.film ? respeakFromRecording(opts.filmId, texts, () => { awaited?.beforeWriting(); keep(); }) : null;
  } catch (error) {
    if (said.length > 0) putVoiceBack();
    if (error instanceof RespeakError) awaited?.refused(error.message);
    throw error;
  }
  if (respoken) awaited?.done(respoken.at);
  const refusal = respoken ? null : refusedRecording(film, pkgDir, texts);
  if (refusal) {
    if (said.length > 0) putVoiceBack();
    return { captions: { status: "waiting", message: refusal }, keptDir: null };
  }
  const left = shortLinesToRecord(pkgDir, forShort);
  const shortNote = left.length > 0 ? ` The Short words some lines differently, so it needs ${describeLines(left)}.` : "";
  let timed = "", narration: ReturnType<typeof publishOwnNarration>;
  try {
    narration = respoken?.narration ?? publishOwnNarration(pkgDir, texts, keep);
    if (stored && film && film !== stored.film) writeFilm(opts.filmId, film, { owner: false, baseRev: stored.rev });
    if (!respoken) timed = followNarration(opts.filmId, narration);
  } catch (error) {
    // A film must never play to a voice it is not timed to.
    if (!respoken) putVoiceBack();
    if (stored && film !== stored.film) writeFilm(opts.filmId, stored.film, { owner: false, baseRev: readStoredFilm(opts.filmId)?.rev ?? null });
    throw error;
  }
  const poor = refused.filter(({ why }) => !/not heard|missing/.test(why));
  const again = poor.length > 0 ? ` The earlier recording was kept for ${describeLines(poor)}.` : "";
  return {
    captions: { status: "retimed", wordCount: narration.words.length, message: `The film is timed to your recording: its captions, cuts and effects follow your ${narration.words.length} words.${again}${timed}${shortNote}` },
    keptDir,
    ...(said.length > 0 ? { said } : {}),
  };
}

// Attaches one take. The film is not touched until the words are ready; then everything changes in one go, so its narration never waits beside older timings.
async function attachTake(opts: AttachRequest): Promise<VoiceBoothAttachResult> {
  const takeKind: "long" | "short" = opts.takeId.startsWith("long-") ? "long" : "short";
  const pkgDir = resolvePackageDir(opts.filmId);
  const takeDir = path.join(pkgDir, "voice-booth", "takes", opts.takeId);
  const master = path.join(takeDir, "master.wav");
  const requireTake = (): void => {
    if (!fs.existsSync(master)) throw new VoiceBoothTakeNotFoundError(`Take ${opts.takeId} was not found for ${opts.filmId}.`);
  };
  requireTake();

  const destDir = takeKind === "long" ? pkgDir : path.join(pkgDir, "reel");
  const dest = path.join(destDir, "voiceover.wav");
  const rel = (file: string): string => path.relative(pkgDir, file).split(path.sep).join("/");
  const logPath = path.join(pkgDir, "voice-booth", "attach-log.jsonl");

  let captions = await timingsThatFit(opts.takeId, takeDir, destDir, lastAttachFor(logPath, rel(dest)));
  let words: TranscribedWord[] | undefined;
  let failure: string | undefined;
  if (!captions) {
    try {
      if (opts.align) words = await opts.align(master, await probeAudioDurationSecAsync(master));
      else {
        const heard = await wordsOfTake(takeDir, opts.recogniser);
        if (heard && heard.masterSha256 !== sha256File(master)) throw new Error("The take changed while its words were recognised.");
        words = heard?.words;
      }
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
    // The take may have been deleted during the wait.
    requireTake();
  }

  const alreadyAttached = fs.existsSync(dest) && sameBytes(dest, master);
  const log = (result: VoiceBoothAttachResult): VoiceBoothAttachResult => {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...result })}\n`);
    return result;
  };
  const base = { filmId: opts.filmId, takeId: opts.takeId, takeKind, attachedPath: rel(dest), alreadyAttached };
  if (words && words.length > 0) {
    const own = await attachOwnLines(opts, pkgDir, takeDir, words);
    if (own) {
      const result = { ...base, keptPreviousPath: own.keptDir ? rel(own.keptDir) : null, captions: own.captions, ...(own.linesToRecord ? { linesToRecord: own.linesToRecord } : {}), ...(own.said ? { said: own.said } : {}) };
      // Nothing was attached while lines are missing, so the log keeps naming the voice the film has.
      return own.linesToRecord ? result : log(result);
    }
  }
  const keepDir = alreadyAttached ? null : keepEarlierNarration(pkgDir, destDir, takeKind);
  if (!alreadyAttached) {
    fs.mkdirSync(destDir, { recursive: true });
    const staging = `${dest}.attach-${process.pid}.tmp`;
    try {
      fs.copyFileSync(master, staging);
      fs.renameSync(staging, dest);
    } finally {
      fs.rmSync(staging, { force: true });
    }
  }
  if (captions?.status === "kept" && takeKind === "long" && ownVoiceState(pkgDir)?.state === "timed") moveOwnLinesTo(pkgDir, opts.takeId, filmLines(pkgDir));
  if (words && words.length > 0) {
    writeNarrationTimings(destDir, words);
    captions = { status: "saved", wordCount: words.length, message: savedTimingsMessage(words.length, false) };
  }
  const reason = failure
    ?? "No local speech recognizer (whisper-cli with a model) was found, so word timings were not made.";
  captions ??= {
    status: "out-of-date",
    message: `Captions are out of date. ${reason} The film still has to be re-timed or rebuilt before its captions match the new narration.`,
  };

  return log({ ...base, keptPreviousPath: keepDir ? rel(keepDir) : null, captions });
}

/** The last attach asked for on each film, so a film is only ever changed by one attach at a time. */
const attaching = new Map<string, Promise<VoiceBoothAttachResult>>();

/** Makes a processed take the film's narration: keeps whatever narration was there, saves word timings and captions.vtt for the new audio when a local recognizer exists, and says so when it does not. Attaches of one film run in turn. */
export async function attachVoiceBoothTake(opts: AttachRequest): Promise<VoiceBoothAttachResult> {
  if (!isSafeId(opts.filmId)) throw new Error("Invalid filmId");
  if (typeof opts.takeId !== "string" || !TAKE_ID.test(opts.takeId)) throw new Error("Invalid takeId");
  const run = async (): Promise<VoiceBoothAttachResult> => attachTake(opts.asSpoken
    ? { ...opts, takeId: await takeWithoutFalseStarts(opts.filmId, opts.takeId, await wordsHeard(opts, opts.takeId).catch(() => undefined)) } : opts);
  const mine = attaching.get(opts.filmId)?.then(run, run) ?? run();
  attaching.set(opts.filmId, mine);
  try {
    return await mine;
  } finally {
    if (attaching.get(opts.filmId) === mine) attaching.delete(opts.filmId);
  }
}

// Shows a new recording to a team that waits for it, now and once its words are heard.
function hearTake(take: VoiceBoothProcessResult, recogniser: BoothChild | undefined): void {
  const show = () => teamRunner().reconsider(take.filmId);
  recogniseInBackground(takeFolder(take), recogniser, show);
  show();
}

// Handles /api/voice-booth/split, /lines, /follow, /progress, /process, /clean-narration, /said, /attach, and /audio/:filmId/:takeId/:file routes.
export function handleVoiceBoothRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: VoiceBoothRouteDeps,
): boolean {
  const pathname = url.split("?")[0];

  if (pathname === "/api/voice-booth/split" && req.method === "POST") {
    void readJsonBody(req, 2 * 1024 * 1024)
      .then((body: unknown) => {
        const payload = body as { script?: unknown; filmId?: unknown };
        let scriptText = typeof payload.script === "string" ? payload.script : "";
        if (!scriptText.trim() && typeof payload.filmId === "string" && isSafeId(payload.filmId)) {
          const scriptPath = path.join(resolvePackageDir(payload.filmId), "script.md");
          if (fs.existsSync(scriptPath)) {
            scriptText = fs.readFileSync(scriptPath, "utf8");
          }
        }
        if (!scriptText.trim()) {
          deps.sendJson(res, 400, { error: "Provide a non-empty script to split into teleprompter decks." });
          return;
        }
        const decks = splitScriptIntoDecks(scriptText);
        deps.sendJson(res, 200, decks);
      })
      .catch((err: unknown) => {
        deps.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  // The lines of a film's script that the owner's own voice does not have yet; none for a film another voice speaks. And whether the film has a narration at all, which a take could replace.
  if (pathname === "/api/voice-booth/lines" && req.method === "GET") {
    const filmId = new URL(req.url ?? url, "http://localhost").searchParams.get("filmId") ?? "";
    if (!isSafeId(filmId)) {
      deps.sendJson(res, 400, { error: "Expected a valid filmId." });
      return true;
    }
    const pkgDir = resolvePackageDir(filmId);
    deps.sendJson(res, 200, { linesToRecord: ownVoiceState(pkgDir)?.state === "timed" ? allLinesToRecord(pkgDir) : [], voiced: fs.existsSync(path.join(pkgDir, "voiceover.wav")) });
    return true;
  }

  // What the clean-up of a film's new take does now; null before it begins and once it is over.
  if (pathname === "/api/voice-booth/progress" && req.method === "GET") {
    deps.sendJson(res, 200, { step: cleaningNow.get(new URL(req.url ?? url, "http://localhost").searchParams.get("filmId") ?? "") ?? null });
    return true;
  }

  // Which lines of the script a take says in other words, before the owner takes it.
  if (pathname === "/api/voice-booth/said" && req.method === "GET") {
    const asked = new URL(req.url ?? url, "http://localhost").searchParams, filmId = asked.get("filmId") ?? "", takeId = asked.get("takeId") ?? "";
    if (!isSafeId(filmId) || !TAKE_ID.test(takeId)) {
      deps.sendJson(res, 400, { error: "Expected a valid filmId and takeId." });
      return true;
    }
    void whatWasSaid({ filmId, takeId, recogniser: deps.recogniser }).then(
      (said) => deps.sendJson(res, 200, said),
      (err: unknown) => deps.sendJson(res, err instanceof VoiceBoothTakeNotFoundError ? 404 : 500, { error: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  }

  if (pathname === "/api/voice-booth/follow") {
    if (req.method === "GET") {
      deps.sendJson(res, 200, followVoiceStatus());
      return true;
    }
    if (req.method === "DELETE") {
      stopFollowing();
      deps.sendJson(res, 200, { stopped: true });
      return true;
    }
    if (req.method === "POST") {
      void readJsonBody(req, MAX_FOLLOW_JSON_BYTES)
        .then(async (body: unknown) => {
          const { audioBase64, getReady } = (body ?? {}) as { audioBase64?: unknown; getReady?: unknown };
          if (getReady === true) {
            setRecognitionAside();
            await getReadyToFollow();
            deps.sendJson(res, 200, { ready: true });
            return;
          }
          const wav = Buffer.from(typeof audioBase64 === "string" ? audioBase64 : "", "base64");
          if (wav.length <= 44 || wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") {
            deps.sendJson(res, 400, { error: "Expected a few seconds of WAV audio." });
            return;
          }
          deps.sendJson(res, 200, { text: await hearVoice(wav) });
        })
        .catch((err: unknown) => {
          deps.sendJson(res, 503, { error: err instanceof Error ? err.message : String(err) });
        });
      return true;
    }
  }

  if (pathname === "/api/voice-booth/process" && req.method === "POST") {
    void readJsonBody(req, MAX_AUDIO_JSON_BYTES)
      .then(async (body: unknown) => {
        const payload = body as {
          filmId?: unknown;
          takeKind?: unknown;
          audioBase64?: unknown;
          expectedLines?: unknown;
          restore?: { takeId?: unknown; start?: unknown };
          mimeType?: unknown;
          roomNoiseMode?: unknown;
          useWhisper?: unknown;
        };
        if (typeof payload.filmId !== "string" || !isSafeId(payload.filmId)) {
          deps.sendJson(res, 400, { error: "Expected a valid filmId." });
          return;
        }
        if (payload.takeKind !== "long" && payload.takeKind !== "short") {
          deps.sendJson(res, 400, { error: "Expected takeKind to be 'long' or 'short'." });
          return;
        }
        if (payload.restore) {
          const { takeId, start } = payload.restore;
          if (typeof takeId !== "string" || !TAKE_ID.test(takeId) || typeof start !== "number") throw new Error("Invalid restart.");
          const result = await restoreRestart(payload.filmId, payload.takeKind, takeId, start);
          deps.sendJson(res, 200, result);
          hearTake(result, deps.recogniser);
          return;
        }
        if (typeof payload.audioBase64 !== "string" || !payload.audioBase64.trim()) {
          deps.sendJson(res, 400, { error: "Expected non-empty audioBase64 payload." });
          return;
        }
        const stripped = payload.audioBase64.includes(",")
          ? payload.audioBase64.slice(payload.audioBase64.indexOf(",") + 1)
          : payload.audioBase64;
        const audioBuffer = Buffer.from(stripped, "base64");
        setRecognitionAside();
        const result = await processVoiceBoothTake({
          filmId: payload.filmId,
          takeKind: payload.takeKind,
          audioBuffer,
          expectedLines: Array.isArray(payload.expectedLines) && payload.expectedLines.every((line) => typeof line === "string")
            ? payload.expectedLines : undefined,
          mimeType: typeof payload.mimeType === "string" ? payload.mimeType : undefined,
          roomNoiseMode: payload.roomNoiseMode === "busy" ? "busy" : "quiet",
          useWhisper: payload.useWhisper !== false,
        });
        deps.sendJson(res, 200, result);
        hearTake(result, deps.recogniser);
      })
      .catch((err: unknown) => {
        deps.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  if (pathname === "/api/voice-booth/clean-narration" && req.method === "POST") {
    void readJsonBody(req, 64 * 1024)
      .then(async (body: unknown) => {
        const payload = body as { filmId?: unknown; takeKind?: unknown; roomNoiseMode?: unknown };
        if (typeof payload.filmId !== "string" || !isSafeId(payload.filmId)) {
          deps.sendJson(res, 400, { error: "Expected a valid filmId." });
          return;
        }
        if (payload.takeKind !== "long" && payload.takeKind !== "short") {
          deps.sendJson(res, 400, { error: "Expected takeKind to be 'long' or 'short'." });
          return;
        }
        setRecognitionAside();
        const result = await cleanFilmNarration({
          filmId: payload.filmId,
          takeKind: payload.takeKind,
          roomNoiseMode: payload.roomNoiseMode === "busy" ? "busy" : "quiet",
        });
        deps.sendJson(res, 200, result);
        // A copy that kept its timing normally keeps the film's words, so nothing has to be heard.
        if (!result.metrics.cleanup.keptTiming) recogniseInBackground(takeFolder(result), deps.recogniser);
      })
      .catch((err: unknown) => {
        deps.sendJson(res, err instanceof VoiceBoothNarrationNotFoundError ? 404 : 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return true;
  }

  if (pathname === "/api/voice-booth/attach" && req.method === "POST") {
    void readJsonBody(req, 2 * 1024 * 1024)
      .then(async (body: unknown) => {
        const payload = body as { filmId?: unknown; takeId?: unknown; script?: unknown; asSpoken?: unknown };
        if (typeof payload.filmId !== "string" || !isSafeId(payload.filmId)) {
          deps.sendJson(res, 400, { error: "Expected a valid filmId." });
          return;
        }
        if (typeof payload.takeId !== "string" || !TAKE_ID.test(payload.takeId)) {
          deps.sendJson(res, 400, { error: "Expected a valid takeId." });
          return;
        }
        const attached = await attachVoiceBoothTake({ filmId: payload.filmId, takeId: payload.takeId, recogniser: deps.recogniser, ...(typeof payload.script === "string" ? { readScript: payload.script } : {}), asSpoken: payload.asSpoken === true });
        const goesOn = payload.asSpoken === true && teamRunner().recorded(payload.filmId);
        if (!goesOn) teamRunner().reconsider(payload.filmId);
        deps.sendJson(res, 200, { ...attached, ...(goesOn ? { teamGoesOn: true } : {}) });
      })
      .catch((err: unknown) => {
        deps.sendJson(res, err instanceof VoiceBoothTakeNotFoundError ? 404 : 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return true;
  }

  if (pathname.startsWith("/api/voice-booth/audio/") && (req.method === "GET" || req.method === "HEAD")) {
    const rest = pathname.slice("/api/voice-booth/audio/".length).split("/");
    if (rest.length !== 2 && rest.length !== 3) {
      deps.sendJson(res, 400, { error: "Invalid voice booth audio path." });
      return true;
    }
    const filmId = safeDecodeURIComponent(rest[0]);
    const fileName = safeDecodeURIComponent(rest[rest.length - 1]);
    const takeId = rest.length === 3 ? safeDecodeURIComponent(rest[1]) : null;
    const validName = fileName !== null && (takeId !== null ? TAKE_FILES.has(fileName) : LEGACY_AUDIO_FILES.has(fileName));
    if (!filmId || !fileName || !isSafeId(filmId) || !validName || (rest.length === 3 && (!takeId || !TAKE_ID.test(takeId)))) {
      deps.sendJson(res, 400, { error: "Invalid voice booth audio identifier." });
      return true;
    }
    const boothDir = path.join(resolvePackageDir(filmId), "voice-booth", ...(takeId ? ["takes", takeId] : []));
    const target = resolveInside(boothDir, fileName);
    if (!target || !fs.existsSync(target)) {
      deps.sendJson(res, 404, { error: "Voice booth audio file not found." });
      return true;
    }
    deps.serveFile(req, res, target, "audio/wav");
    return true;
  }

  return false;
}
