/**
 * File Description: Keeps a film's chat in its own package (videos/<film>/chat/): the messages, the pictures sent with them, and a copy of the film and its design files as they were before each message, which Undo puts back. The owner's comments on the film lie beside it (videos/<film>/comments/), because a new conversation does not forget them.
 * Inputs and outputs: a film id and messages, pictures or snapshots -> files under the film's chat folder and what they hold.
 * Used by: backend/studioChat/chat.ts, backend/studioChat/comments.ts, backend/studioChat/changes.ts, backend/studioChat/routes.ts, backend/mcp/chatTools.ts, backend/team/studioTeam.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { copyFilm, filmFolder, mirrorFile, readCopy, type Snapshot } from "../filmWatch/filmCopy";
import type { ScriptCopy } from "../narrationLog";
import { writeJsonAtomic } from "../fsAtomic";
import type { RunAgent } from "../agentRun/agents";
import { z } from "zod";
import { ChatRefusal, UnreadableComments } from "./refusal";
import type { ChatMessage, FilmComment, ScriptPart } from "./types";
import { sha256Hex } from "../sha256";

/** How many messages keep the copy of the film that Undo needs. */
const SNAPSHOTS_KEPT = 20;

/** The largest still of a comment. */
const MAX_STILL_BYTES = 10 * 1024 * 1024;

/** A film's stored conversation. */
export interface Conversation {
  version: 1;
  messages: ChatMessage[];
  /** The agent's own session, so a follow-up continues where the last answer ended; rulesHash tracks which rules it already received. */
  session?: { agent: RunAgent; id: string; rulesHash?: string };
}

// A path inside the film's chat folder.
function chatPath(filmId: string, ...rest: string[]): string {
  return path.join(filmFolder(filmId), "chat", ...rest);
}

/** The note of what the running message has written and no build has used yet. */
export function unbuiltOfChat(filmId: string): string {
  return chatPath(filmId, "unbuilt.json");
}

/** Reads a film's conversation; a film nobody talked about yet has an empty one. */
export function readConversation(filmId: string): Conversation {
  try {
    const stored = JSON.parse(fs.readFileSync(chatPath(filmId, "conversation.json"), "utf8")) as Conversation;
    if (stored.version === 1 && Array.isArray(stored.messages)) return stored;
    throw new Error("it has an unknown shape");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, messages: [] };
    throw error;
  }
}

/** Writes a film's conversation. */
export function writeConversation(filmId: string, conversation: Conversation): void {
  writeJsonAtomic(chatPath(filmId, "conversation.json"), conversation);
}

/** Removes a film's conversation with its pictures and copies. */
export function forgetChat(filmId: string): void {
  fs.rmSync(chatPath(filmId), { recursive: true, force: true });
}

/** A comment as it is stored: with a mark of the film's timing when it was placed. */
export type StoredComment = Omit<FilmComment, "filmChanged"> & { timing: string };

// A path inside the folder of the film's comments.
function commentPath(filmId: string, ...rest: string[]): string {
  return path.join(filmFolder(filmId), "comments", ...rest);
}

// The shape of the comments file; what a newer Studio adds beside it is kept.
const storedComments = z.object({
  version: z.literal(1),
  comments: z.array(z.looseObject({
    id: z.string(), number: z.number(), at: z.string(), text: z.string(), atSec: z.number(), toSec: z.number().optional(), timing: z.string(),
    format: z.enum(["long", "reel"]), state: z.enum(["open", "sent", "done"]),
    spot: z.discriminatedUnion("kind", [z.looseObject({ kind: z.literal("point"), x: z.number(), y: z.number() }), z.looseObject({ kind: z.literal("whole") })]),
    scene: z.looseObject({ id: z.string(), number: z.number(), atSec: z.number() }).optional(),
    picture: z.string().optional(), messageId: z.string().optional(),
  })),
});

/** Reads the comments on a film. Throws UnreadableComments when the file is damaged or newer, so nobody writes over it. */
export function readComments(filmId: string): StoredComment[] {
  const file = commentPath(filmId, "comments.json");
  try {
    return storedComments.parse(JSON.parse(fs.readFileSync(file, "utf8"))).comments;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    console.error(`[Studio chat] ${file} cannot be read`, error);
    throw new UnreadableComments();
  }
}

/** Writes the comments on a film, and removes the stills of the ones that are gone. */
export function writeComments(filmId: string, comments: StoredComment[]): void {
  writeJsonAtomic(commentPath(filmId, "comments.json"), { version: 1, comments });
  const pictures = commentPath(filmId, "pictures");
  const used = new Set(comments.map((comment) => comment.picture));
  if (fs.existsSync(pictures)) for (const name of fs.readdirSync(pictures)) if (!used.has(name)) fs.rmSync(path.join(pictures, name), { force: true });
}

/** Stores the still of a comment and returns its file name. */
export function saveCommentPicture(filmId: string, dataUrl: string): string {
  return writePicture(commentPath(filmId, "pictures"), dataUrl, MAX_STILL_BYTES);
}

/** Copies the still of a comment into the conversation, where it stays when the comment is deleted. */
export function sendCommentPicture(filmId: string, file: string): void {
  mirrorFile(commentPath(filmId, "pictures", file), chatPath(filmId, "pictures", file));
}

/** Stores one picture sent as a data URL and returns its file name. */
export function savePicture(filmId: string, dataUrl: string): string {
  return writePicture(chatPath(filmId, "pictures"), dataUrl);
}

// The type a picture's first bytes tell, or null when they are none of the three.
function pictureKind(bytes: Buffer): "png" | "jpeg" | "webp" | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpeg";
  return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP" ? "webp" : null;
}

// Writes the picture of a data URL into a folder, named by what it holds.
function writePicture(folder: string, dataUrl: string, maxBytes = Infinity): string {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  const bytes = Buffer.from(match?.[2] ?? "", "base64");
  if (!match || pictureKind(bytes) !== match[1]) throw new ChatRefusal(400, "That file is not a picture Claude can open. Use a PNG, JPEG or WebP picture.");
  if (bytes.length > maxBytes) throw new ChatRefusal(413, `The picture is larger than ${maxBytes / 1024 / 1024} MB.`);
  const file = `${sha256Hex(bytes).slice(0, 24)}.${match[1] === "jpeg" ? "jpg" : match[1]}`;
  const target = path.join(folder, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  return file;
}

/** The path of a stored picture, or null when there is none by that name. */
export function picturePath(filmId: string, file: string): string | null {
  if (!/^[0-9a-f]{24}\.(png|jpg|webp)$/.test(file)) return null;
  return [chatPath(filmId, "pictures", file), commentPath(filmId, "pictures", file)].find((target) => fs.existsSync(target)) ?? null;
}

/** The media type of a stored picture. */
export function pictureType(file: string): "image/png" | "image/jpeg" | "image/webp" {
  return file.endsWith(".png") ? "image/png" : file.endsWith(".webp") ? "image/webp" : "image/jpeg";
}

// The folder with the copy of the film from before a message.
function copyFolder(filmId: string, messageId: string): string {
  return chatPath(filmId, "before", messageId);
}

/** Copies the film and its design files as they are now, before a message is carried out. */
export function takeSnapshot(filmId: string, messageId: string): void {
  copyFilm(filmId, copyFolder(filmId, messageId));
  const kept = readConversation(filmId).messages.slice(-SNAPSHOTS_KEPT).map((message) => message.id);
  for (const name of fs.readdirSync(chatPath(filmId, "before"))) {
    if (name !== messageId && !kept.includes(name)) fs.rmSync(copyFolder(filmId, name), { recursive: true, force: true });
  }
}

/** Keeps film.json as a message left it, beside the copy from before it. The Studio may save the same film in other bytes later, and only the content tells them apart. */
export function noteAfter(filmId: string, messageId: string, text: string): void {
  if (fs.existsSync(copyFolder(filmId, messageId))) writeJsonAtomic(path.join(copyFolder(filmId, messageId), "after.json"), { text });
}

/** The film as a message left it, or null when it was not kept. */
export function readAfter(filmId: string, messageId: string): Film | null {
  const file = path.join(copyFolder(filmId, messageId), "after.json");
  return fs.existsSync(file) ? (JSON.parse((JSON.parse(fs.readFileSync(file, "utf8")) as { text: string }).text) as Film) : null;
}

/** The copy taken before a message, or null when it is gone. */
export function readSnapshot(filmId: string, messageId: string): Snapshot | null {
  return readCopy(copyFolder(filmId, messageId));
}

/** What a message wrote into a script: the words from before it, and the words as it left them. */
export interface ScriptNote {
  before: ScriptCopy;
  after: string;
}

const NOTE_FILE: Record<ScriptPart, string> = { full: "script.json", short: "short-script.json" };

/** Keeps what a message wrote into a script beside the copy from before it. A second write of the same message keeps the first "before". */
export function noteScriptWrite(filmId: string, messageId: string, part: ScriptPart, note: ScriptNote): void {
  writeJsonAtomic(path.join(copyFolder(filmId, messageId), NOTE_FILE[part]), { ...note, before: readScriptNote(filmId, messageId, part)?.before ?? note.before });
}

/** What a message wrote into a script, or null when it wrote nothing or the copy is gone. */
export function readScriptNote(filmId: string, messageId: string, part: ScriptPart): ScriptNote | null {
  const file = path.join(copyFolder(filmId, messageId), NOTE_FILE[part]);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as ScriptNote) : null;
}
