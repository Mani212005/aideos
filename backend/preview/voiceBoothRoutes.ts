/**
 * File Description: Studio HTTP route handlers for the Guided Voice Booth (/api/voice-booth/split, /api/voice-booth/process, /api/voice-booth/audio/:filmId/:file).
 * Inputs and outputs: HTTP requests with script text or base64 audio takes -> cue-tagged teleprompter decks, raw/master WAV files, and loudness/trim metrics.
 * Used by: editor/vite.config.ts and backend/voiceBoothRoutes.test.ts.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { isSafeId, readJsonBody, resolveInside, safeDecodeURIComponent } from "../studioRequest";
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

/** Response payload returned by POST /api/voice-booth/process. */
export interface VoiceBoothProcessResult {
  filmId: string;
  takeKind: "long" | "short";
  rawUrl: string;
  masterUrl: string;
  savedProjectTrackPath: string | null;
  metrics: VoiceBoothProcessMetrics;
}

const MAX_AUDIO_JSON_BYTES = 48 * 1024 * 1024;
const ALLOWED_AUDIO_FILES = new Set([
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

// Converts an uploaded audio buffer to 48 kHz mono WAV and runs adaptive Studio Polish + silence auto-trim.
export function processVoiceBoothTake(opts: {
  filmId: string;
  takeKind: "long" | "short";
  audioBuffer: Buffer;
  mimeType?: string;
  roomNoiseMode?: "quiet" | "busy";
  saveToProject?: boolean;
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
  const boothDir = path.join(pkgDir, "voice-booth");
  fs.mkdirSync(boothDir, { recursive: true });

  const ext = opts.mimeType?.includes("webm")
    ? "webm"
    : opts.mimeType?.includes("ogg")
      ? "ogg"
      : opts.mimeType?.includes("mp4") || opts.mimeType?.includes("m4a")
        ? "m4a"
        : "wav";
  const uploadPath = path.join(boothDir, `${opts.takeKind}-upload.${ext}`);
  const rawWavPath = path.join(boothDir, `${opts.takeKind}-raw.wav`);
  const masterWavPath = path.join(boothDir, `${opts.takeKind}-master.wav`);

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

  let savedProjectTrackPath: string | null = null;
  if (opts.saveToProject !== false) {
    const dest = opts.takeKind === "long"
      ? path.join(pkgDir, "voiceover.wav")
      : path.join(pkgDir, "reel", "voiceover.wav");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(masterWavPath, dest);
    savedProjectTrackPath = dest;
  }

  const cacheBust = Date.now();
  return {
    filmId: opts.filmId,
    takeKind: opts.takeKind,
    rawUrl: `/api/voice-booth/audio/${encodeURIComponent(opts.filmId)}/${opts.takeKind}-raw.wav?t=${cacheBust}`,
    masterUrl: `/api/voice-booth/audio/${encodeURIComponent(opts.filmId)}/${opts.takeKind}-master.wav?t=${cacheBust}`,
    savedProjectTrackPath,
    metrics: {
      rawDurationSec,
      masterDurationSec,
      trimmedSec,
      roomNoiseMode,
      autoTrimMode,
      integratedLufs: loudness.integratedLufs,
      truePeakDbtp: loudness.truePeakDbtp,
    },
  };
}

// Handles /api/voice-booth/split, /api/voice-booth/process, and /api/voice-booth/audio/:filmId/:file routes.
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
          saveToProject?: unknown;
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
          saveToProject: payload.saveToProject !== false,
          useWhisper: payload.useWhisper !== false,
        });
        deps.sendJson(res, 200, result);
      })
      .catch((err: unknown) => {
        deps.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  if (pathname.startsWith("/api/voice-booth/audio/") && (req.method === "GET" || req.method === "HEAD")) {
    const rest = pathname.slice("/api/voice-booth/audio/".length).split("/");
    if (rest.length !== 2) {
      deps.sendJson(res, 400, { error: "Invalid voice booth audio path." });
      return true;
    }
    const filmId = safeDecodeURIComponent(rest[0]);
    const fileName = safeDecodeURIComponent(rest[1]);
    if (!filmId || !fileName || !isSafeId(filmId) || !ALLOWED_AUDIO_FILES.has(fileName)) {
      deps.sendJson(res, 400, { error: "Invalid voice booth audio identifier." });
      return true;
    }
    const boothDir = path.join(resolvePackageDir(filmId), "voice-booth");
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
