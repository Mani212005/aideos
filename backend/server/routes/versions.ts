/**
 * File Description: The Studio's Saved Versions HTTP routes: list, save, restore, rename, delete, read-only preview payload, and cached still thumbnails for a film's saved versions.
 * Inputs and outputs: Incoming HTTP requests under /api/films/:id/versions* -> JSON replies or JPEG bytes, or false when the request is outside these routes.
 * Used by: backend/server/studioServer.ts, backend/filmVersions/routes.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import type { Film } from "../../../src/dl/schema";
import {
  buildVersionPreview,
  deleteFilmVersion,
  FilmVersionError,
  listFilmVersions,
  renameFilmVersion,
  restoreFilmVersion,
  saveFilmVersion,
  saveVersionThumb,
  versionThumbPath,
  type VersionStoreDeps,
} from "../../filmVersions/store";
import { sharedCinemaPreviewEngine } from "../../preview/cinemaPreview";
import { filmPicture } from "../../preview/filmPicture";
import { sharedPreviewEngine } from "../../preview/previewRoutes";
import { isLocalStudioPage, isOwnerClick } from "../../studioApiGuard";
import { SAFE_ID as FILM_ID } from "../../studioRequest";
import { filmBusyReasonForAction } from "../filmActivity";
import { readBody, sendJson } from "../http";

function defaultDeps(): VersionStoreDeps {
  return {
    busyReason: (slug, action) => filmBusyReasonForAction(slug, action),
    renderThumb: async (film: Film, rev: string, format: "long" | "reel") => {
      try {
        if (format === "reel") {
          const cinema = sharedCinemaPreviewEngine();
          const engine = cinema.isCinemaFilm(film, "reel") ? cinema : sharedPreviewEngine();
          const session = await engine.openSession(film, "reel");
          if (!session.supported) return null;
          const frame = Math.floor(session.durationFrames / 3);
          const { bytes } = await engine.frame(session.session, frame, { encoding: "jpeg", width: 270, quality: 78 });
          return bytes;
        }
        return await filmPicture(film, rev, undefined, {
          engine: sharedPreviewEngine,
          cinema: sharedCinemaPreviewEngine,
        });
      } catch {
        return null;
      }
    },
  };
}

function sendVersionError(res: ServerResponse, error: unknown): void {
  if (error instanceof FilmVersionError) {
    sendJson(res, error.status, { error: error.message, code: error.code });
    return;
  }
  sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
}

/** Answers /api/films/:id/versions* requests and returns true, or false when the URL is for another handler. */
export function handleVersionsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  overrideDeps?: VersionStoreDeps,
): boolean {
  const match = /^\/api\/films\/([^/]+)\/versions(?:\/([^/]+)(?:\/(restore|rename|preview|thumb))?)?$/.exec(url);
  if (!match) return false;

  const [, rawId, versionId, subAction] = match;
  if (!FILM_ID.test(rawId)) {
    sendJson(res, 400, { error: `"${rawId}" is not a valid film id.`, code: "invalid_id" });
    return true;
  }

  const deps = overrideDeps ?? defaultDeps();

  // GET /api/films/:id/versions
  if (!versionId && !subAction && req.method === "GET") {
    if (!isLocalStudioPage(req)) {
      sendJson(res, 403, { error: "Saved versions are only available in the local Studio.", code: "local_studio_required" });
      return true;
    }
    try {
      sendJson(res, 200, listFilmVersions(rawId, deps));
    } catch (error) {
      sendVersionError(res, error);
    }
    return true;
  }

  // POST /api/films/:id/versions (Save current film + Short as a named version)
  if (!versionId && !subAction && req.method === "POST") {
    if (!isOwnerClick(req)) {
      sendJson(res, 403, { error: "Only the owner can save a version from the local Studio page.", code: "local_studio_required" });
      return true;
    }
    void readBody(req)
      .then(async (body) => {
        const raw = (body as { name?: unknown } | null) ?? {};
        const name = typeof raw.name === "string" ? raw.name : undefined;
        const version = await saveFilmVersion(rawId, { ...deps, name, kind: "named" });
        const list = listFilmVersions(rawId, deps);
        sendJson(res, 201, { ok: true, version, ...list });
      })
      .catch((error) => sendVersionError(res, error));
    return true;
  }

  // GET /api/films/:id/versions/:versionId/preview
  if (versionId && subAction === "preview" && req.method === "GET") {
    if (!isLocalStudioPage(req)) {
      sendJson(res, 403, { error: "Saved versions are only available in the local Studio.", code: "local_studio_required" });
      return true;
    }
    try {
      sendJson(res, 200, buildVersionPreview(rawId, versionId, deps));
    } catch (error) {
      sendVersionError(res, error);
    }
    return true;
  }

  // GET /api/films/:id/versions/:versionId/thumb?format=long|reel
  if (versionId && subAction === "thumb" && (req.method === "GET" || req.method === "HEAD")) {
    if (!isLocalStudioPage(req)) {
      sendJson(res, 403, { error: "Saved versions are only available in the local Studio.", code: "local_studio_required" });
      return true;
    }
    const format = new URL(req.url ?? "", "http://localhost").searchParams.get("format") === "reel" ? "reel" : "long";
    void (async () => {
      try {
        const existing = versionThumbPath(rawId, versionId, format);
        if (existing) {
          const bytes = fs.readFileSync(existing);
          res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=3600", "Content-Length": String(bytes.length) });
          res.end(req.method === "HEAD" ? undefined : bytes);
          return;
        }
        // Lazily render thumbnail for older versions or auto-checkpoints that had none yet.
        const preview = buildVersionPreview(rawId, versionId, deps);
        const targetFilm = format === "reel" ? preview.reelFilm : preview.film;
        if (!targetFilm || !deps.renderThumb) {
          res.writeHead(204).end();
          return;
        }
        const bytes = await deps.renderThumb(targetFilm, preview.version.filmRev, format);
        if (!bytes) {
          res.writeHead(204).end();
          return;
        }
        saveVersionThumb(rawId, versionId, bytes, format);
        res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=3600", "Content-Length": String(bytes.length) });
        res.end(req.method === "HEAD" ? undefined : bytes);
      } catch (error) {
        sendVersionError(res, error);
      }
    })();
    return true;
  }

  // POST /api/films/:id/versions/:versionId/restore
  if (versionId && subAction === "restore" && req.method === "POST") {
    if (!isOwnerClick(req)) {
      sendJson(res, 403, { error: "Only the owner can restore a version from the local Studio page.", code: "local_studio_required" });
      return true;
    }
    void readBody(req)
      .then(async (body) => {
        const raw = (body as { baseRev?: unknown; isUndo?: unknown } | null) ?? {};
        const baseRev = typeof raw.baseRev === "string" ? raw.baseRev : undefined;
        const isUndo = raw.isUndo === true;
        const receipt = await restoreFilmVersion(rawId, versionId, { ...deps, baseRev, isUndo });
        const list = listFilmVersions(rawId, deps);
        sendJson(res, 200, { ok: true, ...receipt, versions: list.versions, disk: list.disk, suggestedName: list.suggestedName });
      })
      .catch((error) => sendVersionError(res, error));
    return true;
  }

  // POST /api/films/:id/versions/:versionId/rename
  if (versionId && subAction === "rename" && req.method === "POST") {
    if (!isOwnerClick(req)) {
      sendJson(res, 403, { error: "Only the owner can rename a version from the local Studio page.", code: "local_studio_required" });
      return true;
    }
    void readBody(req)
      .then((body) => {
        const raw = (body as { name?: unknown } | null) ?? {};
        if (typeof raw.name !== "string" || !raw.name.trim()) {
          sendJson(res, 400, { error: "Write a name for this version.", code: "invalid_id" });
          return;
        }
        const version = renameFilmVersion(rawId, versionId, raw.name, deps);
        const list = listFilmVersions(rawId, deps);
        sendJson(res, 200, { ok: true, version, ...list });
      })
      .catch((error) => sendVersionError(res, error));
    return true;
  }

  // DELETE /api/films/:id/versions/:versionId
  if (versionId && !subAction && req.method === "DELETE") {
    if (!isOwnerClick(req)) {
      sendJson(res, 403, { error: "Only the owner can delete a saved version from the local Studio page.", code: "local_studio_required" });
      return true;
    }
    try {
      deleteFilmVersion(rawId, versionId, deps);
      const list = listFilmVersions(rawId, deps);
      sendJson(res, 200, { ok: true, ...list });
    } catch (error) {
      sendVersionError(res, error);
    }
    return true;
  }

  sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
  return true;
}
