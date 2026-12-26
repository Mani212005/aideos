/**
 * File Description: Keeps a film's chat in its own package (videos/<film>/chat/): the messages, the pictures sent with them, and a copy of the film and its design files as they were before each message, which Undo puts back. The owner's comments on the film lie beside it (videos/<film>/comments/), because a new conversation does not forget them.
 * Inputs and outputs: a film id and messages, pictures or snapshots -> files under the film's chat folder and what they hold.
 * Used by: backend/studioChat/chat.ts, backend/studioChat/comments.ts, backend/studioChat/changes.ts, backend/studioChat/routes.ts, backend/mcp/chatTools.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { filmRevision } from "../filmRevision";
import { isHandEdited, packageDir, readStoredFilm } from "../pipeline/filmStore";
import { resolvePackageDir } from "../videoPackageLoader";
import { writeJsonAtomic } from "../fsAtomic";
import type { RunAgent } from "../agentRun/agents";
import { dropLegacyFilmBlocks, type Film } from "../../src/dl/schema";
import type { ChatMessage, FilmComment } from "./types";

/** How many messages keep the copy of the film that Undo needs. */
const SNAPSHOTS_KEPT = 20;
/** The files a change can touch besides film.json: the design and its drawings. */
const DESIGN_FILES = ["design.json", "look.json", "base-film.json"];

/** A film's stored conversation. */
export interface Conversation {
  version: 1;
  messages: ChatMessage[];
  /** The agent's own session, so a follow-up continues where the last answer ended. */
  session?: { agent: RunAgent; id: string };
}

// The package folder of a film the owner can change; example films have none.
function filmFolder(filmId: string): string {
  const dir = packageDir(filmId);
  if (resolvePackageDir(filmId) !== dir) throw new Error("This is an example film. Start a film of your own to change it.");
  return dir;
}

// A path inside the film's chat folder.
function chatPath(filmId: string, ...rest: string[]): string {
  return path.join(filmFolder(filmId), "chat", ...rest);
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

/** Reads the comments on a film. */
export function readComments(filmId: string): StoredComment[] {
  try {
    const stored = JSON.parse(fs.readFileSync(commentPath(filmId, "comments.json"), "utf8")) as { version: 1; comments: StoredComment[] };
    if (stored.version === 1 && Array.isArray(stored.comments)) return stored.comments;
    throw new Error("the comments have an unknown shape");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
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
  return writePicture(commentPath(filmId, "pictures"), dataUrl);
}

/** Copies the still of a comment into the conversation, where it stays when the comment is deleted. */
export function sendCommentPicture(filmId: string, file: string): void {
  mirrorFile(commentPath(filmId, "pictures", file), chatPath(filmId, "pictures", file));
}

/** Stores one picture sent as a data URL and returns its file name. */
export function savePicture(filmId: string, dataUrl: string): string {
  return writePicture(chatPath(filmId, "pictures"), dataUrl);
}

// Writes the picture of a data URL into a folder, named by what it holds.
function writePicture(folder: string, dataUrl: string): string {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) throw new Error("That file is not a picture Claude can open. Use a PNG, JPEG or WebP picture.");
  const bytes = Buffer.from(match[2], "base64");
  const file = `${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 24)}.${match[1] === "jpeg" ? "jpg" : match[1]}`;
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

// The files of a folder with one ending, or none when it does not exist.
function filesIn(dir: string, ending: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(ending)) : [];
}

// Replaces one file by a copy, atomically, or removes it when the copy has none.
function mirrorFile(from: string, to: string): void {
  if (!fs.existsSync(from)) return fs.rmSync(to, { force: true });
  if (fs.existsSync(to) && fs.readFileSync(from).equals(fs.readFileSync(to))) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temp = `${to}.${process.pid}.tmp`;
  fs.copyFileSync(from, temp);
  fs.renameSync(temp, to);
}

// Makes the design files and drawings of one folder equal to those of another.
function mirrorDesign(from: string, to: string): void {
  for (const name of DESIGN_FILES) mirrorFile(path.join(from, "design", name), path.join(to, "design", name));
  const drawings = new Set([...filesIn(path.join(from, "visuals"), ".svg"), ...filesIn(path.join(to, "visuals"), ".svg")]);
  for (const name of drawings) mirrorFile(path.join(from, "visuals", name), path.join(to, "visuals", name));
}

/** The film and the drawings as they were before a message. */
export interface Snapshot {
  film: Film;
  rev: string;
  /** film.json byte for byte. */
  text: string;
  handEdited: boolean;
  dir: string;
}

/** Copies the film and its design files as they are now, before a message is carried out. */
export function takeSnapshot(filmId: string, messageId: string): void {
  const stored = readStoredFilm(filmId);
  if (!stored?.text) throw new Error(`There is no film "${filmId}".`);
  const dir = chatPath(filmId, "before", messageId);
  fs.rmSync(dir, { recursive: true, force: true });
  mirrorDesign(filmFolder(filmId), dir);
  writeJsonAtomic(path.join(dir, "before.json"), { text: stored.text, handEdited: isHandEdited(filmId) });
  const kept = readConversation(filmId).messages.slice(-SNAPSHOTS_KEPT).map((message) => message.id);
  for (const name of fs.readdirSync(chatPath(filmId, "before"))) {
    if (name !== messageId && !kept.includes(name)) fs.rmSync(chatPath(filmId, "before", name), { recursive: true, force: true });
  }
}

/** The copy taken before a message, or null when it is gone. */
export function readSnapshot(filmId: string, messageId: string): Snapshot | null {
  const dir = chatPath(filmId, "before", messageId);
  try {
    const { text, handEdited } = JSON.parse(fs.readFileSync(path.join(dir, "before.json"), "utf8")) as { text: string; handEdited: boolean };
    return { film: dropLegacyFilmBlocks(JSON.parse(text) as Film), rev: filmRevision(text), text, handEdited, dir };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Puts the design files and drawings of a snapshot back; the film itself goes through the guarded film write. */
export function restoreDesign(filmId: string, snapshot: Snapshot): void {
  mirrorDesign(snapshot.dir, filmFolder(filmId));
}

/** The drawings of a film as they are now, by name. */
export function readDrawings(filmId: string): Map<string, string> {
  const dir = path.join(filmFolder(filmId), "visuals");
  return new Map(filesIn(dir, ".svg").map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));
}

/** The names of the drawings that differ between a snapshot and the film's package now. */
export function changedDrawings(filmId: string, snapshot: Snapshot): string[] {
  const [before, now] = [path.join(snapshot.dir, "visuals"), path.join(filmFolder(filmId), "visuals")];
  const read = (dir: string, name: string) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8") : null);
  return [...new Set([...filesIn(before, ".svg"), ...filesIn(now, ".svg")])].filter((name) => read(before, name) !== read(now, name));
}
