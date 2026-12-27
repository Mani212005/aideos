/**
 * File Description: The open film's chat as the page holds it: the conversation from the Studio server, kept fresh while the agent works, and the requests that send a message, stop it, undo its change, take or leave a new spoken line or start over, and the owner's comments on the film.
 * Inputs and outputs: a film id (or null for none) -> the messages, whether the agent works on one, and those requests; each request resolves to null or to the sentence that says why it did not work.
 * Used by: editor/src/App.tsx, editor/src/state/useFilmComments.ts, editor/src/components/chat/FilmChat.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage, ChatMoment, ChatPicture, ChatView, FilmComment } from "../../../backend/studioChat/types";

/** How often the conversation is read while the agent works, and otherwise (ms). */
const WORKING_POLL_MS = 700;
const IDLE_POLL_MS = 10_000;

/** A message as the composer hands it over. */
export interface DraftMessage {
  text: string;
  moment?: ChatMoment;
  pictures: Array<{ kind: ChatPicture["kind"]; dataUrl: string }>;
}

export interface FilmChat {
  filmId: string | null;
  /** Who takes the next message, null when nobody can, undefined until the first answer. */
  answers: ChatView["answers"] | undefined;
  messages: ChatMessage[];
  /** The message the agent works on now. */
  working: ChatMessage | undefined;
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
  refresh: () => void;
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
      const res = await fetch(`/api/chat/${filmId}${path}`, init);
      const body = (await res.json().catch(() => null)) as (ChatView & { error?: string }) | null;
      if (!res.ok || !body) return body?.error ?? `The Studio did not answer (${res.status}).`;
      if (turn === asked.current) setView(body);
      return null;
    } catch {
      return "The Studio is not running. Your text is still here; send it when the Studio is back.";
    }
  }, [filmId]);

  const messages = useMemo(() => (view && view.filmId === filmId ? view.messages : []), [view, filmId]);
  const answers = view && view.filmId === filmId ? view.answers : undefined;
  const comments = useMemo(() => (view && view.filmId === filmId ? view.comments : []), [view, filmId]);
  const commentsUnreadable = (view?.filmId === filmId && view?.commentsUnreadable) || null;
  const working = messages.find((message) => message.state === "working");
  const open = messages.some((message) => message.state === "working" || message.state === "waiting" || message.spoken?.state === "speaking");

  useEffect(() => {
    if (!filmId) return;
    let live = true;
    const read = async () => {
      const problem = await request("");
      if (live) setUnreadable(problem);
    };
    void read();
    const timer = window.setInterval(() => void read(), open ? WORKING_POLL_MS : IDLE_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [filmId, open, request]);

  const send = useCallback(
    (draft: DraftMessage) =>
      request("", json("POST", { ...draft, id: newId("m") })),
    [request],
  );
  const stop = useCallback((messageId: string) => request(`/${messageId}/stop`, { method: "POST" }), [request]);
  const undo = useCallback((messageId: string) => request(`/${messageId}/undo`, { method: "POST" }), [request]);
  const again = useCallback((messageId: string) => request(`/${messageId}/again`, { method: "POST" }), [request]);
  const sayLine = useCallback((messageId: string) => request(`/${messageId}/say`, { method: "POST" }), [request]);
  const leaveLine = useCallback((messageId: string) => request(`/${messageId}/leave`, { method: "POST" }), [request]);
  const refresh = useCallback(() => void request(""), [request]);
  const clear = useCallback(() => request("", { method: "DELETE" }), [request]);

  const addComment = useCallback<FilmChat["addComment"]>((comment) => request("/comments", json("POST", comment)), [request]);
  const editComment = useCallback((id: string, text: string) => request(`/comments/${id}`, json("PUT", { text })), [request]);
  const deleteComment = useCallback((id: string) => request(`/comments/${id}`, { method: "DELETE" }), [request]);
  const setCommentDone = useCallback((id: string, done: boolean) => request(`/comments/${id}/${done ? "done" : "reopen"}`, { method: "POST" }), [request]);
  const sendComments = useCallback((ids: string[], beside: { text?: string; references?: string[] } = {}) => request("/comments/send", json("POST", { id: newId("m"), comments: ids, ...beside })), [request]);

  return { filmId, answers, messages, comments, commentsUnreadable, addComment, editComment, deleteComment, setCommentDone, sendComments, working, unreadable, send, stop, undo, again, sayLine, leaveLine, clear, refresh };
}
