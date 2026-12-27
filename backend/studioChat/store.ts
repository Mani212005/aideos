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
import { putPicturesBack } from "../pictures/cache";
import { showPinnedTakes } from "../pictures/cli";
import { resolvePackageDir } from "../videoPackageLoader";
import { writeJsonAtomic } from "../fsAtomic";
import type { RunAgent } from "../agentRun/agents";
import { z } from "zod";
import { ChatRefusal, UnreadableComments } from "./refusal";
import { dropLegacyFilmBlocks, type Film } from "../../src/dl/schema";
import type { ChatMessage, FilmComment } from "./types";

/** How many messages keep the copy of the film that Undo needs. */
const SNAPSHOTS_KEPT = 20;
/** Everything a change can touch besides film.json: the design with its build records, the drawings and the generated pictures. A copy names the parts it holds, and Undo leaves every other part alone. */
const DESIGN_FILES = ["design/design.json", "design/look.json", "design/base-film.json", "design/unedited-film.json", "design/status.json"];
const DRAWINGS = "visuals/*.svg", GENERATED = "visuals/generated";
const COPIED = [...DESIGN_FILES, DRAWINGS, GENERATED];
/** What a copy holds that was made before copies said so. */
const COPIED_BEFORE = [...DESIGN_FILES.slice(0, 3), DRAWINGS];

/** The largest still of a comment. */
const MAX_STILL_BYTES = 10 * 1024 * 1024;

/** A film's stored conversation. */
export interface Conversation {
  version: 1;
  messages: ChatMessage[];
  /** The agent's own session, so a follow-up continues where the last answer ended; rulesHash tracks which rules it already received. */
  session?: { agent: RunAgent; id: string; rulesHash?: string };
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

// The shape of the comments file; what a newer Studio adds beside it is kept.
const storedComments = z.object({
  version: z.literal(1),
  comments: z.array(z.looseObject({
    id: z.string(), number: z.number(), at: z.string(), text: z.string(), atSec: z.number(), timing: z.string(),
    format: z.enum(["long", "reel"]), state: z.enum(["open", "sent", "done"]),
    spot: z.looseObject({ kind: z.literal("point"), x: z.number(), y: z.number() }),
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

// Copies a file, as a clone that takes no room where the file system can do that.
function copyFileClone(from: string, to: string): void {
  try {
    fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE);
  } catch {
    fs.copyFileSync(from, to);
  }
}

// Replaces one file by a copy, atomically, or removes it when the copy has none.
function mirrorFile(from: string, to: string): void {
  if (!fs.existsSync(from)) return fs.rmSync(to, { force: true });
  if (fs.existsSync(to) && fs.readFileSync(from).equals(fs.readFileSync(to))) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temp = `${to}.${process.pid}.tmp`;
  copyFileClone(from, temp);
  fs.renameSync(temp, to);
}

// Makes the design files and drawings of one folder equal to those of another, as far as `parts` names them.
function mirrorDesign(from: string, to: string, parts: readonly string[]): void {
  for (const rel of DESIGN_FILES) if (parts.includes(rel)) mirrorFile(path.join(from, rel), path.join(to, rel));
  if (!parts.includes(DRAWINGS)) return;
  const [source, target] = [path.join(from, "visuals"), path.join(to, "visuals")];
  for (const name of new Set([...filesIn(source, ".svg"), ...filesIn(target, ".svg")])) mirrorFile(path.join(source, name), path.join(target, name));
}

/** Reads every design file and SVG drawing of a film into memory for per-step rollback checks (generated pictures stay as unused takes on failure). */
export function readDesignState(filmId: string): Map<string, Buffer> {
  const pkg = filmFolder(filmId);
  const out = new Map<string, Buffer>();
  for (const rel of DESIGN_FILES) {
    const full = path.join(pkg, rel);
    if (fs.existsSync(full)) out.set(rel, fs.readFileSync(full));
  }
  for (const name of filesIn(path.join(pkg, "visuals"), ".svg")) {
    const rel = path.join("visuals", name);
    out.set(rel, fs.readFileSync(path.join(pkg, rel)));
  }
  return out;
}

/** Restores only the design/drawing files that this run wrote (matching `written` bytes) so concurrent owner edits and earlier good steps stay untouched. */
export function restoreAgentDesignWrites(
  filmId: string,
  baseline: Map<string, Buffer>,
  written: Map<string, Buffer | null>,
): void {
  const pkg = filmFolder(filmId);
  for (const [rel, agentBytes] of written.entries()) {
    const full = path.join(pkg, rel);
    const nowExists = fs.existsSync(full);
    const nowBytes = nowExists ? fs.readFileSync(full) : null;
    // Never overwrite a newer owner edit made after the agent's own write.
    const stillAgentVersion = agentBytes === null ? nowBytes === null : nowBytes !== null && nowBytes.equals(agentBytes);
    if (!stillAgentVersion) continue;
    const prev = baseline.get(rel);
    if (!prev) {
      fs.rmSync(full, { force: true });
    } else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const temp = `${full}.${process.pid}.tmp`;
      fs.writeFileSync(temp, prev);
      fs.renameSync(temp, full);
    }
  }
}

/** The film and the drawings as they were before a message. */
export interface Snapshot {
  film: Film;
  rev: string;
  /** film.json byte for byte. */
  text: string;
  handEdited: boolean;
  /** The parts of the package this copy holds. */
  parts: readonly string[];
  dir: string;
}

/** Copies the film and its design files as they are now, before a message is carried out. */
export function takeSnapshot(filmId: string, messageId: string): void {
  const stored = readStoredFilm(filmId);
  if (!stored?.text) throw new Error(`There is no film "${filmId}".`);
  const dir = chatPath(filmId, "before", messageId);
  fs.rmSync(dir, { recursive: true, force: true });
  mirrorDesign(filmFolder(filmId), dir, COPIED);
  const pictures = path.join(filmFolder(filmId), GENERATED);
  for (const name of [".png", ".json"].flatMap((ending) => filesIn(pictures, ending))) mirrorFile(path.join(pictures, name), path.join(dir, GENERATED, name));
  writeJsonAtomic(path.join(dir, "before.json"), { text: stored.text, handEdited: isHandEdited(filmId), parts: COPIED });
  const kept = readConversation(filmId).messages.slice(-SNAPSHOTS_KEPT).map((message) => message.id);
  for (const name of fs.readdirSync(chatPath(filmId, "before"))) {
    if (name !== messageId && !kept.includes(name)) fs.rmSync(chatPath(filmId, "before", name), { recursive: true, force: true });
  }
}

/** The copy taken before a message, or null when it is gone. */
export function readSnapshot(filmId: string, messageId: string): Snapshot | null {
  const dir = chatPath(filmId, "before", messageId);
  try {
    const { text, handEdited, parts = COPIED_BEFORE } = JSON.parse(fs.readFileSync(path.join(dir, "before.json"), "utf8")) as { text: string; handEdited: boolean; parts?: string[] };
    return { film: dropLegacyFilmBlocks(JSON.parse(text) as Film), rev: filmRevision(text), text, handEdited, parts, dir };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Puts the design files, drawings and pictures of a snapshot back; the film itself goes through the guarded film write. No picture is ever deleted: one that was made since stays as an unused take. */
export function restoreDesign(filmId: string, snapshot: Snapshot): void {
  const pkg = filmFolder(filmId);
  mirrorDesign(snapshot.dir, pkg, snapshot.parts);
  if (snapshot.parts.includes(GENERATED)) putPicturesBack(path.join(snapshot.dir, GENERATED), pkg);
  showPinnedTakes(filmId);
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
