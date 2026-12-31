/**
 * File Description: The owner's comments on the film: a text pinned to a spot of the picture at a moment, with the still they saw. A comment is open, sent or done. Done needs a real change of the film at its moment, never the agent's word alone, so an Undo or an answer without a change opens the comment again.
 * Inputs and outputs: a film id and a new, edited, reopened or deleted comment -> the stored comments; the comments and the conversation -> what the page shows and what one message to the agent carries.
 * Used by: backend/studioChat/chat.ts, backend/studioChat/routes.ts.
 */

import { buildTimeline } from "../../src/dl/camera";
import type { Film } from "../../src/dl/schema";
import { readFilm } from "../pipeline/filmStore";
import { ChatRefusal, UnreadableComments } from "./refusal";
import { readComments, saveCommentPicture, writeComments, type StoredComment } from "./store";
import type { ChatMessage, ChatView, CommentSpot, FilmComment, SentComment } from "./types";
import { sha256Hex } from "../sha256";

/** The most comments one film keeps. */
const MAX_COMMENTS = 200;

/** A comment as the page places it. */
export interface NewComment {
  /** Made by the page, so a repeated request places it once. */
  id: string;
  text: string;
  atSec: number;
  /** Where the marked part ends, for a comment on a part of the film. */
  toSec?: number;
  format: "long" | "reel";
  spot: CommentSpot;
  /** The picture the owner saw with the pin on it, as a data URL. */
  picture?: string;
}

// The scene that plays at a moment, and the moment counted from its start. A moment after the last scene has none.
function sceneAt(film: Film, atSec: number): FilmComment["scene"] {
  const frame = Math.round(atSec * film.fps);
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  const index = timeline.findIndex(({ from, to }) => frame >= from && frame < to);
  return index < 0 ? undefined : { id: timeline[index].shot.id, number: index + 1, atSec: Number(((frame - timeline[index].from) / film.fps).toFixed(3)) };
}

// A mark of when every scene plays up to the one at this moment. What comes later cannot move the moment.
function timingUpTo(film: Film, atSec: number): string {
  const frame = Math.round(atSec * film.fps);
  const scenes = buildTimeline(film, film.voiceover?.durationSec).filter(({ from }) => from <= frame).map(({ shot, from, to }) => [shot.id, from, to]);
  return sha256Hex(JSON.stringify(scenes)).slice(0, 16);
}

// What became of a comment that was sent.
function stateOf(comment: StoredComment, messages: readonly ChatMessage[]): FilmComment["state"] {
  if (comment.state !== "sent") return comment.state;
  const message = messages.find((one) => one.id === comment.messageId);
  if (!message) return "open";
  if (message.atTeam) return "sent";
  if (message.state === "waiting" || message.state === "working") return "sent";
  // New spoken words wait for the owner's own decision.
  if (message.spoken && message.spoken.state !== "left" && message.spoken.state !== "said") return "sent";
  if (!message.change || message.change.undone) return "open";
  // Only a comment the agent names and whose own moment, or some of its marked part, changed is done, also when it was sent alone; an unclear one stays open.
  const sent = message.comments?.find((one) => one.id === comment.id);
  return sent && !sent.filmChanged && message.carriedOut?.includes(sent.number) && message.change.stretches?.some(({ fromSec, toSec }) => (sent.toSec === undefined ? sent.atSec >= fromSec : sent.toSec > fromSec) && sent.atSec < toSec) ? "done" : "open";
}

// A film's comments as the page shows them, beside the conversation they were sent in.
function viewComments(filmId: string, messages: readonly ChatMessage[]): FilmComment[] {
  const stored = readComments(filmId);
  const film = stored.length > 0 ? readFilm(filmId) : null;
  return stored.map((comment) => {
    const { timing, messageId, ...shown } = comment;
    const state = stateOf(comment, messages);
    return {
      ...shown, state,
      ...(state !== "open" && messageId ? { messageId } : {}),
      ...(state !== "done" && film && timingUpTo(film, comment.toSec ?? comment.atSec) !== timing ? { filmChanged: true as const } : {}),
    };
  });
}

/** What the chat shows of the comments. It opens also when they cannot be read, and says so. */
export function showComments(filmId: string, messages: readonly ChatMessage[]): Pick<ChatView, "comments" | "commentsUnreadable"> {
  try {
    return { comments: viewComments(filmId, messages) };
  } catch (error) {
    if (error instanceof UnreadableComments) return { comments: [], commentsUnreadable: error.message };
    throw error;
  }
}

/** Places a comment. One that came before is not placed twice. */
export function addComment(filmId: string, { id, text, atSec, toSec, format, spot, picture }: NewComment): void {
  const film = readFilm(filmId);
  if (!film) throw new ChatRefusal(404, `There is no film "${filmId}".`);
  const comments = readComments(filmId);
  if (comments.some((one) => one.id === id)) return;
  if (comments.length >= MAX_COMMENTS) throw new ChatRefusal(409, `A film keeps ${MAX_COMMENTS} comments. Delete some that are done first.`);
  const scene = sceneAt(film, atSec);
  writeComments(filmId, [...comments, {
    id, number: Math.max(0, ...comments.map((one) => one.number)) + 1, at: new Date().toISOString(),
    text, atSec, ...(toSec === undefined ? {} : { toSec }), format, spot, state: "open", timing: timingUpTo(film, toSec ?? atSec),
    ...(scene ? { scene } : {}),
    ...(picture !== undefined ? { picture: saveCommentPicture(filmId, picture) } : {}),
  }]);
}

// Changes one comment that is not with the agent now.
function change(filmId: string, commentId: string, messages: readonly ChatMessage[], next: (comment: StoredComment) => StoredComment[]): void {
  const comments = readComments(filmId);
  const comment = comments.find((one) => one.id === commentId);
  if (!comment) throw new ChatRefusal(404, "This comment is gone.");
  if (stateOf(comment, messages) === "sent") throw new ChatRefusal(409, "This comment is with Claude. Wait for the answer, stop it, or decide about its new words first.");
  writeComments(filmId, comments.flatMap((one) => (one === comment ? next(one) : [one])));
}

/** Changes the words of a comment; one that was done is open again, because it asks for something new. */
export function editComment(filmId: string, commentId: string, text: string, messages: readonly ChatMessage[]): void {
  change(filmId, commentId, messages, ({ messageId: _sent, ...comment }) => [{ ...comment, text, state: "open" }]);
}

/** Opens a comment again. */
export function reopenComment(filmId: string, commentId: string, messages: readonly ChatMessage[]): void {
  change(filmId, commentId, messages, ({ messageId: _sent, ...comment }) => [{ ...comment, state: "open" }]);
}

/** Marks a comment as done by the owner's own word. */
export function closeComment(filmId: string, commentId: string, messages: readonly ChatMessage[]): void {
  change(filmId, commentId, messages, ({ messageId: _sent, ...comment }) => [{ ...comment, state: "done" }]);
}

/** Deletes a comment. The numbers of the others stay. */
export function deleteComment(filmId: string, commentId: string, messages: readonly ChatMessage[]): void {
  change(filmId, commentId, messages, () => []);
}

/** The open comments of a request, in the order of the film, as one message carries them. */
export function commentsToSend(filmId: string, ids: readonly string[], messages: readonly ChatMessage[]): SentComment[] {
  const open = viewComments(filmId, messages).filter((comment) => ids.includes(comment.id));
  if (open.length !== new Set(ids).size) throw new ChatRefusal(404, "One of these comments is gone.");
  if (open.some((comment) => comment.state !== "open")) throw new ChatRefusal(409, "One of these comments is not open. Open it again first.");
  return open.sort((a, b) => a.atSec - b.atSec || a.number - b.number)
    .map(({ id, number, text, atSec, toSec, format, spot, scene, picture, filmChanged }) => ({ id, number, text, atSec, ...(toSec === undefined ? {} : { toSec }), format, spot, scene, picture, filmChanged }));
}

/** Notes which message carries comments. */
export function markSent(filmId: string, ids: readonly string[], messageId: string): void {
  writeComments(filmId, readComments(filmId).map((comment) => (ids.includes(comment.id) ? { ...comment, state: "sent", messageId } : comment)));
}

/** Writes down what became of the sent comments, before their conversation is forgotten. Comments that cannot be read are left as they are. */
export function settleComments(filmId: string, messages: readonly ChatMessage[]): void {
  if (showComments(filmId, messages).commentsUnreadable) return;
  const comments = readComments(filmId);
  if (comments.length > 0) writeComments(filmId, comments.map(({ messageId: _sent, ...comment }, i) => ({ ...comment, state: stateOf(comments[i], messages) })));
}
