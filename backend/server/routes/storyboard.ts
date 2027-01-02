/**
 * File Description: Local-only Studio HTTP routes for reading owner and generated storyboard pictures/state, and owner-click-only actions for commenting, requesting revisions, approving, retrying, or skipping after repeated failures. Agents can never press owner buttons.
 * Inputs and outputs: GET/POST /api/films/:filmId/storyboard/* -> JSON storyboard stop state or private image bytes, 403 for non-local or non-owner-click callers.
 * Used by: backend/server/studioServer.ts, backend/storyboard/ownerStoryboard.test.ts, backend/storyboard/storyboard.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { plainStoryboardError } from "../../../src/storyboard/storyboardSlots";
import type { StoryboardFormat, StoryboardPin } from "../../../src/storyboard/storyboardTypes";
import { agentRunner } from "../../agentRun/runner";
import { packageDir } from "../../pipeline/filmStore";
import { ownerStoryboardFilePath, readOwnerStoryboard } from "../../storyboard/ownerStoryboard";
import {
  approveStoryboard,
  interruptStoryboardDraw,
  readStoryboard,
  requestStoryboardRevision,
  retryStoryboard,
  setStoryboardComment,
  skipStoryboard,
  storyboardFrameImagePath,
  StoryboardRefusal,
} from "../../storyboard/storyboardStore";
import { readConversation } from "../../studioChat/store";
import { isLocalStudioPage, isOwnerClick } from "../../studioApiGuard";
import { isSafeId, readJsonBody, safeDecodeURIComponent } from "../../studioRequest";
import { resolveStoryboardFormat, storyboardStop } from "../../team/storyboardStop";
import { teamRunner } from "../../team/studioTeam";
import type { TeamRunner } from "../../team/teamRunner";
import { resolvePackageDir } from "../../videoPackageLoader";

interface StoryboardActivity {
  /** True when a team task (including maker-held) or chat turn is open for this film. */
  live: boolean;
  /** True only when a team or chat turn is actively working right now (not held on a maker hold). */
  working: boolean;
  /** Last error or stop sentence from chat or team when nothing is working any more. */
  lastReason?: string;
}

export interface StoryboardRouteDeps {
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string) => void;
  team?: () => Pick<TeamRunner, "storyboardChanged">;
  activeWork?: (filmId: string, format: StoryboardFormat) => StoryboardActivity;
}

const OWNER_MANIFEST_ROUTE = /^\/api\/films\/([^/]+)\/storyboard\/owner$/;
const OWNER_FILE_ROUTE = /^\/api\/films\/([^/]+)\/storyboard\/owner\/(.+)$/;
const STATE_ROUTE = /^\/api\/films\/([^/]+)\/storyboard$/;
const FRAME_FILE_ROUTE = /^\/api\/films\/([^/]+)\/storyboard\/(long|reel)\/frames\/(.+)$/;
const ACTION_ROUTE = /^\/api\/films\/([^/]+)\/storyboard\/(long|reel)\/(comment|revise|approve|skip|retry)$/;

const MAX_ACTION_BODY_BYTES = 32 * 1024;

function parseFormat(raw: string | null): StoryboardFormat {
  return raw === "reel" ? "reel" : "long";
}

function sendStoryboardError(deps: StoryboardRouteDeps, res: ServerResponse, err: unknown): void {
  if (err instanceof StoryboardRefusal) {
    deps.sendJson(res, err.status, { error: err.message });
    return;
  }
  deps.sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
}

// Inspects the live Studio runners to tell whether anything is truly drawing this film's storyboard right now.
function liveFilmWorkActivity(filmId: string, format: StoryboardFormat): StoryboardActivity {
  // Read-only built-in example films have no personal folder, chat history, or active drawing work.
  if (resolvePackageDir(filmId) !== packageDir(filmId)) {
    return { live: false, working: false };
  }
  const status = agentRunner().status();
  let chatMessages: ReturnType<typeof readConversation>["messages"];
  try {
    chatMessages = readConversation(filmId).messages;
  } catch {
    return { live: false, working: false };
  }
  const chatWorking =
    status.running?.filmId === filmId ||
    (status.queued > 0 && chatMessages.some((m) => m.state === "waiting" || m.state === "working"));

  let teamWork: ReturnType<TeamRunner["list"]>;
  try {
    teamWork = teamRunner().list(filmId);
  } catch {
    teamWork = [];
  }
  const matchingTeam = teamWork.filter((w) => {
    const ownerLead = w.by ? teamWork.find((other) => other.id === w.by) : w;
    const shape = resolveStoryboardFormat(filmId, ownerLead?.makes ?? w.makes, ownerLead?.what ?? w.what);
    return shape === format;
  });
  const openTeam = matchingTeam.filter((w) => w.state === "working" || w.state === "waiting");
  const teamLive = openTeam.length > 0;
  const teamWorking = openTeam.some((w) => w.state === "working" || (w.state === "waiting" && !w.alternatives));

  if (chatWorking || teamLive) {
    return { live: true, working: chatWorking || teamWorking };
  }

  // Nothing is running: surface the most recent honest failure/stop message from chat or team.
  const latestFailedChat = [...chatMessages]
    .reverse()
    .find((m) => (m.state === "failed" && m.error) || m.state === "stopped");
  const latestFailedTeam = [...matchingTeam]
    .reverse()
    .find((w) => (w.state === "failed" && w.result) || w.state === "stopped");
  const chatTime = latestFailedChat?.endedAt ?? latestFailedChat?.at ?? "";
  const teamTime = latestFailedTeam?.endedAt ?? latestFailedTeam?.startedAt ?? "";
  const lastReason =
    chatTime >= teamTime
      ? latestFailedChat?.error || (latestFailedChat?.state === "stopped" ? "Drawing was stopped before all pictures were finished." : undefined)
      : latestFailedTeam?.result || (latestFailedTeam?.state === "stopped" ? "Drawing was stopped before all pictures were finished." : undefined);

  return { live: false, working: false, ...(lastReason ? { lastReason: plainStoryboardError(lastReason) } : {}) };
}

function resolveActivity(deps: StoryboardRouteDeps, filmId: string, format: StoryboardFormat): StoryboardActivity | null {
  if (deps.activeWork) return deps.activeWork(filmId, format);
  if (deps.team) return null;
  return liveFilmWorkActivity(filmId, format);
}

/** Handles /api/films/:filmId/storyboard/* routes; returns false for any other URL. */
export function handleStoryboardRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: StoryboardRouteDeps,
): boolean {
  const pathname = url.split("?")[0];
  const ownerManifestMatch = OWNER_MANIFEST_ROUTE.exec(pathname);
  const ownerFileMatch = OWNER_FILE_ROUTE.exec(pathname);
  const stateMatch = STATE_ROUTE.exec(pathname);
  const frameFileMatch = FRAME_FILE_ROUTE.exec(pathname);
  const actionMatch = ACTION_ROUTE.exec(pathname);
  if (!ownerManifestMatch && !ownerFileMatch && !stateMatch && !frameFileMatch && !actionMatch) return false;

  if (actionMatch) {
    if (req.method !== "POST") {
      deps.sendJson(res, 405, { error: `${req.method} ${pathname} is not allowed.` });
      return true;
    }
    if (!isOwnerClick(req)) {
      deps.sendJson(res, 403, {
        error: "Only the owner in the local Studio can comment on, change, approve, or skip a storyboard.",
        code: "local_studio_required",
      });
      return true;
    }
    const filmId = safeDecodeURIComponent(actionMatch[1]);
    const format = actionMatch[2] as StoryboardFormat;
    const action = actionMatch[3] as "comment" | "revise" | "approve" | "skip" | "retry";
    if (!filmId || !isSafeId(filmId)) {
      deps.sendJson(res, 400, { error: "Expected a valid film id." });
      return true;
    }
    void (async () => {
      try {
        const team = (deps.team ?? teamRunner)();
        if (action === "comment") {
          const body = (await readJsonBody(req, MAX_ACTION_BODY_BYTES)) as {
            frameId?: unknown;
            text?: unknown;
            pin?: unknown;
          } | null;
          const frameId = typeof body?.frameId === "string" ? body.frameId : "";
          const text = typeof body?.text === "string" ? body.text : "";
          let pin: StoryboardPin | null = null;
          if (body?.pin && typeof body.pin === "object") {
            const rawPin = body.pin as { x?: unknown; y?: unknown };
            if (typeof rawPin.x === "number" && typeof rawPin.y === "number") {
              pin = { x: rawPin.x, y: rawPin.y };
            }
          }
          setStoryboardComment(filmId, format, frameId, text, pin);
          deps.sendJson(res, 200, { ok: true, stop: storyboardStop(filmId, format) });
          return;
        }
        if (action === "revise") {
          const { commented } = requestStoryboardRevision(filmId, format);
          const teamResult = await team.storyboardChanged(filmId, format, "revising", commented);
          const activity = resolveActivity(deps, filmId, format);
          if (teamResult.refused || (!teamResult.teamResumed && !teamResult.teamStarted && activity && !activity.live)) {
            interruptStoryboardDraw(
              filmId,
              format,
              teamResult.refused || "Could not start redrawing right now.",
              { countFailure: false },
            );
          }
          const afterActivity = resolveActivity(deps, filmId, format);
          deps.sendJson(res, 200, {
            ok: true,
            stop: storyboardStop(filmId, format, afterActivity ? { working: afterActivity.working } : {}),
            ...teamResult,
          });
          return;
        }
        if (action === "approve") {
          approveStoryboard(filmId, format);
          const teamResult = await team.storyboardChanged(filmId, format, "approved");
          deps.sendJson(res, 200, { ok: true, stop: storyboardStop(filmId, format), ...teamResult });
          return;
        }
        if (action === "skip") {
          skipStoryboard(filmId, format);
          const teamResult = await team.storyboardChanged(filmId, format, "skipped");
          deps.sendJson(res, 200, { ok: true, stop: storyboardStop(filmId, format), ...teamResult });
          return;
        }
        retryStoryboard(filmId, format);
        const teamResult = await team.storyboardChanged(filmId, format, "retry");
        const activity = resolveActivity(deps, filmId, format);
        if (teamResult.refused || (!teamResult.teamResumed && !teamResult.teamStarted && activity && !activity.live)) {
          interruptStoryboardDraw(
            filmId,
            format,
            teamResult.refused || "Could not start drawing right now.",
            { countFailure: false },
          );
        }
        const afterActivity = resolveActivity(deps, filmId, format);
        deps.sendJson(res, 200, {
          ok: true,
          stop: storyboardStop(filmId, format, afterActivity ? { working: afterActivity.working } : {}),
          ...teamResult,
        });
      } catch (err) {
        sendStoryboardError(deps, res, err);
      }
    })();
    return true;
  }

  if (!isLocalStudioPage(req)) {
    deps.sendJson(res, 403, { error: "Storyboard pictures are only available in the Studio on your own machine.", code: "local_studio_required" });
    return true;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    deps.sendJson(res, 405, { error: `${req.method} ${pathname} is not allowed.` });
    return true;
  }

  if (stateMatch) {
    const filmId = safeDecodeURIComponent(stateMatch[1]);
    if (!filmId || !isSafeId(filmId)) {
      deps.sendJson(res, 400, { error: "Expected a valid film id." });
      return true;
    }
    const qs = new URL(req.url ?? url, "http://localhost").searchParams;
    const format = parseFormat(qs.get("format"));
    const activity = resolveActivity(deps, filmId, format);
    if (activity && !activity.live) {
      const existing = readStoryboard(filmId, format);
      if (existing && (existing.state === "drawing" || existing.state === "revising")) {
        interruptStoryboardDraw(
          filmId,
          format,
          activity.lastReason || "Drawing stopped before all pictures were finished.",
          { countFailure: false },
        );
      }
    }
    res.setHeader("Cache-Control", "private, no-store");
    deps.sendJson(res, 200, {
      ok: true,
      stop: storyboardStop(filmId, format, activity ? { working: activity.working } : {}),
    });
    return true;
  }

  if (frameFileMatch) {
    const filmId = safeDecodeURIComponent(frameFileMatch[1]);
    const format = frameFileMatch[2] as StoryboardFormat;
    const file = safeDecodeURIComponent(frameFileMatch[3]);
    if (!filmId || !isSafeId(filmId) || !file) {
      deps.sendJson(res, 400, { error: "Invalid storyboard picture path." });
      return true;
    }
    const target = storyboardFrameImagePath(filmId, format, file);
    if (!target) {
      deps.sendJson(res, 404, { error: "Storyboard picture not found." });
      return true;
    }
    res.setHeader("Cache-Control", "private, no-store");
    deps.serveFile(req, res, target);
    return true;
  }

  if (ownerManifestMatch) {
    const filmId = safeDecodeURIComponent(ownerManifestMatch[1]);
    if (!filmId || !isSafeId(filmId)) {
      deps.sendJson(res, 400, { error: "Expected a valid film id." });
      return true;
    }
    const storyboard = readOwnerStoryboard(filmId);
    res.setHeader("Cache-Control", "private, no-store");
    deps.sendJson(res, 200, { ok: true, storyboard });
    return true;
  }

  const filmId = safeDecodeURIComponent(ownerFileMatch![1]);
  const file = safeDecodeURIComponent(ownerFileMatch![2]);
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
