/**
 * File Description: Read, plan and prepare individual posts in local Studio.
 * Inputs and outputs: Same-origin Studio requests -> calendar, draft, or files for the owner.
 * Used by: the Studio server.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { readBody, sendJson, serveFileWithRange } from "../server/http";
import { isLocalStudioPage, isOwnerClick } from "../studioApiGuard";
import { postingCalendar, prepare, preparedFile } from "./package";
import { draft } from "./schema";
import { CorruptPostsError, defaults, markPosted, posts, saveDraft } from "./store";

const version = z.object({ id: z.string().uuid(), revision: z.number().int().positive() }).strict();
const edit = version.extend({ revision: z.number().int().nonnegative(), draft });
const asset = z.enum(["video.mp4", "cover.png", "post.txt"]);

async function respond(req: IncomingMessage, res: ServerResponse, film?: string, action?: string) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method === "GET") {
    if (!isLocalStudioPage(req) || req.headers["sec-fetch-site"] !== "same-origin")
      return sendJson(res, 403, { error: "Open Studio on this Mac." });
    if (!film) return sendJson(res, 200, postingCalendar());
    if (!action) return sendJson(res, 200, { posts: posts(film), defaults: defaults(film) });
    const [id, revision, name] = action.split("/");
    const file = preparedFile(film, version.parse({ id, revision: Number(revision) }), asset.parse(name));
    return serveFileWithRange(req, res, file);
  }
  if (!isOwnerClick(req)) return sendJson(res, 403, { error: "Make changes in local Studio." });
  if (film && req.method === "POST") {
    const body = await readBody(req);
    if (!action) {
      const data = edit.parse(body);
      return sendJson(res, 200, saveDraft(film, data.id, data.revision, data.draft));
    }
    if (action === "prepare") {
      await prepare(film, version.parse(body));
      return sendJson(res, 200, { ready: true });
    }
    if (action === "mark") return sendJson(res, 200, markPosted(film, version.parse(body)));
  }
  sendJson(res, 405, { error: "Choose a post first." });
}

export function handlePostingRoute(req: IncomingMessage, res: ServerResponse, url: string) {
  const match = /^\/api\/posting(?:\/([a-z0-9-]+)(?:\/(prepare|mark|[a-f0-9-]+\/\d+\/(?:video\.mp4|cover\.png|post\.txt)))?)?$/.exec(url);
  if (!match) return false;
  void respond(req, res, match[1], match[2]).catch(error => {
    if (error instanceof CorruptPostsError) return sendJson(res, 409, { error: "Studio couldn't read this film's posts. Your saved copy is untouched." });
    if (error instanceof z.ZodError) return sendJson(res, 400, { error: "Check the title, text, tags and time." });
    const message = error instanceof Error ? error.message : "";
    if (/^Post (changed|already exists)/.test(message)) return sendJson(res, 409, { error: "This post changed. Reopen it to see the latest copy." });
    if (message === "Film not found") return sendJson(res, 404, { error: "Open a film of your own to plan a post." });
    if (match[2] === "prepare") {
      const hint = message === "Choose a frame inside the film" ? "Choose a cover time inside the film."
        : "Check that you exported this version and shape of the film, then try again.";
      return sendJson(res, 400, { error: hint });
    }
    sendJson(res, 400, { error: "Studio couldn't open or save this post. Try again." });
  });
  return true;
}
