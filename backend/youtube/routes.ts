/**
 * File Description: The Studio's YouTube numbers route (/api/youtube/<film>): GET shows a film's stored numbers and whether YouTube is connected, POST links the film to its video, and POST .../refresh reads new numbers once a connection exists.
 * Inputs and outputs: HTTP requests with a film id and a YouTube address -> a YoutubeView, or an error with the plain reason.
 * Used by: editor/vite.config.ts, editor/src/components/YouTubePanel.tsx (types).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { isSafeId, readJsonBody } from "../studioRequest";
import { summarize, type YoutubeSummary } from "./numbers";
import { NOT_CONNECTED, youtubeConnection } from "./reader";
import { linkFilm, readRecord, refreshNumbers } from "./store";

/** What the Studio panel shows for a film. */
export interface YoutubeView {
  connected: boolean;
  /** Null when the film is not linked to a video. */
  summary: YoutubeSummary | null;
  note?: string;
}

// The current view of one film.
function viewOf(filmId: string, note?: string): YoutubeView {
  const record = readRecord(filmId);
  return { connected: youtubeConnection() !== null, summary: record ? summarize(record) : null, ...(note ? { note } : {}) };
}

/** Handles /api/youtube/<film> and /api/youtube/<film>/refresh; false when the address is another route. */
export function handleYoutubeRoute(req: IncomingMessage, res: ServerResponse, url: string, sendJson: (res: ServerResponse, status: number, body: unknown) => void): boolean {
  const match = /^\/api\/youtube\/([^/]+)(\/refresh)?$/.exec(url.split("?")[0]);
  if (!match) return false;
  const [, filmId, refresh] = match;
  // Answers with the reason in plain words.
  const refuse = (error: unknown, status = 400) => sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
  if (!isSafeId(filmId)) {
    refuse("Expected a valid film id.");
    return true;
  }
  if (refresh && req.method === "POST") {
    if (youtubeConnection() === null) refuse(NOT_CONNECTED, 409);
    else refreshNumbers(filmId).then(({ note }) => sendJson(res, 200, viewOf(filmId, note)), (error: unknown) => refuse(error, 502));
    return true;
  }
  if (!refresh && req.method === "GET") {
    try {
      sendJson(res, 200, viewOf(filmId));
    } catch (error) {
      refuse(error);
    }
    return true;
  }
  if (!refresh && req.method === "POST") {
    void readJsonBody(req, 64 * 1024).then((body: unknown) => {
      const { address, publishedOn } = (body ?? {}) as { address?: unknown; publishedOn?: unknown };
      if (typeof address !== "string" || typeof publishedOn !== "string") throw new Error("Expected the video address and its publish day.");
      linkFilm(filmId, address, publishedOn);
      sendJson(res, 200, viewOf(filmId));
    }).catch((error: unknown) => refuse(error));
    return true;
  }
  refuse("This address does not take that request.", 405);
  return true;
}
