/**
 * File Description: The open film's chat as the page holds it: the conversation from the Studio server, kept fresh while the agent works, and the requests that send a message, stop it, undo its change, take or leave a new spoken line or start over, and the owner's comments on the film.
 * Inputs and outputs: a film id (or null for none) -> the messages, whether the agent works on one, and those requests; each request resolves to null or to the sentence that says why it did not work.
 * Used by: editor/src/App.tsx, editor/src/state/useFilmComments.ts, editor/src/components/chat/FilmChat.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage, ChatMoment, ChatPicture, ChatView, FilmComment, FilmOrder } from "../../../backend/studioChat/types";
import { NotRunningError, send as sendRequest } from "./ask";

/** How often the conversation is read while the agent works, and otherwise (ms). */
const WORKING_POLL_MS = 700;
const IDLE_POLL_MS = 10_000;

/** A message as the composer hands it over. */
export interface DraftMessage {
  text: string;
  moment?: ChatMoment;
  pictures: Array<{ kind: ChatPicture["kind"]; dataUrl: string }>;
  /** For the team, also when nobody of it works right now. */
  toTeam?: boolean;
}

export interface FilmChat {
  filmId: string | null;
  /** Who takes the next message, null when nobody can, undefined until the first answer. */
  answers: ChatView["answers"] | undefined;
  /** What the owner ordered on the first page, when this film was started with vision answers. */
  order: FilmOrder | undefined;
  messages: ChatMessage[];
  /** The message the agent works on now. */
  working: ChatMessage | undefined;
  /** Includes queued messages and spoken edits while the chat polls for progress. */
  busy: boolean;
  /** Why the conversation cannot be read, when it cannot. */
  unreadable: string | null;
  send: (draft: DraftMessage) => Promise<string | null>;
  stop: (messageId: string) => Promise<string | null>;
  undo: (messageId: string) => Promise<string | null>;
  /** Sends a message that failed once more. */
  again: (messageId: string) => Promise<string | null>;
  /** Agrees to a new spoken line. */
  sayLine: (messageId: string) => Promise<string | null>;
  /** Puts a new spoken line aside. */
  leaveLine: (messageId: string) => Promise<string | null>;
  /** Puts in a script the agent only showed. */
  putScript: (messageId: string) => Promise<string | null>;
  clear: () => Promise<string | null>;
  comments: FilmComment[];
  /** Why the comments cannot be read, when they cannot. */
  commentsUnreadable: string | null;
  addComment: (comment: Pick<FilmComment, "id" | "text" | "atSec" | "toSec" | "format" | "spot"> & { picture?: string }) => Promise<string | null>;
  editComment: (id: string, text: string) => Promise<string | null>;
  deleteComment: (id: string) => Promise<string | null>;
  setCommentDone: (id: string, done: boolean) => Promise<string | null>;
  /** Sends open comments as one message, with what the owner wrote and showed beside them. */
  sendComments: (ids: string[], beside?: { text?: string; references?: string[] }) => Promise<string | null>;
  /** Reads the conversation now, when something outside this panel may have moved it on. */
  refresh: () => Promise<void>;
}

/** A new id, so a repeated request is taken once. */
export const newId = (kind: "m" | "c") => `${kind}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
// A request with a JSON body.
const json = (method: "POST" | "PUT", body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Keeps a film's chat. */
export function useFilmChat(filmId: string | null): FilmChat {
  const [view, setView] = useState<ChatView | null>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  // An answer that was asked for before a newer one must not overwrite it.
  const asked = useRef(0);

  /** Sends one chat request and shows the conversation it answers with. */
  const request = useCallback(async (path: string, init?: RequestInit): Promise<string | null> => {
    if (!filmId) return "Open a film first.";
    const turn = ++asked.current;
    try {
      const body = await sendRequest<ChatView>(`/api/chat/${filmId}${path}`, init);
      if (turn === asked.current) setView(body);
      return null;
    } catch (error) {
      return error instanceof NotRunningError ? "The Studio is not running. Your text is still here; send it when the Studio is back." : error instanceof Error ? error.message : String(error);
    }
  }, [filmId]);

  const messages = useMemo(() => (view && view.filmId === filmId ? view.messages : []), [view, filmId]);
  const answers = view && view.filmId === filmId ? view.answers : undefined;
  const order = view && view.filmId === filmId ? view.order : undefined;
  const comments = useMemo(() => (view && view.filmId === filmId ? view.comments : []), [view, filmId]);
  const commentsUnreadable = (view?.filmId === filmId && view?.commentsUnreadable) || null;
  const working = messages.find((message) => message.state === "working");
  const busy = messages.some((message) => message.state === "working" || message.state === "waiting" || message.spoken?.state === "speaking");

  useEffect(() => {
    if (!filmId) return;
    let live = true;
    const read = async () => {
      const problem = await request("");
      if (live) setUnreadable(problem);
    };
    void read();
    const timer = window.setInterval(() => void read(), busy ? WORKING_POLL_MS : IDLE_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [filmId, busy, request]);

  const send = (draft: DraftMessage) => request("", json("POST", { ...draft, id: newId("m") }));
  const stop = (messageId: string) => request(`/${messageId}/stop`, { method: "POST" });
  const undo = useCallback((messageId: string) => request(`/${messageId}/undo`, { method: "POST" }), [request]);
  const again = (messageId: string) => request(`/${messageId}/again`, { method: "POST" });
  const sayLine = (messageId: string) => request(`/${messageId}/say`, { method: "POST" });
  const leaveLine = (messageId: string) => request(`/${messageId}/leave`, { method: "POST" });
  const putScript = (messageId: string) => request(`/${messageId}/put`, { method: "POST" });
  const refresh = useCallback(async () => {
    await request("");
  }, [request]);
  const clear = () => request("", { method: "DELETE" });

  const addComment: FilmChat["addComment"] = (comment) => request("/comments", json("POST", comment));
  const editComment = (id: string, text: string) => request(`/comments/${id}`, json("PUT", { text }));
  const deleteComment = (id: string) => request(`/comments/${id}`, { method: "DELETE" });
  const setCommentDone = (id: string, done: boolean) => request(`/comments/${id}/${done ? "done" : "reopen"}`, { method: "POST" });
  const sendComments = (ids: string[], beside: { text?: string; references?: string[] } = {}) => request("/comments/send", json("POST", { id: newId("m"), comments: ids, ...beside }));

  return { filmId, answers, order, messages, comments, commentsUnreadable, addComment, editComment, deleteComment, setCommentDone, sendComments, working, busy, unreadable, send, stop, undo, again, sayLine, leaveLine, putScript, clear, refresh };
}
