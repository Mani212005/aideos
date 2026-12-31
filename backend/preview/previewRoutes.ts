/**
 * File Description: The Studio's native preview routes. `POST /api/preview/session` opens a preview session of the film as the editor shows it (or answers why the native renderer cannot draw it yet), `GET /api/preview/frame` returns one frame as PNG (lossless, the export's pixels) or a scaled JPEG with the drawn caption cards in the `X-Aideos-Frame` header, `GET /api/preview/frames` draws a run of frames in parallel for playback (a 4-byte length, a JSON index, then the images back to back), `GET /api/preview/audio` streams a session's mixed soundtrack (keyed by its audio content, so visual edits never reload it) with range support, `GET /api/preview/picture` returns a small still of a saved film, or with `scene` of one scene (204 when it cannot be drawn here), only to the Studio on the owner's own machine, and `POST /api/preview/caption-widths` measures caption words in the font that draws them. One preview engine (and one native worker) serves the whole server process and is removed when it exits.
 * Inputs and outputs: an HTTP request on /api/preview/* -> JSON, image bytes or audio bytes; any other URL -> false (not handled).
 * Used by: backend/server/studioServer.ts (the Studio server's API middleware, local and hosted).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { parseFilm } from "../../src/dl/schema";
import { whyNotShown } from "../../src/dl/whyNotShown";
import { sharedCinemaPreviewEngine, type CinemaPreviewEngine } from "./cinemaPreview";
import { createPreviewEngine, PreviewRequestError, PreviewSessionGone, type PreviewEngine } from "./previewEngine";
import { PreviewWorkerRefusal } from "./previewWorker";
import { filmPicture } from "./filmPicture";
import { FILM_ID, readStoredFilm } from "../pipeline/filmStore";
import { isLocalStudioPage } from "../studioApiGuard";

/** What the routes borrow from the Studio server. */
export interface PreviewRouteDeps {
  readBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  /** Serves a file with byte-range support (the server's own helper for package media). */
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string) => void;
  /** Optional Cinema preview engine override for testing. */
  cinemaEngine?: () => CinemaPreviewEngine;
}

/** The most caption words one widths request may measure. */
const MAX_WIDTH_TEXTS = 20_000;
/** The most frames one playback batch may ask for (the worker's own cap). */
const MAX_BATCH = 32;
/** The narrowest and widest JPEG a playback request may ask for. */
const JPEG_WIDTH = { min: 64, max: 3840 } as const;

const sessionRequest = z.object({
  film: z.unknown(),
  format: z.enum(["long", "reel"]),
  refresh: z.string().max(64).optional(),
});
const widthsRequest = z.object({ session: z.string().regex(/^[0-9a-f]{32}$/), texts: z.array(z.string().max(500)).max(MAX_WIDTH_TEXTS) });
const SESSION_ID = /^[0-9a-f]{32}$/;

let shared: PreviewEngine | null = null;

/** The process-wide preview engine, created on first use and closed (worker stopped, temp directory removed) when the process exits. */
export function sharedPreviewEngine(): PreviewEngine {
  if (!shared) {
    const engine = createPreviewEngine();
    shared = engine;
    process.once("exit", () => engine.close());
  }
  return shared;
}

/** Serializes JSON for an HTTP header, escaping non-ASCII code units as \uXXXX so Latin-1 headers accept any caption text. */
function asciiJsonHeader(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** What the owner reads when the film cannot be drawn and no older picture of it is at hand. */
const CANNOT_SHOW = "This film cannot be shown right now.";

/** Answers an engine failure with the status that tells the editor what to do. */
function sendFailure(res: ServerResponse, deps: PreviewRouteDeps, error: unknown): void {
  if (res.headersSent) {
    res.destroy?.();
    return;
  }
  for (const name of ["Content-Length", "Cache-Control", "X-Aideos-Frame", "Access-Control-Expose-Headers"]) {
    res.removeHeader?.(name);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof PreviewSessionGone) deps.sendJson(res, 410, { error: message, code: "session_gone" });
  else if (error instanceof PreviewRequestError) deps.sendJson(res, 400, { error: message });
  // The renderer's and the engine's own words are not for the owner: they travel apart, for "Copy details".
  else deps.sendJson(res, error instanceof PreviewWorkerRefusal ? 400 : 500, { error: CANNOT_SHOW, details: message });
}

/** Reads a whole-number query parameter, or null when it is absent or not one. */
function wholeParam(params: URLSearchParams, name: string): number | null {
  const raw = params.get(name);
  if (raw === null || !/^\d{1,7}$/.test(raw)) return null;
  return Number(raw);
}

/** Handles a /api/preview/* request; returns false for any other URL so the server keeps routing. */
export function handlePreviewRoute(req: IncomingMessage, res: ServerResponse, url: string, deps: PreviewRouteDeps): boolean {
  if (!url.startsWith("/api/preview/")) return false;
  const engine = sharedPreviewEngine;
  const cinema = deps.cinemaEngine ?? sharedCinemaPreviewEngine;
  const params = new URL(req.url ?? "", "http://localhost").searchParams;

  if (url === "/api/preview/session" && req.method === "POST") {
    void deps
      .readBody(req)
      .then(async (body) => {
        const parsed = sessionRequest.safeParse(body);
        if (!parsed.success) {
          deps.sendJson(res, 400, { error: "Expected a film and a format (long or reel)" });
          return;
        }
        let film;
        try {
          film = parseFilm(parsed.data.film);
        } catch (error) {
          const why = whyNotShown(parsed.data.film);
          deps.sendJson(res, 400, why ? { error: why } : { error: CANNOT_SHOW, details: error instanceof Error ? error.message : String(error) });
          return;
        }
        const cinemaApi = cinema();
        if (cinemaApi.isCinemaFilm(film, parsed.data.format)) {
          deps.sendJson(res, 200, await cinemaApi.openSession(film, parsed.data.format, { refresh: parsed.data.refresh }));
          return;
        }
        deps.sendJson(res, 200, await engine().openSession(film, parsed.data.format, { refresh: parsed.data.refresh }));
      })
      .catch((error) => sendFailure(res, deps, error));
    return true;
  }

  if (url === "/api/preview/frame" && (req.method === "GET" || req.method === "HEAD")) {
    const session = params.get("session") ?? "";
    const frame = wholeParam(params, "frame");
    const encoding = params.get("encoding") ?? "png";
    const width = params.has("width") ? wholeParam(params, "width") : undefined;
    const quality = params.has("quality") ? wholeParam(params, "quality") : undefined;
    if (!SESSION_ID.test(session) || frame === null || (encoding !== "png" && encoding !== "jpeg") || width === null || quality === null) {
      deps.sendJson(res, 400, { error: "Expected session, frame, and encoding png or jpeg (with an optional width and quality)" });
      return true;
    }
    if (width !== undefined && (encoding !== "jpeg" || width < JPEG_WIDTH.min || width > JPEG_WIDTH.max)) {
      deps.sendJson(res, 400, { error: `width applies to jpeg only, from ${JPEG_WIDTH.min} to ${JPEG_WIDTH.max}` });
      return true;
    }
    const cinemaApi = cinema();
    const framePromise = cinemaApi.hasSession(session)
      ? cinemaApi.frame(session, frame, { encoding, width, quality })
      : engine().frame(session, frame, { encoding, width, quality });
    void framePromise
      .then((drawn) => {
        const frameHeader = asciiJsonHeader({ frame: drawn.frame, width: drawn.width, height: drawn.height, captions: drawn.captions });
        res.statusCode = 200;
        res.setHeader("Content-Type", drawn.contentType);
        res.setHeader("Content-Length", drawn.bytes.length);
        // A session is keyed by its content, so a frame of it never changes.
        res.setHeader("Cache-Control", "private, max-age=3600, immutable");
        res.setHeader("X-Aideos-Frame", frameHeader);
        res.setHeader("Access-Control-Expose-Headers", "X-Aideos-Frame");
        res.end(req.method === "HEAD" ? undefined : drawn.bytes);
      })
      .catch((error) => sendFailure(res, deps, error));
    return true;
  }

  if (url === "/api/preview/picture" && req.method === "GET") {
    // It draws any saved film by its name, so a visitor of a hosted, read-only Studio may not ask.
    if (!isLocalStudioPage(req)) {
      deps.sendJson(res, 403, { error: "Pictures of films are drawn only in the Studio on your own machine." });
      return true;
    }
    const id = params.get("film") ?? "";
    if (!FILM_ID.test(id)) {
      deps.sendJson(res, 400, { error: "Expected the id of a film" });
      return true;
    }
    // The page has something else to show for a film without a picture, so that is an empty answer and not an error.
    void Promise.resolve()
      .then(() => {
        const stored = readStoredFilm(id);
        return stored && filmPicture(stored.film, stored.rev, params.get("scene") ?? undefined, { engine, cinema, abandoned: () => res.destroyed });
      })
      .catch((error) => {
        console.warn(`[Preview] No picture of ${id}`, error);
        return null;
      })
      .then((picture) => {
        res.statusCode = picture ? 200 : 204;
        res.setHeader("Cache-Control", "private, no-cache");
        if (picture) {
          res.setHeader("Content-Type", "image/jpeg");
          res.setHeader("Content-Length", picture.length);
        }
        res.end(picture ?? undefined);
      });
    return true;
  }

  if (url === "/api/preview/frames" && req.method === "GET") {
    const session = params.get("session") ?? "";
    const from = wholeParam(params, "from");
    const count = wholeParam(params, "count");
    const encoding = params.get("encoding") ?? "jpeg";
    const width = params.has("width") ? wholeParam(params, "width") : undefined;
    const quality = params.has("quality") ? wholeParam(params, "quality") : undefined;
    if (!SESSION_ID.test(session) || from === null || count === null || count < 1 || count > MAX_BATCH || (encoding !== "png" && encoding !== "jpeg") || width === null || quality === null) {
      deps.sendJson(res, 400, { error: `Expected session, from, count (1 to ${MAX_BATCH}) and encoding png or jpeg` });
      return true;
    }
    if (width !== undefined && (encoding !== "jpeg" || width < JPEG_WIDTH.min || width > JPEG_WIDTH.max)) {
      deps.sendJson(res, 400, { error: `width applies to jpeg only, from ${JPEG_WIDTH.min} to ${JPEG_WIDTH.max}` });
      return true;
    }
    const frames = Array.from({ length: count }, (_, i) => from + i);
    const cinemaApi = cinema();
    const framesPromise = cinemaApi.hasSession(session)
      ? cinemaApi.frames(session, frames, { encoding, width, quality })
      : engine().frames(session, frames, { encoding, width, quality });
    void framesPromise
      .then((drawn) => {
        const index = Buffer.from(JSON.stringify(drawn.map((d) => ({ frame: d.frame, width: d.width, height: d.height, bytes: d.bytes.length, captions: d.captions }))));
        const length = Buffer.alloc(4);
        length.writeUInt32BE(index.length);
        const body = Buffer.concat([length, index, ...drawn.map((d) => d.bytes)]);
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Length", body.length);
        res.setHeader("Cache-Control", "private, max-age=3600, immutable");
        res.end(body);
      })
      .catch((error) => sendFailure(res, deps, error));
    return true;
  }

  if (url === "/api/preview/audio" && (req.method === "GET" || req.method === "HEAD")) {
    const key = params.get("key") ?? "";
    if (!SESSION_ID.test(key)) {
      deps.sendJson(res, 400, { error: "Expected the audio key of an open session" });
      return true;
    }
    const file = cinema().audio(key);
    if (file) {
      deps.serveFile(req, res, file);
      return true;
    }
    void engine()
      .audio(key)
      .then((file) => deps.serveFile(req, res, file))
      .catch((error) => sendFailure(res, deps, error));
    return true;
  }

  if (url === "/api/preview/caption-widths" && req.method === "POST") {
    void deps
      .readBody(req)
      .then(async (body) => {
        const parsed = widthsRequest.safeParse(body);
        if (!parsed.success) {
          deps.sendJson(res, 400, { error: "Expected a session and a list of caption words" });
          return;
        }
        deps.sendJson(res, 200, { widths: await engine().captionWidths(parsed.data.session, parsed.data.texts) });
      })
      .catch((error) => sendFailure(res, deps, error));
    return true;
  }

  deps.sendJson(res, 404, { error: `${req.method} ${url} is not a preview route` });
  return true;
}
