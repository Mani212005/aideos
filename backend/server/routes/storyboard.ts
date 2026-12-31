/**
 * File Description: Local-only Studio HTTP routes for reading a film's owner storyboard manifest and streaming its private picture files safely without path traversal.
 * Inputs and outputs: GET /api/films/:filmId/storyboard/owner[/:file] -> JSON manifest or image bytes, 403 for non-local callers.
 * Used by: backend/server/studioServer.ts, backend/storyboard/ownerStoryboard.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { ownerStoryboardFilePath, readOwnerStoryboard } from "../../storyboard/ownerStoryboard";
import { isLocalStudioPage } from "../../studioApiGuard";
import { isSafeId, safeDecodeURIComponent } from "../../studioRequest";

export interface StoryboardRouteDeps {
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string) => void;
}

const OWNER_MANIFEST_ROUTE = /^\/api\/films\/([^/]+)\/storyboard\/owner$/;
const OWNER_FILE_ROUTE = /^\/api\/films\/([^/]+)\/storyboard\/owner\/(.+)$/;

/** Handles /api/films/:filmId/storyboard/owner* routes; returns false for any other URL. */
export function handleStoryboardRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: StoryboardRouteDeps,
): boolean {
  const pathname = url.split("?")[0];
  const manifestMatch = OWNER_MANIFEST_ROUTE.exec(pathname);
  const fileMatch = OWNER_FILE_ROUTE.exec(pathname);
  if (!manifestMatch && !fileMatch) return false;

  if (!isLocalStudioPage(req)) {
    deps.sendJson(res, 403, { error: "Storyboard pictures are only available in the Studio on your own machine.", code: "local_studio_required" });
    return true;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    deps.sendJson(res, 405, { error: `${req.method} ${pathname} is not allowed.` });
    return true;
  }

  if (manifestMatch) {
    const filmId = safeDecodeURIComponent(manifestMatch[1]);
    if (!filmId || !isSafeId(filmId)) {
      deps.sendJson(res, 400, { error: "Expected a valid film id." });
      return true;
    }
    const storyboard = readOwnerStoryboard(filmId);
    res.setHeader("Cache-Control", "private, no-store");
    deps.sendJson(res, 200, { ok: true, storyboard });
    return true;
  }

  const filmId = safeDecodeURIComponent(fileMatch![1]);
  const file = safeDecodeURIComponent(fileMatch![2]);
  if (!filmId || !isSafeId(filmId) || !file) {
    deps.sendJson(res, 400, { error: "Invalid storyboard picture path." });
    return true;
  }
  const target = ownerStoryboardFilePath(filmId, file);
  if (!target) {
    deps.sendJson(res, 404, { error: "Storyboard picture not found." });
    return true;
  }
  res.setHeader("Cache-Control", "private, no-store");
  deps.serveFile(req, res, target);
  return true;
}
