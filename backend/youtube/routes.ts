/**
 * File Description: The Studio's YouTube routes. /api/youtube/<film>: GET shows a film's stored numbers, POST links the film to its video, and POST .../refresh reads new numbers. /api/youtube-account: GET tells the local Studio page whether YouTube is connected, and POST .../client, /start, /cancel and /disconnect take Google's app file and run the owner's sign-in. A token never leaves the server.
 * Inputs and outputs: HTTP requests with a film id and a YouTube address, or Google's app file -> a YoutubeView or YoutubeAccountView, or an error with the plain reason.
 * Used by: backend/server/studioServer.ts, editor/src/components/YouTubePanel.tsx and YouTubeAccount.tsx (types).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { isLocalStudioPage } from "../studioApiGuard";
import { isSafeId, readJsonBody } from "../studioRequest";
import { accountStatus, disconnect, saveClientFile, startSignIn, type AccountStatus, type SignInAttempt } from "./account";
import { summarize, type YoutubeSummary } from "./numbers";
import { linkFilm, readRecord, refreshNumbers } from "./store";

/** What the Studio panel shows for a film. */
export interface YoutubeView {
  /** Null when the film is not linked to a video. */
  summary: YoutubeSummary | null;
  note?: string;
}

/** What the Studio shows about the connection. */
export interface YoutubeAccountView extends AccountStatus {
  /** Google's page of a sign-in that waits for the owner, or null. */
  waitingAt: string | null;
  /** What the last step did, or why the last sign-in did not work. */
  note: string | null;
}

type SendJson = (res: ServerResponse, status: number, body: unknown) => void;

/** The sign-in that waits for the owner; starting another one stops it. */
let attempt: SignInAttempt | null = null;
let accountNote: string | null = null;

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Starts a sign-in and remembers how it ends, so the page can ask.
async function startAttempt(): Promise<void> {
  const next = await startSignIn();
  attempt?.cancel();
  attempt = next;
  accountNote = null;
  // Only the newest sign-in may change what the page shows.
  const settled = (note: string | null) => {
    if (attempt !== next) return;
    attempt = null;
    accountNote = note;
  };
  next.done.then(() => settled(null), (error: unknown) => settled(reasonOf(error)));
}

// One step of the connection, named by the last part of the address.
async function accountStep(step: string, req: IncomingMessage): Promise<void> {
  if (step === "start") return startAttempt();
  if (step === "cancel") {
    attempt?.cancel();
    attempt = null;
    accountNote = null;
  } else if (step === "disconnect") {
    accountNote = await disconnect();
  } else {
    const { file } = ((await readJsonBody(req, 64 * 1024)) ?? {}) as { file?: unknown };
    if (typeof file !== "string") throw new Error("Expected Google's app file.");
    saveClientFile(file);
    accountNote = null;
  }
}

// Handles /api/youtube-account and its steps; false when the address is another route.
function handleAccountRoute(req: IncomingMessage, res: ServerResponse, path: string, sendJson: SendJson): boolean {
  const match = /^\/api\/youtube-account(?:\/(client|start|cancel|disconnect))?$/.exec(path);
  if (!match) return false;
  const view = (): YoutubeAccountView => ({ ...accountStatus(), waitingAt: attempt?.url ?? null, note: accountNote });
  if (!isLocalStudioPage(req)) sendJson(res, 403, { error: "YouTube can only be connected in the Studio on your own machine." });
  else if (req.method !== (match[1] ? "POST" : "GET")) sendJson(res, 405, { error: "This address does not take that request." });
  else {
    void (match[1] ? accountStep(match[1], req) : Promise.resolve())
      .then(() => sendJson(res, 200, view()))
      .catch((error: unknown) => sendJson(res, 400, { error: reasonOf(error) }));
  }
  return true;
}

// The current view of one film.
function viewOf(filmId: string, note?: string): YoutubeView {
  const record = readRecord(filmId);
  return { summary: record ? summarize(record) : null, ...(note ? { note } : {}) };
}

/** Handles the YouTube routes; false when the address is another route. */
export function handleYoutubeRoute(req: IncomingMessage, res: ServerResponse, url: string, sendJson: SendJson): boolean {
  if (handleAccountRoute(req, res, url.split("?")[0], sendJson)) return true;
  const match = /^\/api\/youtube\/([^/]+)(\/refresh)?$/.exec(url.split("?")[0]);
  if (!match) return false;
  const [, filmId, refresh] = match;
  // Answers with the reason in plain words.
  const refuse = (error: unknown, status = 400) => sendJson(res, status, { error: reasonOf(error) });
  if (!isSafeId(filmId)) {
    refuse("Expected a valid film id.");
    return true;
  }
  if (refresh && req.method === "POST") {
    refreshNumbers(filmId).then(({ note }) => sendJson(res, 200, viewOf(filmId, note)), (error: unknown) => refuse(error, 502));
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
