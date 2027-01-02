/**
 * File Description: Cleans a Voice Booth take: runs the shared clean-up in a child process for a recording or for the narration a film already uses, measures the loudness of the master, says in plain sentences what ran, cleans a take again from its raw recording when a restart is brought back or false starts remain, and gives the folder of a take.
 * Inputs and outputs: a film id, an audio buffer or a take id and the child to run -> a take folder with raw.wav, master.wav and take.json, and the result the routes answer with.
 * Used by: backend/preview/voiceBoothRoutes.ts and the attach code of the Voice Booth.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { oneLine } from "../../storyScript";
import { voiceBoothTakesDir } from "./attachedTake";
import { falseStarts } from "./falseStarts";
import { cliChild, probeAudioDurationSecAsync, runAsync, runAsyncOutput, type BoothChild } from "./childRun";
import { recordedTakes } from "./recordedTakes";
import { CLEANUP_STEPS, type CleanupStep, type TrimReport } from "./trimPlan";
import type { CleanlinessMetrics } from "./voiceContinuity";
import { filmLines } from "./filmLines";
import { TAKE_ID, VOICE_CLEANUP_TIMEOUT_MS, VoiceBoothTakeNotFoundError, type VoiceBoothCleanup, type VoiceBoothProcessMetrics, type VoiceBoothProcessResult, type VoiceBoothSavedTake } from "./boothTypes";
import { isSafeId } from "../../studioRequest";
import { teamRunner } from "../../team/studioTeam";
import { resolvePackageDir } from "../../videoPackageLoader";
import { sha256File } from "../../sha256";

// Measures integrated LUFS and true peak dBTP of a WAV file with the FFmpeg loudnorm analysis pass, without blocking the event loop. A run that fails or prints no finite reading is refused, never filled in.
async function measureAudioLoudness(wavPath: string): Promise<{ integratedLufs: number; truePeakDbtp: number }> {
  const { stderr } = await runAsyncOutput("ffmpeg", ["-hide_banner", "-nostats", "-nostdin", "-v", "info", "-i", wavPath, "-af", "loudnorm=I=-16:TP=-1.5:LRA=9:print_format=json", "-f", "null", "-"],
    { timeoutMs: 120_000 }, "Measuring the loudness of the cleaned take");
  const match = /\{[\s\S]*"input_i"\s*:\s*"([^"]+)"[\s\S]*"input_tp"\s*:\s*"([^"]+)"[\s\S]*\}/.exec(stderr);
  const integratedLufs = match ? Number.parseFloat(match[1]) : Number.NaN;
  const truePeakDbtp = match ? Number.parseFloat(match[2]) : Number.NaN;
  if (!Number.isFinite(integratedLufs) || !Number.isFinite(truePeakDbtp)) {
    throw new Error(`Could not measure the loudness of the cleaned take: ffmpeg gave ${match ? `${match[1]} LUFS and ${match[2]} dBTP` : "no loudness reading"}.`);
  }
  return { integratedLufs: Number(integratedLufs.toFixed(1)), truePeakDbtp: Number(truePeakDbtp.toFixed(1)) };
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
export const cleaningNow = new Map<string, CleanupStep>();

// Writes a take metadata file atomically so an interrupted write never corrupts take.json.
async function writeTakeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const staging = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.promises.writeFile(staging, JSON.stringify(data, null, 2));
    await fs.promises.rename(staging, filePath);
  } catch (err) {
    await fs.promises.rm(staging, { force: true }).catch(() => {});
    throw err;
  }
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
    throw new Error(err instanceof SyntaxError ? "Voice cleanup printed an unreadable report." : err instanceof Error ? err.message : String(err), { cause: err });
  } finally {
    cleaningNow.delete(opts.filmId);
  }

  const report = result.report;
  const rawDurationSec = await probeAudioDurationSecAsync(rawWavPath);
  const masterDurationSec = await probeAudioDurationSecAsync(masterWavPath);
  const loudness = await measureAudioLoudness(masterWavPath).catch((err: unknown) => {
    fs.rmSync(masterWavPath, { force: true });
    throw err;
  });
  const metrics: VoiceBoothProcessMetrics = {
    rawDurationSec,
    masterDurationSec,
    trimmedSec: Number(Math.max(0, rawDurationSec - masterDurationSec).toFixed(2)),
    roomNoiseMode: opts.roomNoiseMode,
    integratedLufs: loudness.integratedLufs,
    truePeakDbtp: loudness.truePeakDbtp,
    cleanup: cleanupRecord(report),
    measured: result.measured,
  };
  await writeTakeJsonAtomic(
    path.join(opts.takeDir, "take.json"),
    {
      takeId: opts.takeId, takeKind: opts.takeKind, filmId: opts.filmId, source: opts.source, state: "processed",
      createdAt: new Date().toISOString(), ...opts.extra, metrics,
    },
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
export async function restoreRestart(filmId: string, takeKind: "long" | "short", takeId: string, start: number): Promise<VoiceBoothProcessResult> {
  const root = voiceBoothTakesDir(resolvePackageDir(filmId));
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
export function takeWithoutFalseStarts(filmId: string, takeId: string, words: ReadonlyArray<{ word: string }> | undefined): Promise<string> {
  const root = voiceBoothTakesDir(resolvePackageDir(filmId)), source = path.join(root, takeId), lines = filmLines(resolvePackageDir(filmId));
  const running = cleaningAgain.get(source);
  if (running) return running;
  const again = async (): Promise<string> => {
    const file = path.join(source, "edits.json");
    if (!takeId.startsWith("long-") || !words?.length || !fs.existsSync(file) || !fs.existsSync(path.join(source, "raw.wav"))) return takeId;
    const { expectedLines, restoredStarts } = JSON.parse(await fs.promises.readFile(file, "utf8")) as { expectedLines: string[]; restoredStarts: number[] };
    const take: VoiceBoothProcessResult & { createdAt: string } = JSON.parse(await fs.promises.readFile(path.join(source, "take.json"), "utf8"));
    if (take.source !== "recording" || restoredStarts.length > 0 || oneLine(expectedLines.join(" ")) === oneLine(lines.join(" ")) || falseStarts(words, lines).length === 0) return takeId;
    const done = recordedTakes(resolvePackageDir(filmId)).find(({ cleanedFrom, raw }) => !raw && cleanedFrom === takeId);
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

// Saves a recorded or uploaded take onto disk right away (upload.<ext>, edits.json, decoded 48 kHz mono raw.wav, and state:"raw" take.json) without cleaning, cutting, transcribing or touching the film's narration.
export async function saveVoiceBoothTake(opts: {
  filmId: string;
  takeKind: "long" | "short";
  audioBuffer: Buffer;
  expectedLines?: string[];
  mimeType?: string;
}): Promise<VoiceBoothSavedTake> {
  if (!isSafeId(opts.filmId)) {
    throw new Error("Invalid filmId");
  }
  if (opts.audioBuffer.length < 44) {
    throw new Error("Recorded audio payload is empty or too short");
  }

  const pkgDir = resolvePackageDir(opts.filmId);
  const { takeId, takeDir } = createTakeDir(voiceBoothTakesDir(pkgDir), opts.takeKind);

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

  // Decode uploaded browser blob (WebM/Opus/M4A/WAV) to standard 48 kHz mono WAV so the owner can hear the raw take directly.
  try {
    await runAsync("ffmpeg", ["-y", "-loglevel", "error", "-i", uploadPath, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", rawWavPath],
      { timeoutMs: 120_000 }, "Decoding the recording");
  } catch (err) {
    throw new Error(`Could not decode recorded audio: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }

  const rawDurationSec = await probeAudioDurationSecAsync(rawWavPath);
  const createdAt = new Date().toISOString();
  await writeTakeJsonAtomic(path.join(takeDir, "take.json"), {
    takeId,
    takeKind: opts.takeKind,
    filmId: opts.filmId,
    source: "recording",
    state: "raw",
    createdAt,
    rawDurationSec,
  });

  const base = `/api/voice-booth/audio/${encodeURIComponent(opts.filmId)}/${takeId}`;
  return {
    filmId: opts.filmId,
    takeId,
    takeKind: opts.takeKind,
    source: "recording",
    state: "raw",
    createdAt,
    rawUrl: `${base}/raw.wav`,
    rawDurationSec,
  };
}

/** In-flight processing runs for saved raw takes so two clicks never race on master.wav. */
const processingSaved = new Map<string, Promise<VoiceBoothProcessResult>>();

// Processes an already-saved raw take after the owner allows it. Raw files stay untouched; a take that was already processed is returned as it is without rewriting master.wav.
export async function processSavedVoiceBoothTake(opts: {
  filmId: string;
  takeKind: "long" | "short";
  takeId: string;
  roomNoiseMode?: "quiet" | "busy";
  useWhisper?: boolean;
  child?: BoothChild;
}): Promise<VoiceBoothProcessResult> {
  if (!isSafeId(opts.filmId)) throw new Error("Invalid filmId");
  if (!TAKE_ID.test(opts.takeId) || !opts.takeId.startsWith(`${opts.takeKind}-`)) {
    throw new Error("Invalid takeId");
  }
  const pkgDir = resolvePackageDir(opts.filmId);
  const takeDir = voiceBoothTakesDir(pkgDir, opts.takeId);
  const rawWavPath = path.join(takeDir, "raw.wav");
  const masterWavPath = path.join(takeDir, "master.wav");
  const takeJsonPath = path.join(takeDir, "take.json");
  if (!fs.existsSync(rawWavPath)) {
    throw new VoiceBoothTakeNotFoundError(`Take ${opts.takeId} was not found for ${opts.filmId}.`);
  }

  // Takes that were already processed stay as they are.
  if (fs.existsSync(masterWavPath) && fs.existsSync(takeJsonPath)) {
    try {
      const existing = JSON.parse(await fs.promises.readFile(takeJsonPath, "utf8")) as {
        source?: "recording" | "film-narration";
        metrics?: VoiceBoothProcessMetrics;
      };
      if (existing.metrics) {
        const base = `/api/voice-booth/audio/${encodeURIComponent(opts.filmId)}/${opts.takeId}`;
        return {
          filmId: opts.filmId,
          takeId: opts.takeId,
          takeKind: opts.takeKind,
          source: existing.source === "film-narration" ? "film-narration" : "recording",
          rawUrl: `${base}/raw.wav`,
          masterUrl: `${base}/master.wav`,
          metrics: existing.metrics,
        };
      }
    } catch {
      // Unreadable metadata falls through to clean from raw.wav.
    }
  }

  const running = processingSaved.get(takeDir);
  if (running) return running;

  const job = (async (): Promise<VoiceBoothProcessResult> => {
    let createdAt: string | undefined;
    try {
      const saved = JSON.parse(await fs.promises.readFile(takeJsonPath, "utf8")) as { createdAt?: unknown };
      if (typeof saved.createdAt === "string" && saved.createdAt) createdAt = saved.createdAt;
    } catch {
      // No saved metadata; cleanTake writes a fresh timestamp.
    }
    return cleanTake({
      filmId: opts.filmId,
      takeId: opts.takeId,
      takeKind: opts.takeKind,
      takeDir,
      source: "recording",
      roomNoiseMode: opts.roomNoiseMode === "busy" ? "busy" : "quiet",
      useWhisper: opts.useWhisper !== false,
      keepTiming: false,
      child: opts.child,
      extra: createdAt ? { createdAt } : undefined,
    });
  })().finally(() => processingSaved.delete(takeDir));

  processingSaved.set(takeDir, job);
  return job;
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
  const saved = await saveVoiceBoothTake({
    filmId: opts.filmId,
    takeKind: opts.takeKind,
    audioBuffer: opts.audioBuffer,
    expectedLines: opts.expectedLines,
    mimeType: opts.mimeType,
  });
  return processSavedVoiceBoothTake({
    filmId: opts.filmId,
    takeKind: opts.takeKind,
    takeId: saved.takeId,
    roomNoiseMode: opts.roomNoiseMode,
    useWhisper: opts.useWhisper,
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
  const pkgDir = resolvePackageDir(opts.filmId);
  const narrationPath = path.join(opts.takeKind === "long" ? pkgDir : path.join(pkgDir, "reel"), "voiceover.wav");
  const relNarration = opts.takeKind === "long" ? "voiceover.wav" : "reel/voiceover.wav";
  if (!fs.existsSync(narrationPath)) {
    throw new VoiceBoothNarrationNotFoundError(`${opts.filmId} has no ${relNarration} to clean.`);
  }
  const sourceSha256 = sha256File(narrationPath);
  const { takeId, takeDir } = createTakeDir(voiceBoothTakesDir(pkgDir), opts.takeKind);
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
export function takeFolder(take: VoiceBoothProcessResult): string {
  return voiceBoothTakesDir(resolvePackageDir(take.filmId), take.takeId);
}
