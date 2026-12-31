/**
 * File Description: Thin Studio HTTP routes for dropping a raw talking clip, reading its Paper Cut list, auditioning raw vs cleaned splice audio, and toggling a cut back in or out. Every write requires an owner click in local Studio.
 * Inputs and outputs: HTTP requests under /api/raw-clip/ -> JSON { film, cutlist } or streamed WAV audio.
 * Used by: backend/server/studioServer.ts, backend/rawClip/rawClip.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { AssetRefusal, type AssetRefusalCode } from "../../assets/limits";
import { rawClipAudioPath, readRawClipCutlist, startFilmFromRawClip, toggleRawClipCut } from "../../rawClip/rawClip";
import { readStoredFilm, StaleFilmError } from "../../pipeline/filmStore";
import { filmBusyReason } from "../filmActivity";
import type { TranscribedWord } from "../../transcribe";
import { isLocalStudioPage, isOwnerClick } from "../../studioApiGuard";
import { isSafeId, readJsonBody, safeDecodeURIComponent } from "../../studioRequest";

export interface RawClipRouteDeps {
  transcript?: TranscribedWord[];
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string, contentType: string) => void;
}

function refusalStatus(code: AssetRefusalCode): number {
  switch (code) {
    case "too-large": return 413;
    case "disk-full":
    case "package-full": return 507;
    case "unsupported-type": return 415;
    case "bad-package":
    case "unknown-asset": return 404;
    case "busy":
    case "conflict": return 409;
    default: return 422;
  }
}

interface ImportJob {
  stop: AbortController;
  step: string;
  filmId?: string;
  error?: string;
}

const imports = new Map<string, ImportJob>();
const JOB_ROUTE = /^\/api\/raw-clip\/jobs\/([0-9a-f-]{36})$/;

const CUTLIST_ROUTE = /^\/api\/raw-clip\/([a-z0-9-]+)$/;
const TOGGLE_ROUTE = /^\/api\/raw-clip\/([a-z0-9-]+)\/toggle$/;
const AUDIO_ROUTE = /^\/api\/raw-clip\/audio\/([^/]+)\/(raw\.wav|master\.wav)$/;

/** Handles /api/raw-clip/* requests; returns false for any other URL so the server keeps routing. */
export function handleRawClipRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: RawClipRouteDeps,
): boolean {
  const pathname = url.split("?")[0];

  const jobMatch = JOB_ROUTE.exec(pathname);
  if (jobMatch && (req.method === "GET" || req.method === "DELETE")) {
    if (req.method === "DELETE" ? !isOwnerClick(req) : !isLocalStudioPage(req)) {
      deps.sendJson(res, 403, { error: "Open Studio on this computer." });
      return true;
    }
    const job = imports.get(jobMatch[1]);
    if (!job) {
      deps.sendJson(res, 404, { error: "This import is no longer running. Check Films before trying again." });
      return true;
    }
    if (req.method === "DELETE" && !job.filmId && !job.error) job.stop.abort();
    const film = job.filmId ? readStoredFilm(job.filmId)?.film : undefined;
    deps.sendJson(res, 200, {
      step: job.stop.signal.aborted ? "cancelled" : job.step, film,
      error: job.filmId && !film ? "The film is no longer available." : job.error,
    });
    return true;
  }

  // POST /api/raw-clip/start?filename=<name>&title=<optional>&consent=<optional>
  if (pathname === "/api/raw-clip/start" && req.method === "POST") {
    if (!isOwnerClick(req)) {
      deps.sendJson(res, 403, { error: "Only the owner can start a film from a raw clip in the Studio." });
      return true;
    }
    const qs = new URL(req.url ?? url, "http://localhost").searchParams;
    const filename = qs.get("filename") ?? "";
    const title = qs.get("title") ?? undefined;
    const consentNote = qs.get("consent") ?? undefined;
    const declared = Number(req.headers["content-length"]);
    const id = qs.get("job");
    if (id && (!/^[0-9a-f-]{36}$/.test(id) || imports.has(id))) {
      deps.sendJson(res, 409, { error: "Start a new import for this clip." });
      return true;
    }
    const job: ImportJob = { stop: new AbortController(), step: "copying" };
    if (id) imports.set(id, job);
    void startFilmFromRawClip(req, {
      signal: job.stop.signal,
      transcript: deps.transcript,
      onStep: step => { job.step = step; },
      filename,
      title,
      consentNote,
      declaredBytes: Number.isFinite(declared) ? declared : undefined,
      polish: true,
    }).then(
      (result) => {
        job.filmId = result.film.id;
        if (!res.destroyed) deps.sendJson(res, 201, { ok: true, film: result.film, cutlist: result.cutlist });
      },
      (err: unknown) => {
        job.error = err instanceof Error ? err.message : String(err);
        if (res.destroyed) return;
        if (err instanceof AssetRefusal) {
          res.setHeader("Connection", "close");
          deps.sendJson(res, refusalStatus(err.code), { error: err.message, code: err.code });
        } else {
          deps.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      },
    ).finally(() => {
      if (id) setTimeout(() => imports.delete(id), 24 * 60 * 60_000).unref();
    });
    return true;
  }

  // GET /api/raw-clip/audio/<filmId>/(raw.wav|master.wav)
  const audioMatch = AUDIO_ROUTE.exec(pathname);
  if (audioMatch && (req.method === "GET" || req.method === "HEAD")) {
    if (!isLocalStudioPage(req)) {
      deps.sendJson(res, 403, { error: "Raw clip audio is only available in the Studio on your own machine." });
      return true;
    }
    const filmId = safeDecodeURIComponent(audioMatch[1]);
    const fileName = audioMatch[2];
    const target = filmId ? rawClipAudioPath(filmId, fileName) : null;
    if (!target) {
      deps.sendJson(res, 404, { error: "Raw clip audio file not found." });
      return true;
    }
    deps.serveFile(req, res, target, "audio/wav");
    return true;
  }

  // POST /api/raw-clip/<filmId>/toggle { cutId }
  const toggleMatch = TOGGLE_ROUTE.exec(pathname);
  if (toggleMatch && req.method === "POST") {
    if (!isOwnerClick(req)) {
      deps.sendJson(res, 403, { error: "Only the owner can keep or remove a cut in the Studio." });
      return true;
    }
    const filmId = toggleMatch[1];
    if (!isSafeId(filmId)) {
      deps.sendJson(res, 400, { error: "Expected a valid filmId." });
      return true;
    }
    void readJsonBody(req, 8 * 1024)
      .then(async (body: unknown) => {
        const cutId = (body as { cutId?: unknown } | null)?.cutId;
        if (typeof cutId !== "string" || !cutId.trim()) {
          deps.sendJson(res, 400, { error: "Expected cutId." });
          return;
        }
        const baseRev = (body as { baseRev?: unknown }).baseRev;
        if (typeof baseRev !== "string") throw new StaleFilmError(filmId);
        const result = await toggleRawClipCut(filmId, cutId, baseRev, filmBusyReason);
        deps.sendJson(res, 200, { ok: true, film: result.film, cutlist: result.cutlist });
      })
      .catch((err: unknown) => {
        deps.sendJson(res, err instanceof StaleFilmError || err instanceof AssetRefusal ? 409 : 400, { error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  // GET /api/raw-clip/<filmId>
  const cutlistMatch = CUTLIST_ROUTE.exec(pathname);
  if (cutlistMatch && req.method === "GET") {
    if (!isLocalStudioPage(req)) {
      deps.sendJson(res, 403, { error: "Raw clip cut lists are only available in the Studio on your own machine." });
      return true;
    }
    const filmId = cutlistMatch[1];
    try {
      const cutlist = readRawClipCutlist(filmId);
      deps.sendJson(res, 200, { ok: true, cutlist });
    } catch (err: unknown) {
      deps.sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  return false;
}
