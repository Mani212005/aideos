/**
 * File Description: The Studio's film chat over HTTP: read a film's conversation, send a message, stop it, send it again, undo its change, take or leave a new spoken line, start over, and show a picture that was sent. The comments on the film are placed, edited, opened again, deleted and sent here too. Only the Studio on the owner's own machine has a chat.
 * Inputs and outputs: /api/chat/<film> requests -> the conversation as JSON, a stored picture, or one plain sentence saying why not.
 * Used by: backend/server/studioServer.ts.
 */

import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { clearChat, leaveLine, resendMessage, sayLine, sendComments, sendMessage, stopMessage, undoMessage, viewChat } from "./chat";
import { addComment, closeComment, deleteComment, editComment, reopenComment } from "./comments";
import { ChatRefusal } from "./refusal";
import { picturePath, pictureType } from "./store";
import { MAX_CHAT_PICTURES, MAX_CHAT_TEXT, MAX_COMMENT_TEXT, MAX_COMMENTS_SENT } from "./types";

/** What the routes borrow from the Studio server. */
export interface ChatRouteDeps {
  readBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  isLocal: (req: IncomingMessage) => boolean;
}

const fraction = z.number().min(0).max(1);
const messageId = z.string().regex(/^m-[a-z0-9-]{6,60}$/);
const commentId = z.string().regex(/^c-[a-z0-9-]{6,60}$/);
const commentText = z.string().trim().min(1).max(MAX_COMMENT_TEXT);
const newComment = z.object({
  id: commentId,
  text: commentText,
  atSec: z.number().min(0),
  toSec: z.number().optional(),
  format: z.enum(["long", "reel"]),
  spot: z.discriminatedUnion("kind", [z.object({ kind: z.literal("point"), x: fraction, y: fraction }), z.object({ kind: z.literal("whole") })]),
  picture: z.string().optional(),
}).refine(({ atSec, toSec }) => toSec === undefined || toSec > atSec, { path: ["toSec"], message: "must be after atSec" });
const editedComment = z.object({ text: commentText });
const sentComments = z.object({ id: messageId, comments: z.array(commentId).min(1).max(MAX_COMMENTS_SENT), text: z.string().trim().max(MAX_CHAT_TEXT).default(""), references: z.array(z.string()).max(MAX_CHAT_PICTURES).default([]) });
const newMessage = z.object({
  id: messageId,
  text: z.string().trim().min(1).max(MAX_CHAT_TEXT),
  moment: z.object({
    atSec: z.number().min(0),
    format: z.enum(["long", "reel"]),
    selected: z.array(z.string().max(300)).max(20).optional(),
    point: z.object({ x: fraction, y: fraction }).optional(),
  }).optional(),
  pictures: z.array(z.object({ kind: z.enum(["moment", "reference"]), dataUrl: z.string() })).max(MAX_CHAT_PICTURES).default([]),
});

// /api/chat/<film>, /api/chat/<film>/<message>/stop, undo, again, say or leave, /api/chat/<film>/picture/<file>.
const ROUTE = /^\/api\/chat\/([a-z0-9-]+)(?:\/picture\/([a-z0-9.]+)|\/(m-[a-z0-9-]+)\/(stop|undo|again|say|leave))?$/;

// /api/chat/<film>/comments, /api/chat/<film>/comments/send, /api/chat/<film>/comments/<comment> and its /reopen and /done.
const COMMENT_ROUTE = /^\/api\/chat\/([a-z0-9-]+)\/comments(?:\/(send)|\/(c-[a-z0-9-]+)(?:\/(reopen|done))?)?$/;

/** Handles a film chat request; returns false for any other URL so the server keeps routing. */
export function handleChatRoute(req: IncomingMessage, res: ServerResponse, url: string, deps: ChatRouteDeps): boolean {
  if (!url.startsWith("/api/chat/")) return false;
  // Answers a refusal with its own sentence, anything else as a server fault.
  const fail = (error: unknown) => deps.sendJson(res, error instanceof ChatRefusal ? error.status : 500, { error: error instanceof Error ? error.message : String(error) });
  void answer(req, res, url, deps).catch(fail);
  return true;
}

// Carries out one request and answers it.
async function answer(req: IncomingMessage, res: ServerResponse, url: string, deps: ChatRouteDeps): Promise<void> {
  const route = ROUTE.exec(url), onComments = COMMENT_ROUTE.exec(url);
  if (!route && !onComments) throw new ChatRefusal(400, "There is no such chat address.");
  if (!deps.isLocal(req)) throw new ChatRefusal(403, "The chat works only in the Studio on your own machine.");
  if (!route) return answerComments(req, res, onComments!, deps);
  const [, filmId, picture, messageId, action] = route;
  if (picture) {
    const file = picturePath(filmId, picture);
    if (!file || req.method !== "GET") throw new ChatRefusal(404, "That picture is not here.");
    res.setHeader("Content-Type", pictureType(file));
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.end(fs.readFileSync(file));
    return;
  }
  if (messageId) {
    if (req.method !== "POST") throw new ChatRefusal(405, "Use POST.");
    if (action === "stop") stopMessage(messageId);
    else if (action === "again") resendMessage(filmId, messageId);
    else if (action === "say") sayLine(filmId, messageId);
    else if (action === "leave") leaveLine(filmId, messageId);
    else undoMessage(filmId, messageId);
  } else if (req.method === "POST") {
    sendMessage(filmId, await bodyOf(req, deps, newMessage, "This message cannot be sent"));
  } else if (req.method === "DELETE") {
    clearChat(filmId);
  }
  deps.sendJson(res, 200, viewChat(filmId));
}

// Reads a request's body in its shape, or refuses it with what is wrong.
async function bodyOf<T extends z.ZodType>(req: IncomingMessage, deps: ChatRouteDeps, shape: T, refusal: string): Promise<z.infer<T>> {
  const parsed = shape.safeParse(await deps.readBody(req));
  if (parsed.success) return parsed.data;
  throw new ChatRefusal(400, `${refusal}: ${parsed.error.issues[0].path.join(".")} ${parsed.error.issues[0].message}`);
}

// Carries out one request about the comments on a film and answers with the conversation and the comments.
async function answerComments(req: IncomingMessage, res: ServerResponse, [, filmId, send, comment, action]: RegExpExecArray, deps: ChatRouteDeps): Promise<void> {
  if (send && req.method === "POST") {
    const { id, comments, text, references } = await bodyOf(req, deps, sentComments, "These comments cannot be sent");
    sendComments(filmId, id, comments, undefined, { words: text, references });
  } else if (!comment && !send && req.method === "POST") addComment(filmId, await bodyOf(req, deps, newComment, "This comment cannot be saved"));
  else if (comment && action && req.method === "POST") (action === "done" ? closeComment : reopenComment)(filmId, comment, viewChat(filmId).messages);
  else if (comment && !action && req.method === "PUT") {
    const { text } = await bodyOf(req, deps, editedComment, "This comment cannot be saved");
    editComment(filmId, comment, text, viewChat(filmId).messages);
  } else if (comment && !action && req.method === "DELETE") deleteComment(filmId, comment, viewChat(filmId).messages);
  else throw new ChatRefusal(405, "This cannot be done with a comment.");
  deps.sendJson(res, 200, viewChat(filmId));
}
