/**
 * File Description: HTTP routes for Studio's Cinema UX (/api/cinema/project, /api/cinema/manifest, /api/cinema/shot-render, /api/cinema/shot-clip, /api/cinema/look-tests).
 * Inputs and outputs: Incoming HTTP requests under /api/cinema/* -> JSON inspection snapshots, look-test frames, shot MP4 clips, or false when unhandled.
 * Used by: editor/vite.config.ts, backend/preview/cinemaPreview.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { parseFilm } from "../../src/dl/schema";
import { sharedCinemaPreviewEngine, type CinemaPreviewEngine } from "./cinemaPreview";

/** Dependencies borrowed from the Studio server middleware. */
export interface CinemaRouteDeps {
  readBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string) => void;
  engine?: () => CinemaPreviewEngine;
}

const SLUG_RE = /^[a-z0-9-]+$/;
const HEX32_RE = /^[0-9a-f]{32}$/;

const inspectBodySchema = z.object({
  slug: z.string().regex(SLUG_RE),
  format: z.enum(["long", "reel"]),
  film: z.unknown().optional(),
  manifest: z.unknown().optional(),
});

const saveManifestBodySchema = z.object({
  slug: z.string().regex(SLUG_RE),
  format: z.enum(["long", "reel"]),
  manifest: z.unknown(),
});

const shotRenderBodySchema = z.object({
  slug: z.string().regex(SLUG_RE),
  format: z.enum(["long", "reel"]),
  shotId: z.string().min(1).max(120),
  manifest: z.unknown().optional(),
});

const lookTestsBodySchema = z.object({
  slug: z.string().regex(SLUG_RE),
  format: z.enum(["long", "reel"]),
  manifest: z.unknown().optional(),
});

// Handles /api/cinema/* requests; returns false for any other URL so Vite middleware keeps routing.
export function handleCinemaRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: CinemaRouteDeps,
): boolean {
  if (!url.startsWith("/api/cinema/")) return false;
  const engine = deps.engine ?? sharedCinemaPreviewEngine;
  const params = new URL(req.url ?? "", "http://localhost").searchParams;

  if (url === "/api/cinema/project" && req.method === "GET") {
    const slug = params.get("slug") ?? "";
    const format = params.get("format") ?? "reel";
    if (!SLUG_RE.test(slug) || (format !== "long" && format !== "reel")) {
      deps.sendJson(res, 400, { error: "Expected valid slug and format (long or reel)." });
      return true;
    }
    void engine()
      .inspectProject(slug, format)
      .then((snapshot) => deps.sendJson(res, 200, snapshot))
      .catch((error: unknown) => {
        deps.sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (url === "/api/cinema/project" && req.method === "POST") {
    void deps
      .readBody(req)
      .then(async (body) => {
        const parsed = inspectBodySchema.safeParse(body);
        if (!parsed.success) {
          deps.sendJson(res, 400, { error: "Expected slug, format (long or reel), and optional film/manifest." });
          return;
        }
        const film = parsed.data.film ? parseFilm(parsed.data.film) : undefined;
        const snapshot = await engine().inspectProject(parsed.data.slug, parsed.data.format, film, parsed.data.manifest);
        deps.sendJson(res, 200, snapshot);
      })
      .catch((error: unknown) => {
        deps.sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (url === "/api/cinema/manifest" && req.method === "POST") {
    void deps
      .readBody(req)
      .then((body) => {
        const parsed = saveManifestBodySchema.safeParse(body);
        if (!parsed.success) {
          deps.sendJson(res, 400, { error: "Expected slug, format, and aideos.cinema/1 manifest." });
          return;
        }
        const saved = engine().saveManifest(parsed.data.slug, parsed.data.format, parsed.data.manifest);
        deps.sendJson(res, 200, { ok: true, manifestPath: saved.manifestPath, manifest: saved.manifest });
      })
      .catch((error: unknown) => {
        deps.sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (url === "/api/cinema/shot-render" && req.method === "POST") {
    void deps
      .readBody(req)
      .then(async (body) => {
        const parsed = shotRenderBodySchema.safeParse(body);
        if (!parsed.success) {
          deps.sendJson(res, 400, { error: "Expected slug, format, and shotId." });
          return;
        }
        const result = await engine().renderShotPreview(
          parsed.data.slug,
          parsed.data.format,
          parsed.data.shotId,
          parsed.data.manifest,
        );
        deps.sendJson(res, 200, result);
      })
      .catch((error: unknown) => {
        deps.sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (url === "/api/cinema/shot-clip" && (req.method === "GET" || req.method === "HEAD")) {
    const key = params.get("key") ?? "";
    if (!HEX32_RE.test(key)) {
      deps.sendJson(res, 400, { error: "Expected a valid 32-hex shot clip key." });
      return true;
    }
    const filePath = engine().shotClip(key);
    if (!filePath) {
      deps.sendJson(res, 404, { error: "Shot preview clip not found or expired." });
      return true;
    }
    deps.serveFile(req, res, filePath);
    return true;
  }

  if (url === "/api/cinema/look-tests" && req.method === "POST") {
    void deps
      .readBody(req)
      .then(async (body) => {
        const parsed = lookTestsBodySchema.safeParse(body);
        if (!parsed.success) {
          deps.sendJson(res, 400, { error: "Expected slug and format (long or reel)." });
          return;
        }
        const result = await engine().generateLookTests(parsed.data.slug, parsed.data.format, parsed.data.manifest);
        deps.sendJson(res, 200, result);
      })
      .catch((error: unknown) => {
        deps.sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  deps.sendJson(res, 404, { error: `${req.method} ${url} is not a cinema route` });
  return true;
}
