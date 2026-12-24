/**
 * File Description: Studio HTTP route handlers for the Guided Voice Booth (/api/voice-booth/split, /follow, /process, /clean-narration, /attach, /audio/:filmId/:takeId/:file). /follow hears a few seconds of speech on this machine for the teleprompter and keeps nothing. Recording a take only writes under voice-booth/takes/<takeId>/ and never touches a film's narration; /attach is the one explicit action that makes a take the film's narration. Every take is cleaned by the shared voice cleanup (autoTrim with Studio Polish): room tone over digital gaps, lowered breaths, crossfaded cuts and the best local denoise engine, and the report says only what really ran.
 * Inputs and outputs: HTTP requests with script text, base64 audio takes, a film narration to clean or a take to attach -> cue-tagged teleprompter decks, per-take raw/master WAV files with loudness, trim, cleanup and measured before/after metrics, and an attach result (kept earlier narration, saved, kept or out-of-date word timings).
 * Used by: editor/vite.config.ts and backend/voiceBoothRoutes.test.ts.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { buildCaptionsVtt } from "../audio";
import { followVoiceStatus, getReadyToFollow, hearVoice, stopFollowing } from "../audio/voiceBooth/followVoice";
import { localWhisper } from "../audio/voiceBooth/localWhisper";
import type { TrimReport } from "../audio/voiceBooth/trimPlan";
import type { CleanlinessMetrics } from "../audio/voiceBooth/voiceContinuity";
import { REPO_ROOT } from "../paths";
import { isSafeId, readJsonBody, resolveInside, safeDecodeURIComponent } from "../studioRequest";
import type { TranscribedWord } from "../transcribe";
import { resolvePackageDir } from "../videoPackageLoader";
import { splitScriptIntoDecks } from "../../editor/src/utils/voiceBoothSplitter";

/** Shared Studio route helper callbacks injected from editor/vite.config.ts. */
export interface VoiceBoothRouteDeps {
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string, contentType: string) => void;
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
  /** Word alignment used for the edit: local whisper-cli, or none (cuts from pauses only). */
  alignment: "whisper-cli" | "none";
  /** Why whisper-cli did not run on this machine. */
  alignmentSkipped?: string;
  /** Cuts made in the take; each one is crossfaded. */
  cuts: number;
  /** Longest crossfade used at a cut, in milliseconds (0 when there was no cut). */
  crossfadeMs: number;
  /** Fillers and restarts removed (whisper-cli only). */
  removedFillers: number;
  removedRetakes: number;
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
  autoTrimMode: "whisper" | "silence";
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

/** Whether attaching saved word timings and captions.vtt for the new audio, kept the earlier ones because the timing did not change, or left them out of date. None re-times film.json. */
export interface VoiceBoothCaptionStatus {
  status: "saved" | "kept" | "out-of-date";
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
}

/** Aligns a WAV to word timings; undefined means no local recognizer is available. Injected by tests. */
export type VoiceBoothAligner = (wavPath: string, durationSec: number) => TranscribedWord[] | undefined;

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

// Probes audio duration in seconds using ffprobe.
function probeAudioDurationSec(wavPath: string): number {
  const res = spawnSync("ffprobe", [
    "-v", "error",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1",
    wavPath,
  ], { encoding: "utf8", timeout: 15_000 });
  if (res.status !== 0) return 0;
  const parsed = Number.parseFloat(String(res.stdout ?? "").trim());
  return Number.isFinite(parsed) && parsed >= 0 ? Number(parsed.toFixed(2)) : 0;
}

/** Longest a child cleanup may run: whisper-cli (up to 10 min) plus the neural enhancer (up to 30 min) plus the FFmpeg passes. */
export const VOICE_CLEANUP_TIMEOUT_MS = 45 * 60_000;

/** The program that runs one Booth cleanup: by default the repo's own `voice-clean` CLI under tsx. Tests inject another program to prove failures and timeouts are reported. */
export interface VoiceCleanupChild {
  program: string;
  /** Arguments before the voice-clean arguments (for the default: backend/cli.ts voice-clean). */
  prefixArgs: string[];
  timeoutMs: number;
}

// The default child: `tsx backend/cli.ts voice-clean ...` from this checkout.
function defaultCleanupChild(): VoiceCleanupChild {
  return {
    program: path.join(REPO_ROOT, "node_modules", ".bin", "tsx"),
    prefixArgs: [path.join(REPO_ROOT, "backend", "cli.ts"), "voice-clean"],
    timeoutMs: VOICE_CLEANUP_TIMEOUT_MS,
  };
}

// Stops a detached child and everything it started; falls back to the child alone when it has no group of its own.
function stopProcessGroup(child: ChildProcess): void {
  try {
    if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

// Runs a program without blocking the event loop and resolves with its stdout; rejects with its stderr on failure or with a plain timeout message.
function runAsync(program: string, args: string[], timeoutMs: number, label: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // The launcher (tsx) starts the real worker as a grandchild, so the whole process group is stopped on a timeout.
    const child = spawn(program, args, { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stopProcessGroup(child);
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`${label} could not start: ${err.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const errText = Buffer.concat(stderr).toString("utf8").trim().slice(-1200);
      if (timedOut) reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)} s and was stopped.`));
      else if (code !== 0) reject(new Error(`${label} failed (${signal ? `signal ${signal}` : `exit ${code}`})${errText ? `: ${errText}` : "."}`));
      else resolve(Buffer.concat(stdout).toString("utf8"));
    });
  });
}

// Probes audio duration in seconds with ffprobe, without blocking the event loop.
async function probeAudioDurationSecAsync(wavPath: string): Promise<number> {
  try {
    const out = await runAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1", wavPath], 15_000, "ffprobe");
    const parsed = Number.parseFloat(out.trim());
    return Number.isFinite(parsed) && parsed >= 0 ? Number(parsed.toFixed(2)) : 0;
  } catch {
    return 0;
  }
}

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
  } else steps.push("Made no cuts: there were no long pauses to shorten.");
  if (report.keptTiming) {
    steps.push("Word alignment was not needed: nothing was cut.");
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
    alignment: report.transcriptSource === "whisper-cli" ? "whisper-cli" : "none",
    ...(report.whisperSkipped ? { alignmentSkipped: report.whisperSkipped } : {}),
    cuts,
    crossfadeMs: cuts ? Math.round(Math.max(...report.keptSegments.map((segment) => segment.crossfadeSec)) * 1000) : 0,
    removedFillers: report.removedFillers,
    removedRetakes: report.removedRetakes,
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
  child?: VoiceCleanupChild;
  extra?: Record<string, unknown>;
}): Promise<VoiceBoothProcessResult> {
  const rawWavPath = path.join(opts.takeDir, "raw.wav");
  const masterWavPath = path.join(opts.takeDir, "master.wav");
  const child = opts.child ?? defaultCleanupChild();
  const args = [...child.prefixArgs, rawWavPath, "--out", masterWavPath, "--booth-room", opts.roomNoiseMode,
    ...(opts.useWhisper ? [] : ["--no-whisper"]), ...(opts.keepTiming ? ["--keep-timing"] : [])];
  let result: BoothChildResult;
  try {
    const stdout = await runAsync(child.program, args, child.timeoutMs, "Voice cleanup");
    const json = stdout.slice(stdout.indexOf("{"));
    result = JSON.parse(json) as BoothChildResult;
    if (!result?.report || !result.measured || !fs.existsSync(masterWavPath)) throw new Error("Voice cleanup finished without a master take or its report.");
  } catch (err) {
    fs.rmSync(masterWavPath, { force: true });
    throw new Error(err instanceof SyntaxError ? "Voice cleanup printed an unreadable report." : err instanceof Error ? err.message : String(err));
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
    autoTrimMode: report.transcriptSource === "whisper-cli" ? "whisper" : "silence",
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

// Converts an uploaded audio buffer to 48 kHz mono WAV and runs the shared voice cleanup in a child process, keeping the upload and raw.wav as they were, writing the master under its own name and never touching the film's narration.
export async function processVoiceBoothTake(opts: {
  filmId: string;
  takeKind: "long" | "short";
  audioBuffer: Buffer;
  mimeType?: string;
  roomNoiseMode?: "quiet" | "busy";
  useWhisper?: boolean;
  child?: VoiceCleanupChild;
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

  // Decode uploaded browser blob (WebM/Opus/M4A/WAV) to standard 48 kHz mono WAV.
  try {
    await runAsync("ffmpeg", ["-y", "-loglevel", "error", "-i", uploadPath, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", rawWavPath],
      120_000, "Decoding the recording");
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

// SHA-256 of a file's bytes, used to prove which narration a cleaned take was made from.
function sha256File(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// Cleans the narration a film already uses into a new take: the film's file is only read, raw.wav is a byte copy of it, and the master keeps its exact timing so the film's word timings, captions and shot timing still fit.
export async function cleanFilmNarration(opts: {
  filmId: string;
  takeKind: "long" | "short";
  roomNoiseMode?: "quiet" | "busy";
  child?: VoiceCleanupChild;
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

/** Thrown when the take to attach does not exist, so the route answers 404 instead of 400. */
export class VoiceBoothTakeNotFoundError extends Error {}

/** The pipeline writes a narration and its timings in one run, so they are at most this far apart. */
const TIMING_WRITE_TOLERANCE_MS = 60_000;

/** Timing files a film carries beside one narration; the earlier ones are kept with it before they are replaced. */
const NARRATION_COMPANIONS = ["voiceover_words.json", "captions.vtt"] as const;

// Aligns a master take with the existing local whisper.cpp code on a scratch copy, so its recognition files never land in the take folder.
function alignWithLocalWhisper(wavPath: string, durationSec: number): TranscribedWord[] | undefined {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "voice-booth-align-"));
  try {
    const copy = path.join(scratch, "take.wav");
    fs.copyFileSync(wavPath, copy);
    return localWhisper(copy, durationSec, []);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// True when two files hold exactly the same bytes.
function sameBytes(a: string, b: string): boolean {
  return fs.statSync(a).size === fs.statSync(b).size && fs.readFileSync(a).equals(fs.readFileSync(b));
}

// True when the take was cleaned without cuts from exactly the narration now at dest and is just as long, so timings made for dest still fit it.
function cleanedFromCurrentNarration(takeDir: string, dest: string, master: string): boolean {
  if (!fs.existsSync(dest)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(takeDir, "take.json"), "utf8")) as {
      source?: unknown; sourceSha256?: unknown; metrics?: { cleanup?: { keptTiming?: unknown } };
    };
    if (meta.source !== "film-narration" || meta.metrics?.cleanup?.keptTiming !== true) return false;
    if (typeof meta.sourceSha256 !== "string" || meta.sourceSha256 !== sha256File(dest)) return false;
    return Math.abs(probeAudioDurationSec(dest) - probeAudioDurationSec(master)) <= 0.01;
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

// Makes a processed take the film's narration: keeps whatever narration was there, saves word timings and captions.vtt for the new audio when a local recognizer exists, and says so when it does not.
export function attachVoiceBoothTake(
  opts: { filmId: string; takeId: string; align?: VoiceBoothAligner },
): VoiceBoothAttachResult {
  if (!isSafeId(opts.filmId)) throw new Error("Invalid filmId");
  if (typeof opts.takeId !== "string" || !TAKE_ID.test(opts.takeId)) throw new Error("Invalid takeId");
  const takeKind: "long" | "short" = opts.takeId.startsWith("long-") ? "long" : "short";
  const pkgDir = resolvePackageDir(opts.filmId);
  const takeDir = path.join(pkgDir, "voice-booth", "takes", opts.takeId);
  const master = path.join(takeDir, "master.wav");
  if (!fs.existsSync(master)) throw new VoiceBoothTakeNotFoundError(`Take ${opts.takeId} was not found for ${opts.filmId}.`);

  const destDir = takeKind === "long" ? pkgDir : path.join(pkgDir, "reel");
  const dest = path.join(destDir, "voiceover.wav");
  const rel = (file: string): string => path.relative(pkgDir, file).split(path.sep).join("/");
  const logPath = path.join(pkgDir, "voice-booth", "attach-log.jsonl");
  const alreadyAttached = fs.existsSync(dest) && sameBytes(dest, master);
  // A take cleaned from exactly this narration without any cut keeps its timing, so the timings beside it still fit,
  // but only when those timing files belong to that narration: an earlier attach that left them out of date means they do not.
  const lastHere = lastAttachFor(logPath, rel(dest));
  const companionsFitDest = lastHere
    ? lastHere.captions?.status === "saved" || lastHere.captions?.status === "kept"
    : timingsNotOlderThanNarration(destDir, dest);
  const timingKept = !alreadyAttached && companionsFitDest && cleanedFromCurrentNarration(takeDir, dest, master)
    && NARRATION_COMPANIONS.every((name) => fs.existsSync(path.join(destDir, name)));

  // The earlier narration and its timings are copied here, once, before anything in the film is replaced.
  let keepDir: string | null = null;
  if (!alreadyAttached) {
    for (const name of ["voiceover.wav", ...NARRATION_COMPANIONS]) {
      const file = path.join(destDir, name);
      if (!fs.existsSync(file)) continue;
      if (!keepDir) {
        const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
        keepDir = path.join(pkgDir, "voice-booth", "replaced", `${stamp}-${takeKind}-${crypto.randomBytes(3).toString("hex")}`);
        fs.mkdirSync(keepDir, { recursive: true });
      }
      fs.copyFileSync(file, path.join(keepDir, name));
    }
    fs.mkdirSync(destDir, { recursive: true });
    const staging = `${dest}.attach-${process.pid}.tmp`;
    try {
      fs.copyFileSync(master, staging);
      fs.renameSync(staging, dest);
    } finally {
      fs.rmSync(staging, { force: true });
    }
  }

  // A repeat attach whose timings this take already saved keeps them instead of aligning again.
  const previous = alreadyAttached ? lastAttachFor(logPath, rel(dest)) : undefined;
  const earlierTimings = previous?.takeId === opts.takeId
    && (previous.captions?.status === "saved" || previous.captions?.status === "kept")
    && NARRATION_COMPANIONS.every((name) => fs.existsSync(path.join(destDir, name)));

  let captions: VoiceBoothCaptionStatus;
  if (timingKept) {
    const wordCount = countSavedWords(path.join(destDir, "voiceover_words.json"));
    // Timings saved for a new recording fit this copy too, but the film was not re-timed to that recording.
    captions = lastHere?.captions?.status === "saved" ? {
      status: "saved",
      ...(wordCount !== undefined ? { wordCount } : {}),
      message: savedTimingsMessage(wordCount ?? 0, true),
    } : {
      status: "kept",
      ...(wordCount !== undefined ? { wordCount } : {}),
      message: "This cleaned narration keeps the exact timing of the narration it replaces, so its word timings and captions.vtt were kept and still match. "
        + "The film does not need re-timing.",
    };
  } else if (earlierTimings && previous.captions.status === "kept") {
    captions = previous.captions;
  } else if (earlierTimings) {
    const wordCount = previous.captions.wordCount ?? 0;
    captions = { status: "saved", wordCount, message: savedTimingsMessage(wordCount, true) };
  } else {
    // Word timings for the new audio, from the existing local alignment code.
    let words: TranscribedWord[] | undefined;
    let failure: string | undefined;
    try {
      words = (opts.align ?? alignWithLocalWhisper)(master, probeAudioDurationSec(master));
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
    if (words && words.length > 0) {
      fs.writeFileSync(path.join(destDir, "voiceover_words.json"), JSON.stringify({ words }, null, 2));
      fs.writeFileSync(path.join(destDir, "captions.vtt"), buildCaptionsVtt(words));
      captions = { status: "saved", wordCount: words.length, message: savedTimingsMessage(words.length, false) };
    } else {
      const reason = failure
        ?? "No local speech recognizer (whisper-cli with a model) was found, so word timings were not made.";
      captions = {
        status: "out-of-date",
        message: `Captions are out of date. ${reason} The film still has to be re-timed or rebuilt before its captions match the new narration.`,
      };
    }
  }

  const result: VoiceBoothAttachResult = {
    filmId: opts.filmId,
    takeId: opts.takeId,
    takeKind,
    attachedPath: rel(dest),
    alreadyAttached,
    keptPreviousPath: keepDir ? rel(keepDir) : null,
    captions,
  };
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...result })}\n`);
  return result;
}

// Handles /api/voice-booth/split, /follow, /process, /clean-narration, /attach, and /audio/:filmId/:takeId/:file routes.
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
        if (typeof payload.audioBase64 !== "string" || !payload.audioBase64.trim()) {
          deps.sendJson(res, 400, { error: "Expected non-empty audioBase64 payload." });
          return;
        }
        const stripped = payload.audioBase64.includes(",")
          ? payload.audioBase64.slice(payload.audioBase64.indexOf(",") + 1)
          : payload.audioBase64;
        const audioBuffer = Buffer.from(stripped, "base64");
        const result = await processVoiceBoothTake({
          filmId: payload.filmId,
          takeKind: payload.takeKind,
          audioBuffer,
          mimeType: typeof payload.mimeType === "string" ? payload.mimeType : undefined,
          roomNoiseMode: payload.roomNoiseMode === "busy" ? "busy" : "quiet",
          useWhisper: payload.useWhisper !== false,
        });
        deps.sendJson(res, 200, result);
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
        deps.sendJson(res, 200, await cleanFilmNarration({
          filmId: payload.filmId,
          takeKind: payload.takeKind,
          roomNoiseMode: payload.roomNoiseMode === "busy" ? "busy" : "quiet",
        }));
      })
      .catch((err: unknown) => {
        deps.sendJson(res, err instanceof VoiceBoothNarrationNotFoundError ? 404 : 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return true;
  }

  if (pathname === "/api/voice-booth/attach" && req.method === "POST") {
    void readJsonBody(req, 64 * 1024)
      .then((body: unknown) => {
        const payload = body as { filmId?: unknown; takeId?: unknown };
        if (typeof payload.filmId !== "string" || !isSafeId(payload.filmId)) {
          deps.sendJson(res, 400, { error: "Expected a valid filmId." });
          return;
        }
        if (typeof payload.takeId !== "string" || !TAKE_ID.test(payload.takeId)) {
          deps.sendJson(res, 400, { error: "Expected a valid takeId." });
          return;
        }
        deps.sendJson(res, 200, attachVoiceBoothTake({ filmId: payload.filmId, takeId: payload.takeId }));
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
