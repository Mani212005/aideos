/**
 * File Description: The Studio's film chat over HTTP: read a film's conversation, send a message, stop it, send it again, undo its change, take or leave a new spoken line, start over, and show a picture that was sent. Only the Studio on the owner's own machine has a chat.
 * Inputs and outputs: /api/chat/<film> requests -> the conversation as JSON, a stored picture, or one plain sentence saying why not.
 * Used by: editor/vite.config.ts.
 */

import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { ChatRefusal, clearChat, leaveLine, resendMessage, sayLine, sendMessage, stopMessage, undoMessage, viewChat } from "./chat";
import { picturePath, pictureType } from "./store";
import { MAX_CHAT_PICTURES, MAX_CHAT_TEXT } from "./types";

/** What the routes borrow from the Studio server. */
export interface ChatRouteDeps {
  readBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  isLocal: (req: IncomingMessage) => boolean;
}

const fraction = z.number().min(0).max(1);
const newMessage = z.object({
  id: z.string().regex(/^m-[a-z0-9-]{6,60}$/),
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
  const route = ROUTE.exec(url);
  if (!route) throw new ChatRefusal(400, "There is no such chat address.");
  if (!deps.isLocal(req)) throw new ChatRefusal(403, "The chat works only in the Studio on your own machine.");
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
    const parsed = newMessage.safeParse(await deps.readBody(req));
    if (!parsed.success) throw new ChatRefusal(400, `This message cannot be sent: ${parsed.error.issues[0].path.join(".")} ${parsed.error.issues[0].message}`);
    sendMessage(filmId, parsed.data);
  } else if (req.method === "DELETE") {
    clearChat(filmId);
  }
  deps.sendJson(res, 200, viewChat(filmId));
}
