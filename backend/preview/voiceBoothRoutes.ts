/**
 * File Description: Studio HTTP route handlers for the Guided Voice Booth (/lines, /follow, /progress, /save, /process, /clean-narration, /said, /attach, /audio/:filmId/:takeId/:file). /save stores a raw recording on disk at once without cleaning, cutting, transcribing or using it yet; /process cleans it only after the owner allows it. /said tells before the attach which lines the owner said in other words. /follow hears a few seconds of speech on this machine for the teleprompter and keeps nothing. Recording a take only writes under voice-booth/takes/<takeId>/ and never touches a film's narration; /attach is the one explicit action that makes a take the film's narration. Every take is cleaned by the shared voice cleanup (autoTrim with Studio Polish): room tone over digital gaps, lowered breaths, crossfaded cuts and the best local denoise engine, and the report says only what really ran.
 * Inputs and outputs: HTTP requests with script text, base64 audio takes, a film narration to clean or a take to attach -> cue-tagged teleprompter decks, per-take raw/master WAV files with loudness, trim, cleanup and measured before/after metrics, and an attach result (kept earlier narration, saved, kept or out-of-date word timings). A cleaned take is recognised in the background (takeWords.ts), so /attach finds its words ready and never blocks the server.
 * The routes only read, check, call and answer: the cleaning of a take is in backend/audio/voiceBooth/cleanTake.ts, the attaching of a take in attachTake.ts, the lines of a film in filmLines.ts and the shapes of the answers in boothTypes.ts.
 * Used by: backend/server/studioServer.ts and backend/voiceBoothRoutes.test.ts.
 */

import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { ownVoiceState } from "../ownVoice";
import { voiceBoothTakesDir } from "../audio/voiceBooth/attachedTake";
import { type BoothChild } from "../audio/voiceBooth/childRun";
import { followVoiceStatus, getReadyToFollow, hearVoice, stopFollowing } from "../audio/voiceBooth/followVoice";
import { recogniseInBackground, setRecognitionAside } from "../audio/voiceBooth/takeWords";
import { allLinesToRecord, shortLines } from "../audio/voiceBooth/filmLines";
import { pendingRawTake, shapeTakes } from "../audio/voiceBooth/recordedTakes";
import { VoiceBoothNarrationNotFoundError, cleanFilmNarration, cleaningNow, processSavedVoiceBoothTake, processVoiceBoothTake, restoreRestart, saveVoiceBoothTake, takeFolder } from "../audio/voiceBooth/cleanTake";
import { VoiceBoothTakeNotFoundError, attachVoiceBoothTake, hearTake, whatWasSaid } from "../audio/voiceBooth/attachTake";
import { TAKE_ID } from "../audio/voiceBooth/boothTypes";
import { isSafeId, readJsonBody, resolveInside, safeDecodeURIComponent } from "../studioRequest";
import { shapeTakeOf } from "../team/recordedAnswer";
import { teamRunner } from "../team/studioTeam";
import type { TeamRunner } from "../team/teamRunner";
import { resolvePackageDir } from "../videoPackageLoader";

/** Shared Studio route helper callbacks injected from editor/vite.config.ts. */
export interface VoiceBoothRouteDeps {
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string, contentType: string) => void;
  /** Replaces the local recogniser child; tests inject a stand-in. */
  recogniser?: BoothChild;
  /** Replaces the shared team runner; tests inject a stand-in. */
  team?: TeamRunner;
}

// Plain message and HTTP status for Voice Booth storage/attach failures (including disk full).
function voiceBoothErrorReply(err: unknown, notFoundStatus = 404): { status: number; error: string } {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  const message = err instanceof Error ? err.message : String(err);
  if (code === "ENOSPC" || /\bENOSPC\b|no space left on device/i.test(message)) {
    return { status: 507, error: "Your disk is full. Free up disk space, then try again." };
  }
  if (err instanceof VoiceBoothTakeNotFoundError || err instanceof VoiceBoothNarrationNotFoundError) {
    return { status: notFoundStatus, error: message };
  }
  return { status: 400, error: message };
}

const MAX_AUDIO_JSON_BYTES = 48 * 1024 * 1024;
/** Room for about 15 s of 16 kHz speech as base64; the teleprompter sends about 4 s. */
const MAX_FOLLOW_JSON_BYTES = 640 * 1024;
const TAKE_FILES = new Set(["raw.wav", "master.wav"]);
/** Flat file names written by earlier Booth versions; still served so old sessions keep playing. */
const LEGACY_AUDIO_FILES = new Set([
  "long-raw.wav",
  "long-master.wav",
  "short-raw.wav",
  "short-master.wav",
]);

/** Films actively recording in the Voice Booth right now -> expiry epoch ms so a closed tab never sticks. */
const recordingUntil = new Map<string, number>();
const RECORDING_TTL_MS = 60_000;

/** True while the owner is actively recording in the Voice Booth for `filmId`. */
export function isRecordingFilm(filmId: string): boolean {
  const until = recordingUntil.get(filmId);
  if (until === undefined) return false;
  if (Date.now() > until) {
    recordingUntil.delete(filmId);
    return false;
  }
  return true;
}

// Updates whether `filmId` is actively recording in the Voice Booth.
function setRecordingFilm(filmId: string, active: boolean): void {
  if (active) recordingUntil.set(filmId, Date.now() + RECORDING_TTL_MS);
  else recordingUntil.delete(filmId);
}


// Handles /lines, /follow, /progress, /process, /clean-narration, /said, /attach, and /audio/:filmId/:takeId/:file routes.
export function handleVoiceBoothRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: VoiceBoothRouteDeps,
): boolean {
  const pathname = url.split("?")[0];

  // The lines of a film's script that the owner's own voice does not have yet; none for a film another voice speaks. And whether the film has a narration at all, which a take could replace.
  if (pathname === "/api/voice-booth/lines" && req.method === "GET") {
    const filmId = new URL(req.url ?? url, "http://localhost").searchParams.get("filmId") ?? "";
    if (!isSafeId(filmId)) {
      deps.sendJson(res, 400, { error: "Expected a valid filmId." });
      return true;
    }
    const pkgDir = resolvePackageDir(filmId);
    deps.sendJson(res, 200, {
      linesToRecord: ownVoiceState(pkgDir)?.state === "timed" ? allLinesToRecord(pkgDir) : [],
      voiced: fs.existsSync(path.join(pkgDir, "voiceover.wav")),
      shortVoiced: fs.existsSync(path.join(pkgDir, "reel", "voiceover.wav")),
      shortLines: shortLines(pkgDir),
      rawTake: pendingRawTake(pkgDir, filmId, "long"),
      shortRawTake: pendingRawTake(pkgDir, filmId, "short"),
      takes: shapeTakes(pkgDir, filmId, "long"),
      shortTakes: shapeTakes(pkgDir, filmId, "short"),
    });
    return true;
  }

  // What the clean-up of a film's new take does now; null before it begins and once it is over.
  if (pathname === "/api/voice-booth/progress" && req.method === "GET") {
    deps.sendJson(res, 200, { step: cleaningNow.get(new URL(req.url ?? url, "http://localhost").searchParams.get("filmId") ?? "") ?? null });
    return true;
  }

  // Heartbeat from the Voice Booth while recording is active so another Studio window cannot delete the film mid-take.
  if (pathname === "/api/voice-booth/recording" && req.method === "POST") {
    void readJsonBody(req, 4 * 1024)
      .then((body: unknown) => {
        const payload = (body ?? {}) as { filmId?: unknown; active?: unknown };
        if (typeof payload.filmId !== "string" || !isSafeId(payload.filmId) || typeof payload.active !== "boolean") {
          deps.sendJson(res, 400, { error: "Expected a valid filmId and active flag." });
          return;
        }
        setRecordingFilm(payload.filmId, payload.active);
        deps.sendJson(res, 200, { ok: true, recording: payload.active });
      })
      .catch((err: unknown) => {
        deps.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      });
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

  if (pathname === "/api/voice-booth/save" && req.method === "POST") {
    void readJsonBody(req, MAX_AUDIO_JSON_BYTES)
      .then(async (body: unknown) => {
        const payload = body as {
          filmId?: unknown;
          takeKind?: unknown;
          audioBase64?: unknown;
          expectedLines?: unknown;
          mimeType?: unknown;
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
        const saved = await saveVoiceBoothTake({
          filmId: payload.filmId,
          takeKind: payload.takeKind,
          audioBuffer,
          expectedLines: Array.isArray(payload.expectedLines) && payload.expectedLines.every((line) => typeof line === "string")
            ? payload.expectedLines : undefined,
          mimeType: typeof payload.mimeType === "string" ? payload.mimeType : undefined,
        });
        (deps.team ?? teamRunner()).reconsider(payload.filmId);
        deps.sendJson(res, 200, saved);
      })
      .catch((err: unknown) => {
        const reply = voiceBoothErrorReply(err);
        deps.sendJson(res, reply.status, { error: reply.error });
      });
    return true;
  }

  if (pathname === "/api/voice-booth/process" && req.method === "POST") {
    void readJsonBody(req, MAX_AUDIO_JSON_BYTES)
      .then(async (body: unknown) => {
        const payload = body as {
          filmId?: unknown;
          takeKind?: unknown;
          takeId?: unknown;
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
        if (typeof payload.takeId === "string") {
          if (!TAKE_ID.test(payload.takeId)) {
            deps.sendJson(res, 400, { error: "Expected a valid takeId." });
            return;
          }
          setRecognitionAside();
          const result = await processSavedVoiceBoothTake({
            filmId: payload.filmId,
            takeKind: payload.takeKind,
            takeId: payload.takeId,
            roomNoiseMode: payload.roomNoiseMode === "busy" ? "busy" : "quiet",
            useWhisper: payload.useWhisper !== false,
          });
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
        const reply = voiceBoothErrorReply(err);
        deps.sendJson(res, reply.status, { error: reply.error });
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
        const attached = await attachVoiceBoothTake({ filmId: payload.filmId, takeId: payload.takeId, recogniser: deps.recogniser, ...(typeof payload.script === "string" ? { readScript: payload.script } : {}), asSpoken: payload.asSpoken === true, onlyScript: payload.asSpoken === true });
        const runner = deps.team ?? teamRunner();
        const readyForTeam = payload.asSpoken === true && attached.captions.status !== "waiting" && !attached.linesToRecord?.length;
        const team = readyForTeam
          ? await runner.startWithAcceptedVoice(payload.filmId, attached.takeKind, (film, shape) => shapeTakeOf(film, shape, { recogniser: deps.recogniser }))
          : { started: false, continued: false };
        if (!team.continued) runner.reconsider(payload.filmId);
        deps.sendJson(res, 200, {
          ...attached,
          ...(team.continued ? { teamGoesOn: true } : {}),
          ...(team.started ? { teamStarted: true } : {}),
          ...(team.refused ? { teamRefused: team.refused } : {}),
        });
      })
      .catch((err: unknown) => {
        const reply = voiceBoothErrorReply(err);
        deps.sendJson(res, reply.status, { error: reply.error });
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
    const boothDir = takeId ? voiceBoothTakesDir(resolvePackageDir(filmId), takeId) : path.join(resolvePackageDir(filmId), "voice-booth");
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
