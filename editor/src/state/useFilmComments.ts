/**
 * File Description: The owner's comments on the open film as the page works with them: the one being written (on a spot, on a moment or on a marked part), the part that is marked while the film runs, the comment that is open, and the ones pinned to the moment on screen.
 * Inputs and outputs: the film, its chat, its playhead and the picture on screen -> the comments and what can be done with them.
 * Used by: editor/src/App.tsx, editor/src/screens/EditStage.tsx, editor/src/components/comments/*.tsx, editor/src/components/timeline/CalmTimeline.tsx, editor/src/components/chat/FilmChat.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CommentSpot, FilmComment } from "../../../backend/studioChat/types";
import type { Film } from "../../../src/dl/schema";
import { filmPicture } from "../components/chat/pictures";
import type { Format } from "../formats";
import type { PreviewController } from "../preview/previewController";
import { edgesOf, nearestEdge, nextEdge, sceneParts, wordParts, type FilmPart, type ScenePart, type WordPart } from "../utils/filmParts";
import { newId, type FilmChat } from "./useFilmChat";

/** How far from its moment a pin still shows (seconds): enough to see it while looking around, too short to cover another scene. */
const PIN_SHOWS_SEC = 0.5;
/** How long a comment waits for a picture that is still being drawn (ms), and how often it looks. */
const PICTURE_WAIT_MS = 3_000;
const PICTURE_POLL_MS = 100;
/** The shortest part that can be marked; anything shorter is a comment on one moment (seconds). */
const SHORTEST_PART_SEC = 0.15;
/** How far the end of a part may move to land between two words (seconds): somebody who presses a key is this late. */
const SNAP_SEC = 0.2;

/** A comment that is being written, held at the moment or the part it is about. */
export interface DraftComment {
  number: number;
  atSec: number;
  toSec?: number;
  format: Format;
  spot: CommentSpot;
  /** What is written so far; it goes along when the owner chooses another spot. */
  text: string;
  /** True when the cursor belongs in the field at once. */
  write: boolean;
  picture: Promise<string | null>;
}

export interface FilmComments {
  filmId: string;
  scenes: ScenePart[];
  words: WordPart[];
  all: FilmComment[];
  /** The open ones in the order of the film: they wait beside the message field. */
  waiting: FilmComment[];
  /** Why the comments cannot be read, when they cannot. */
  unreadable: string | null;
  /** The comments of this format whose moment is on screen. */
  here: FilmComment[];
  /** True while a comment can be sent at once: nobody works on the film. */
  free: boolean;
  draft: DraftComment | null;
  /** Starts a comment on a spot of the picture, in shares of its width and height. */
  place: (spot: { x: number; y: number }) => void;
  /** Starts a comment on the moment on screen. */
  onMoment: () => void;
  /** Starts a comment on a part of the film. */
  onPart: (part: FilmPart, write?: boolean) => void;
  /** Makes the marked part one word longer or shorter. */
  grow: (direction: 1 | -1) => void;
  /** The part the timeline shows as chosen: marked now, being written about, or of the open comment. */
  part: FilmPart | null;
  /** True while the film runs and a part grows with it. */
  marking: boolean;
  startMarking: () => void;
  stopMarking: () => void;
  write: (text: string) => void;
  /** Saves the comment being written, and sends it at once when asked to; answers with why not. */
  save: (text: string, now?: boolean) => Promise<string | null>;
  cancel: () => void;
  /** Closes any open comment card, draft, or active part marking without opening a new card. */
  dismiss: () => void;
  /** The comment whose card is open. */
  opened: FilmComment | null;
  close: () => void;
  /** Goes to a comment's moment and format and opens it. */
  show: (comment: FilmComment) => void;
  edit: (id: string, text: string) => Promise<string | null>;
  remove: (id: string) => Promise<string | null>;
  setDone: (id: string, done: boolean) => Promise<string | null>;
  send: (ids: string[], beside?: { text?: string; references?: string[] }) => Promise<string | null>;
}

// Waits until the picture of a frame is drawn, and takes it, with the pin on it when the comment has a spot.
async function takeStill(container: () => HTMLElement | null, frame: number, spot: CommentSpot, number: number): Promise<string | null> {
  for (const end = Date.now() + PICTURE_WAIT_MS; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, PICTURE_POLL_MS))) {
    const node = container();
    if (node?.querySelector("canvas")?.dataset.stageFrame !== String(frame)) continue;
    const picture = spot.kind === "point" ? filmPicture(node, spot, number) : filmPicture(node);
    if (picture) return picture;
  }
  return null;
}

/** Keeps the comments of the open film. `look` pauses the film and puts it on screen; `goTo` also moves it to a moment. */
export function useFilmComments({ film, chat, frame, playing, lastFrame, format, preview, look, goTo, onSend }: {
  film: Film;
  chat: FilmChat;
  frame: number;
  playing: boolean;
  /** The last frame of the film on screen. */
  lastFrame: number;
  format: Format;
  preview: PreviewController;
  look: () => void;
  goTo: (atSec: number, format: Format) => void;
  /** Called when comments were sent, so the conversation can be shown. */
  onSend: () => void;
}): FilmComments {
  const { id: filmId, fps } = film;
  const atSec = frame / fps;
  const [draft, setDraft] = useState<DraftComment | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [markFrom, setMarkFrom] = useState<number | null>(null);
  const words = useMemo(() => wordParts(film), [film]);
  const scenes = useMemo(() => sceneParts(film, words), [film, words]);
  const edges = useMemo(() => edgesOf(scenes, words), [scenes, words]);
  const all = chat.comments;
  const waiting = useMemo(() => all.filter(({ state }) => state === "open").sort((a, b) => a.atSec - b.atSec || a.number - b.number), [all]);
  const here = useMemo(() => all.filter((comment) => comment.format === format && atSec > comment.atSec - PIN_SHOWS_SEC && atSec < (comment.toSec ?? comment.atSec) + PIN_SHOWS_SEC), [all, format, atSec]);

  // A spot belongs to the film and the format it was chosen in.
  useEffect(() => {
    setDraft(null);
    setOpenId(null);
    setMarkFrom(null);
  }, [filmId]);
  useEffect(() => setDraft((now) => (now && now.format !== format ? null : now)), [format]);

  // Begins a comment at a frame; words that were not saved yet go along to the new place.
  const begin = (at: number, about: { toSec?: number; spot: CommentSpot }, write: boolean) => {
    const number = Math.max(0, ...all.map((comment) => comment.number)) + 1;
    setOpenId(null);
    setDraft((now) => ({ number, atSec: at / fps, format, ...about, text: now?.text ?? "", write, picture: takeStill(preview.getContainerNode, at, about.spot, number) }));
  };
  const place = ({ x, y }: { x: number; y: number }) => {
    look();
    begin(preview.getCurrentFrame(), { spot: { kind: "point", x, y } }, true);
  };
  const onMoment = () => {
    look();
    begin(preview.getCurrentFrame(), { spot: { kind: "whole" } }, true);
  };
  const onPart = ({ fromSec, toSec }: FilmPart, write = false) => {
    const from = Math.min(lastFrame, Math.round(fromSec * fps));
    goTo(from / fps, format);
    begin(from, { toSec, spot: { kind: "whole" } }, write);
  };

  const cancel = useCallback(() => setDraft(null), []);
  const dismiss = useCallback(() => {
    setDraft(null);
    setOpenId(null);
    setMarkFrom((prev) => {
      if (prev !== null) preview.pause();
      return null;
    });
  }, [preview]);
  const startMarking = () => {
    const from = frame >= lastFrame - 1 ? 0 : frame;
    setDraft(null);
    setOpenId(null);
    look();
    if (from !== frame) goTo(0, format);
    setMarkFrom(from / fps);
    preview.play();
  };
  const stopMarking = () => {
    if (markFrom === null) return;
    preview.pause();
    setMarkFrom(null);
    const until = preview.getCurrentFrame() / fps;
    if (until - markFrom < SHORTEST_PART_SEC) return onMoment();
    const [fromSec, toSec] = [nearestEdge(edges, markFrom, SNAP_SEC), nearestEdge(edges, until, SNAP_SEC)];
    onPart(toSec - fromSec > SHORTEST_PART_SEC ? { fromSec, toSec } : { fromSec: markFrom, toSec: until }, true);
  };
  // The film can stop by itself, at its end or by its own button: then the part ends there.
  const stop = useRef(stopMarking);
  stop.current = stopMarking;
  const ran = useRef(false);
  useEffect(() => {
    if (markFrom !== null && ran.current && !playing) stop.current();
    ran.current = markFrom !== null && playing;
  }, [markFrom, playing]);

  const grow = (direction: 1 | -1) => {
    const now: FilmPart = draft?.toSec === undefined ? { fromSec: nearestEdge(edges, atSec), toSec: nearestEdge(edges, atSec) } : { fromSec: draft.atSec, toSec: draft.toSec };
    const to = nextEdge(edges, now.toSec, direction);
    if (to === null) return;
    if (to - now.fromSec > SHORTEST_PART_SEC) onPart({ fromSec: now.fromSec, toSec: to });
    else setDraft(null);
  };

  const send: FilmComments["send"] = async (ids, beside) => {
    const refusal = await chat.sendComments(ids, beside);
    if (!refusal) {
      setOpenId(null);
      onSend();
    }
    return refusal;
  };
  const save: FilmComments["save"] = async (text, now = false) => {
    if (!draft) return null;
    const still = await draft.picture;
    const id = newId("c");
    const refusal = await chat.addComment({ id, text, atSec: draft.atSec, ...(draft.toSec === undefined ? {} : { toSec: draft.toSec }), format: draft.format, spot: draft.spot, ...(still ? { picture: still } : {}) });
    if (refusal) return refusal;
    setDraft(null);
    // The comment is kept already; a refusal to send leaves it waiting beside the message.
    return now ? send([id]) : null;
  };
  const show = (comment: FilmComment) => {
    setDraft(null);
    setMarkFrom(null);
    goTo(comment.atSec, comment.format);
    setOpenId(comment.id);
  };
  // The card belongs to a moment, so it goes when the moment does.
  const opened = here.find((comment) => comment.id === openId) ?? null;
  const about = draft ?? opened;
  const part = markFrom !== null ? { fromSec: markFrom, toSec: Math.max(atSec, markFrom + 1 / fps) } : about?.toSec !== undefined ? { fromSec: about.atSec, toSec: about.toSec } : null;

  return {
    filmId, scenes, words, all, waiting, unreadable: chat.commentsUnreadable, here, free: !chat.messages.some(({ state }) => state === "working" || state === "waiting"),
    draft, place, onMoment, onPart, grow, part, marking: markFrom !== null, startMarking, stopMarking,
    write: (text: string) => setDraft((now) => (now ? { ...now, text } : now)), save, cancel, dismiss, opened, close: () => setOpenId(null), show,
    edit: chat.editComment, remove: chat.deleteComment, setDone: chat.setCommentDone, send,
  };
}
