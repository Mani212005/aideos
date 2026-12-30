/**
 * File Description: Thin Studio HTTP routes for dropping a raw talking clip, reading its Paper Cut list, auditioning raw vs cleaned splice audio, and toggling a cut back in or out. Every write requires an owner click in local Studio.
 * Inputs and outputs: HTTP requests under /api/raw-clip/ -> JSON { film, cutlist } or streamed WAV audio.
 * Used by: backend/server/studioServer.ts, backend/rawClip/rawClip.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { AssetRefusal, type AssetRefusalCode } from "../../assets/limits";
import { rawClipAudioPath, readRawClipCutlist, startFilmFromRawClip, toggleRawClipCut } from "../../rawClip/rawClip";
import { isLocalStudioPage, isOwnerClick } from "../../studioApiGuard";
import { isSafeId, readJsonBody, safeDecodeURIComponent } from "../../studioRequest";

export interface RawClipRouteDeps {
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
    case "conflict": return 409;
    default: return 422;
  }
}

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
    void startFilmFromRawClip(req, {
      filename,
      title,
      consentNote,
      declaredBytes: Number.isFinite(declared) ? declared : undefined,
      polish: true,
    }).then(
      (result) => deps.sendJson(res, 201, { ok: true, film: result.film, cutlist: result.cutlist }),
      (err: unknown) => {
        if (err instanceof AssetRefusal) {
          res.setHeader("Connection", "close");
          deps.sendJson(res, refusalStatus(err.code), { error: err.message, code: err.code });
        } else {
          deps.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      },
    );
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
        const result = await toggleRawClipCut(filmId, cutId);
        deps.sendJson(res, 200, { ok: true, film: result.film, cutlist: result.cutlist });
      })
      .catch((err: unknown) => {
        deps.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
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
