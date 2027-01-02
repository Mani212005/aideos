/**
 * File Description: The shapes of the Studio's film chat: one message is what the owner wrote together with what came of it (the answer, a question back, the change to the film). Free of Node so the editor shares it.
 * Inputs and outputs: none -> TypeScript types and the browser-safe limits of one message.
 * Used by: backend/studioChat/store.ts, backend/studioChat/chat.ts, backend/studioChat/comments.ts, backend/studioChat/changes.ts, backend/studioChat/routes.ts, editor/src/state/useFilmChat.ts, editor/src/components/chat/FilmChat.tsx.
 */

import type { AgentAlternative, SeatedMaker, TokenUsage } from "../agentRun/connectionTypes";

/** The most pictures one message carries, the moment's own picture included. */
export const MAX_CHAT_PICTURES = 7;
/** The most characters one message holds: far more than anyone types, small enough to hand to an agent. */
export const MAX_CHAT_TEXT = 40_000;

/** The most characters one comment holds. */
export const MAX_COMMENT_TEXT = 2_000;
/** The most comments one message carries, so the agent can look at the picture of each. */
export const MAX_COMMENTS_SENT = 20;

/** Where in the picture a comment is, in shares of its width and height, so it holds at every size; "whole" is about the whole picture. */
export type CommentSpot = { kind: "point"; x: number; y: number } | { kind: "whole" };

/** One comment of the owner on the film. */
export interface FilmComment {
  id: string;
  /** The number on its pin; it stays when others are deleted. */
  number: number;
  at: string;
  text: string;
  atSec: number;
  /** Where the marked part of the film ends; missing for a comment on one moment. */
  toSec?: number;
  format: "long" | "reel";
  spot: CommentSpot;
  /** The scene it was placed in, as counted then, and the second inside that scene. */
  scene?: { id: string; number: number; atSec: number };
  /** The still the owner saw, with the pin drawn on it. */
  picture?: string;
  /** "open": to be sent; "sent": the agent works on it, or its new words wait for the owner; "done": the film was changed for it. */
  state: "open" | "sent" | "done";
  /** The message that carried it. */
  messageId?: string;
  /** True when the scenes up to its moment play at other times since it was placed, so the film may show something else there now. */
  filmChanged?: true;
}

/** A comment as a message carries it: a copy, so a later edit does not change what was asked. */
export type SentComment = Pick<FilmComment, "id" | "number" | "text" | "atSec" | "toSec" | "format" | "spot" | "scene" | "picture" | "filmChanged">;

/** Where the owner was in the film when they wrote. */
export interface ChatMoment {
  atSec: number;
  format: "long" | "reel";
  /** What they had selected on the timeline, in plain words. */
  selected?: string[];
  /** The spot they clicked in the picture, as fractions of its width and height. */
  point?: { x: number; y: number };
  /** The tab of the Script page they have open; absent when they are somewhere else. */
  script?: ScriptPart;
}

/** One picture of a message: the film as the owner saw it, or a reference they added. */
export interface ChatPicture {
  file: string;
  kind: "moment" | "reference";
  /** The number of the comment this still belongs to. */
  comment?: number;
}

/** What a message changed in the film, read from the film itself and never from what the agent says. */
export interface ChatChange {
  /** What changed, in plain words: "Scene 3" or "Scenes 3 to 5" or "The music and sounds". */
  title: string;
  /** Where to look for it. */
  fromSec: number;
  toSec: number;
  /** Each changed scene, clip or drawing on its own, in seconds of the film as it was before; what has no moment, such as a colour, is not among them. */
  stretches?: Array<{ fromSec: number; toSec: number }>;
  /** The revision the film had when the agent was done; a later edit makes a plain undo unsafe. */
  afterRev: string;
  undone?: boolean;
  /** The message wrote the script: "only" when it changed nothing else, so it has no moment in the film. */
  script?: "only" | "too";
  /** Which scripts it wrote; a message from before the Short could be written wrote the full one. */
  scriptParts?: ScriptPart[];
}

/** One of a film's two scripts: the full (wide) film's or the Short's. */
export type ScriptPart = "full" | "short";

/** A script the agent showed only. */
export interface ScriptOffer {
  part: ScriptPart;
  script: string;
  /** The spoken lines, as the owner reads them in the chat. */
  lines: string[];
  /** The script as it was when this was shown; the button is refused when it differs. */
  was: string;
  /** The message that put it in. */
  putBy?: string;
}

/** What changing a line would do, for the owner to read before it happens. */
export interface SpokenLinePlan {
  /** The scene that says the line, as the timeline counts. */
  scene: number;
  /** Where that scene starts, in seconds. */
  atSec: number;
  before: string;
  after: string;
  /** Who speaks the film. */
  voice: "own" | "computer";
  /** True when the owner has to record the line; false when a computer voice says it or the recording already holds the words. */
  needsRecording: boolean;
  /** How much longer (or, negative, shorter) the film gets, estimated from the length of the words. */
  longerSec: number;
  /** True when the film's Short has a cut and a narration of its own, which keep the old words. */
  shortKeepsOld: boolean;
}

/** A change of one spoken line that the agent prepared. Nothing happens to the film until the owner says so. */
export interface SpokenProposal extends SpokenLinePlan {
  /**
   * "offered": the owner decides; "speaking": the computer voice says it now; "recording": the script has it and the owner's
   * recording is awaited; "said": it is in the film; "left": the owner does not want it.
   */
  state: "offered" | "speaking" | "recording" | "said" | "left";
  /** Why it did not work the last time. */
  problem?: string;
}

type ChatState = "waiting" | "working" | "answered" | "failed" | "stopped";

/** One message of the owner and what came of it. */
export interface ChatMessage {
  /** The script tool refused to change the owner's own words in this message, so the answer to its question may allow it. */
  keptWords?: boolean;
  id: string;
  at: string;
  text: string;
  /** The piece of the team's work that wrote this message; without it the owner did. */
  team?: string;
  /** The Lead's work the owner wrote this to while the team was at the film. */
  toTeam?: string;
  /** Set while that Lead is at work: whether it has read this yet. Not stored. */
  atTeam?: "unread" | "read";
  moment?: ChatMoment;
  /** What the owner wrote beside the comments of this message; its text holds it too. */
  words?: string;
  /** The comments on the film this message carries; its text lists them too. */
  comments?: SentComment[];
  /** The numbers of the comments the agent says it carried out. Only its word: a comment is done only when the film changed at its moment too. */
  carriedOut?: number[];
  pictures: ChatPicture[];
  state: ChatState;
  /** Who took the message, once it started. */
  agentLabel?: string;
  startedAt?: string;
  endedAt?: string;
  /** What the agent is doing now, in plain words. */
  doing?: string;
  /** The agent's words: still growing while it works, final once it ended. */
  answer?: string;
  /** Answers the agent offers to its own question, shown as buttons. */
  choices?: string[];
  /** The parts of the film where its change met an edit of the owner, who was asked which version they want. */
  clashes?: string[];
  change?: ChatChange;
  /** True when this message only undid an earlier agent change (so it has no new change card of its own, yet did change the film back). */
  undid?: true;
  spoken?: SpokenProposal;
  /** A script shown without being written, which the owner can put in with a button. */
  offered?: ScriptOffer;
  /** Why it failed, and what to do about it. */
  error?: string;
  /** Who could answer it instead, when its maker cannot work now. */
  alternatives?: AgentAlternative[];
  /** Official tokens reported by the maker for this message (read, written, thinking when reported). */
  usage?: TokenUsage;
}

/** One picture the owner attached on the first page. */
export interface FilmOrderPicture {
  order: number;
  file: string;
  name: string;
}

/** One labelled choice from the first page, as handed to the model. */
export interface FilmOrderLine {
  label: string;
  value: string;
}

/** What the owner ordered on the first page, read from the exact files the model receives. */
export interface FilmOrder {
  /** Labelled choices in fixed order (Format, Voice, Cuts, Channel, Look, plus any filled-in vision answers). */
  lines: FilmOrderLine[];
  /** Storyboard pictures the owner attached on the first page, in order. */
  pictures: FilmOrderPicture[];
  /** The script saved in the film package, used when no opening wish holds the raw submitted text. */
  script: string;
  /** When the order was placed (ISO timestamp). */
  at: string;
}

/** What the panel reads. */
export interface ChatView {
  filmId: string;
  /** Who takes the next message; null when nobody can. */
  answers: SeatedMaker | null;
  /** What the owner ordered on the first page, when this film was started with vision answers. */
  order?: FilmOrder;
  messages: ChatMessage[];
  comments: FilmComment[];
  /** Why the comments cannot be read, when they cannot. */
  commentsUnreadable?: string;
}
