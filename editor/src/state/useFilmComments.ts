/**
 * File Description: The owner's comments on the open film as the page works with them: choosing a spot, the comment being written, the one that is open, and the ones pinned to the moment on screen.
 * Inputs and outputs: the film's chat, the picture on screen and the way to a moment -> the comments and what can be done with them.
 * Used by: editor/src/App.tsx, editor/src/screens/EditStage.tsx, editor/src/components/comments/CommentPins.tsx, editor/src/components/comments/CommentList.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FilmComment } from "../../../backend/studioChat/types";
import { filmPicture } from "../components/chat/pictures";
import type { Format } from "../formats";
import type { FilmChat } from "./useFilmChat";

/** How far from its moment a pin still shows (seconds): enough to see it while looking around, too short to cover another scene. */
const PIN_SHOWS_SEC = 0.5;
/** How long a comment waits for a picture that is still being drawn (ms), and how often it looks. */
const PICTURE_WAIT_MS = 3_000;
const PICTURE_POLL_MS = 100;

/** A comment that is being written, held at the moment where its spot was chosen. */
interface DraftComment {
  number: number;
  atSec: number;
  format: Format;
  x: number;
  y: number;
  picture: Promise<string | null>;
}

export interface FilmComments {
  filmId: string;
  all: FilmComment[];
  /** Why the comments cannot be read, when they cannot. */
  unreadable: string | null;
  /** The comments of this format whose moment is on screen. */
  here: FilmComment[];
  /** True while the next click on the film chooses a spot. */
  placing: boolean;
  setPlacing: (placing: boolean) => void;
  draft: DraftComment | null;
  place: (spot: { x: number; y: number }) => void;
  /** Saves the comment being written; answers with why not. */
  save: (text: string) => Promise<string | null>;
  cancel: () => void;
  /** The comment whose card is open. */
  opened: FilmComment | null;
  close: () => void;
  /** Goes to a comment's moment and format and opens it. */
  show: (comment: FilmComment) => void;
  edit: (id: string, text: string) => Promise<string | null>;
  remove: (id: string) => Promise<string | null>;
  setDone: (id: string, done: boolean) => Promise<string | null>;
  send: (ids: string[]) => Promise<string | null>;
}

// Waits until the picture on screen is drawn, and takes it with the pin on it.
async function takeStill(container: () => HTMLElement | null, pin: { x: number; y: number; number: number }): Promise<string | null> {
  for (const end = Date.now() + PICTURE_WAIT_MS; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, PICTURE_POLL_MS))) {
    const picture = filmPicture(container(), pin, pin.number);
    if (picture) return picture;
  }
  return null;
}

/** Keeps the comments of the open film. `look` pauses the film and puts it on screen; `goTo` also moves it to a moment. */
export function useFilmComments({ filmId, chat, atSec, format, picture, look, goTo, onSend }: {
  filmId: string;
  chat: FilmChat;
  atSec: number;
  format: Format;
  picture: () => HTMLElement | null;
  look: () => void;
  goTo: (atSec: number, format: Format) => void;
  /** Called when comments were sent, so the conversation can be shown. */
  onSend: () => void;
}): FilmComments {
  const [placing, choose] = useState(false);
  const [draft, setDraft] = useState<DraftComment | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const all = chat.comments;
  const here = useMemo(() => all.filter((comment) => comment.format === format && Math.abs(comment.atSec - atSec) < PIN_SHOWS_SEC), [all, format, atSec]);

  // A spot belongs to the film and the format it was chosen in.
  useEffect(() => {
    choose(false);
    setDraft(null);
    setOpenId(null);
  }, [filmId]);
  useEffect(() => setDraft((now) => (now && now.format !== format ? null : now)), [format]);
  useEffect(() => {
    if (!placing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") choose(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [placing]);

  const setPlacing = useCallback((on: boolean) => {
    if (on) {
      look();
      setDraft(null);
      setOpenId(null);
    }
    choose(on);
  }, [look]);
  const place = ({ x, y }: { x: number; y: number }) => {
    const number = Math.max(0, ...all.map((comment) => comment.number)) + 1;
    setDraft({ number, atSec, format, x, y, picture: takeStill(picture, { x, y, number }) });
    choose(false);
  };
  const save = async (text: string) => {
    if (!draft) return null;
    const still = await draft.picture;
    const refusal = await chat.addComment({ text, atSec: draft.atSec, format: draft.format, spot: { kind: "point", x: draft.x, y: draft.y }, ...(still ? { picture: still } : {}) });
    if (!refusal) setDraft(null);
    return refusal;
  };
  const show = (comment: FilmComment) => {
    setDraft(null);
    goTo(comment.atSec, comment.format);
    setOpenId(comment.id);
  };
  const send = async (ids: string[]) => {
    const refusal = await chat.sendComments(ids);
    if (!refusal) {
      setOpenId(null);
      onSend();
    }
    return refusal;
  };
  // The card belongs to a pin, so it goes when its moment does.
  const opened = here.find((comment) => comment.id === openId) ?? null;

  return {
    filmId, all, unreadable: chat.commentsUnreadable, here, placing, setPlacing, draft, place, save, cancel: () => setDraft(null), opened, close: () => setOpenId(null), show,
    edit: chat.editComment, remove: chat.deleteComment, setDone: chat.setCommentDone, send,
  };
}
