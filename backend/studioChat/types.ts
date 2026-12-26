/**
 * File Description: The shapes of the Studio's film chat: one message is what the owner wrote together with what came of it (the answer, a question back, the change to the film). Free of Node so the editor shares it.
 * Inputs and outputs: none -> TypeScript types and the browser-safe limits of one message.
 * Used by: backend/studioChat/store.ts, backend/studioChat/chat.ts, backend/studioChat/changes.ts, backend/studioChat/routes.ts, editor/src/state/useFilmChat.ts, editor/src/components/chat/FilmChat.tsx.
 */

/** The most pictures one message carries, the moment's own picture included. */
export const MAX_CHAT_PICTURES = 7;
/** The most characters one message holds: far more than anyone types, small enough to hand to an agent. */
export const MAX_CHAT_TEXT = 40_000;

/** Where the owner was in the film when they wrote. */
export interface ChatMoment {
  atSec: number;
  format: "long" | "reel";
  /** What they had selected on the timeline, in plain words. */
  selected?: string[];
  /** The spot they clicked in the picture, as fractions of its width and height. */
  point?: { x: number; y: number };
}

/** One picture of a message: the film as the owner saw it, or a reference they added. */
export interface ChatPicture {
  file: string;
  kind: "moment" | "reference";
}

/** What a message changed in the film, read from the film itself and never from what the agent says. */
export interface ChatChange {
  /** What changed, in plain words: "Scene 3" or "Scenes 3 to 5" or "The music and sounds". */
  title: string;
  /** Where to look for it. */
  fromSec: number;
  toSec: number;
  /** The revision the film had when the agent was done; a later edit makes a plain undo unsafe. */
  afterRev: string;
  undone?: boolean;
}

export type ChatState = "waiting" | "working" | "answered" | "failed" | "stopped";

/** One message of the owner and what came of it. */
export interface ChatMessage {
  id: string;
  at: string;
  text: string;
  moment?: ChatMoment;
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
  change?: ChatChange;
  /** Why it failed, and what to do about it. */
  error?: string;
}

/** What the panel reads. */
export interface ChatView {
  filmId: string;
  messages: ChatMessage[];
}
