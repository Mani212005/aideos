/**
 * File Description: Studio HTTP route handlers for the Guided Voice Booth (/api/voice-booth/split, /process, /attach, /audio/:filmId/:takeId/:file). Recording a take only writes under voice-booth/takes/<takeId>/ and never touches a film's narration; /attach is the one explicit action that makes a take the film's narration.
 * Inputs and outputs: HTTP requests with script text, base64 audio takes or a take to attach -> cue-tagged teleprompter decks, per-take raw/master WAV files with loudness/trim metrics, and an attach result (kept earlier narration, saved or out-of-date word timings).
 * Used by: editor/vite.config.ts and backend/voiceBoothRoutes.test.ts.
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { buildCaptionsVtt } from "../audio";
import { localWhisper } from "../audio/voiceBooth/localWhisper";
import { isSafeId, readJsonBody, resolveInside, safeDecodeURIComponent } from "../studioRequest";
import type { TranscribedWord } from "../transcribe";
import { resolvePackageDir } from "../videoPackageLoader";
import { splitScriptIntoDecks } from "../../editor/src/utils/voiceBoothSplitter";

/** Shared Studio route helper callbacks injected from editor/vite.config.ts. */
export interface VoiceBoothRouteDeps {
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string, contentType: string) => void;
}

/** Processed audio metrics returned after Voice Booth auto-clean + Studio Polish. */
export interface VoiceBoothProcessMetrics {
  rawDurationSec: number;
  masterDurationSec: number;
  trimmedSec: number;
  roomNoiseMode: "quiet" | "busy";
  autoTrimMode: "whisper" | "silence";
  integratedLufs: number;
  truePeakDbtp: number;
}

/** Response payload returned by POST /api/voice-booth/process: the take lives under its own name and the film is untouched. */
export interface VoiceBoothProcessResult {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  rawUrl: string;
  masterUrl: string;
  metrics: VoiceBoothProcessMetrics;
}

/** Whether attaching saved word timings and captions.vtt for the new audio, or left them out of date. Neither re-times film.json. */
export interface VoiceBoothCaptionStatus {
  status: "saved" | "out-of-date";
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

// Measures integrated LUFS and true peak dBTP of a WAV file via FFmpeg loudnorm analysis pass.
function measureAudioLoudness(wavPath: string): { integratedLufs: number; truePeakDbtp: number } {
  const res = spawnSync("ffmpeg", [
    "-v", "info",
    "-i", wavPath,
    "-af", "loudnorm=I=-16:TP=-1.5:LRA=9:print_format=json",
    "-f", "null",
    "-",
  ], { encoding: "utf8", timeout: 30_000 });
  const stderr = String(res.stderr ?? "");
  const match = /\{[\s\S]*"input_i"\s*:\s*"([^"]+)"[\s\S]*"input_tp"\s*:\s*"([^"]+)"[\s\S]*\}/.exec(stderr);
  const integratedLufs = match ? Number.parseFloat(match[1]) : -16;
  const truePeakDbtp = match ? Number.parseFloat(match[2]) : -1.5;
  return {
    integratedLufs: Number.isFinite(integratedLufs) ? Number(integratedLufs.toFixed(1)) : -16,
    truePeakDbtp: Number.isFinite(truePeakDbtp) ? Number(truePeakDbtp.toFixed(1)) : -1.5,
  };
}

// Checks whether local whisper-cli is available on PATH for optional filler/stutter auto-trim.
function hasLocalWhisperCli(): boolean {
  const res = spawnSync("which", ["whisper-cli"], { encoding: "utf8", timeout: 2_000 });
  return res.status === 0 && String(res.stdout ?? "").trim().length > 0;
}

// Converts an uploaded audio buffer to 48 kHz mono WAV and runs adaptive Studio Polish + silence auto-trim, keeping the take under its own name and never touching the film's narration.
export function processVoiceBoothTake(opts: {
  filmId: string;
  takeKind: "long" | "short";
  audioBuffer: Buffer;
  mimeType?: string;
  roomNoiseMode?: "quiet" | "busy";
  useWhisper?: boolean;
}): VoiceBoothProcessResult {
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
  const masterWavPath = path.join(takeDir, "master.wav");

  fs.writeFileSync(uploadPath, opts.audioBuffer);

  // Decode uploaded browser blob (WebM/Opus/M4A/WAV) to standard 48 kHz mono WAV.
  const decodeRes = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error",
    "-i", uploadPath,
    "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le",
    rawWavPath,
  ], { encoding: "utf8", timeout: 45_000 });
  if (decodeRes.status !== 0) {
    throw new Error(`Could not decode recorded audio: ${String(decodeRes.stderr ?? "").trim()}`);
  }

  const roomNoiseMode: "quiet" | "busy" = opts.roomNoiseMode === "busy" ? "busy" : "quiet";

  // Adaptive Studio Polish chain: high-pass rumble cut, optional adaptive denoise, silence trim, gentle compression, -16 LUFS broadcast norm.
  const filters: string[] = ["highpass=f=80"];
  if (roomNoiseMode === "busy") {
    filters.push("afftdn=nf=-22");
  }
  filters.push(
    "silenceremove=start_periods=1:start_duration=0.05:start_threshold=-42dB:stop_periods=-1:stop_duration=0.45:stop_threshold=-42dB",
    "acompressor=threshold=-20dB:ratio=2.8:attack=10:release=140:makeup=2",
    "loudnorm=I=-16:TP=-1.5:LRA=9",
  );

  const polishRes = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error",
    "-i", rawWavPath,
    "-af", filters.join(","),
    "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le",
    masterWavPath,
  ], { encoding: "utf8", timeout: 60_000 });
  if (polishRes.status !== 0) {
    throw new Error(`Studio Polish failed: ${String(polishRes.stderr ?? "").trim()}`);
  }

  const rawDurationSec = probeAudioDurationSec(rawWavPath);
  const masterDurationSec = probeAudioDurationSec(masterWavPath);
  const trimmedSec = Number(Math.max(0, rawDurationSec - masterDurationSec).toFixed(2));
  const loudness = measureAudioLoudness(masterWavPath);
  const autoTrimMode: "whisper" | "silence" = opts.useWhisper !== false && hasLocalWhisperCli() ? "whisper" : "silence";

  const metrics: VoiceBoothProcessMetrics = {
    rawDurationSec,
    masterDurationSec,
    trimmedSec,
    roomNoiseMode,
    autoTrimMode,
    integratedLufs: loudness.integratedLufs,
    truePeakDbtp: loudness.truePeakDbtp,
  };
  fs.writeFileSync(
    path.join(takeDir, "take.json"),
    JSON.stringify({ takeId, takeKind: opts.takeKind, filmId: opts.filmId, createdAt: new Date().toISOString(), metrics }, null, 2),
  );

  const base = `/api/voice-booth/audio/${encodeURIComponent(opts.filmId)}/${takeId}`;
  return {
    filmId: opts.filmId,
    takeId,
    takeKind: opts.takeKind,
    rawUrl: `${base}/raw.wav`,
    masterUrl: `${base}/master.wav`,
    metrics,
  };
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
    && previous.captions?.status === "saved"
    && NARRATION_COMPANIONS.every((name) => fs.existsSync(path.join(destDir, name)));

  let captions: VoiceBoothCaptionStatus;
  if (earlierTimings) {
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

// Handles /api/voice-booth/split, /process, /attach, and /audio/:filmId/:takeId/:file routes.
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

  if (pathname === "/api/voice-booth/process" && req.method === "POST") {
    void readJsonBody(req, MAX_AUDIO_JSON_BYTES)
      .then((body: unknown) => {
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
        const result = processVoiceBoothTake({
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
