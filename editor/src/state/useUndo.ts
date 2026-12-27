/**
 * File Description: Undo in the Studio, the same from the header, from the keys and from the chat: it finds what goes back, asks once, and only then takes it back. A change by an agent goes back on the server with its drawings, its design and its voice; a step made by hand goes back in the open film.
 * Inputs and outputs: the open film's project and its chat -> what Undo would take back, the question while it is open, and the answers to it.
 * Used by: editor/src/App.tsx, editor/src/components/shell/UndoWindow.tsx.
 */

import { useCallback, useRef, useState } from "react";
import type { ChatMessage } from "../../../backend/studioChat/types";
import { messageName } from "../components/chat/filmWords";
import type { FilmChat } from "./useFilmChat";
import type { FilmProject } from "./useFilmProject";

/** What an Undo takes back, by its name; null when it was made outside this page and has none. */
type UndoTarget = { name: string | null } & ({ messageId: string } | { at: number });

/** The question on screen. */
export interface UndoQuestion {
  target: UndoTarget;
  working: boolean;
  /** Why nothing was undone, once that is so. */
  refusal: string | null;
}

export interface Undo {
  /** What the arrow takes back next; null when there is nothing. */
  next: UndoTarget | null;
  question: UndoQuestion | null;
  /** Asks about the newest change. */
  ask: () => void;
  /** Asks about the change of one message. */
  askMessage: (message: ChatMessage) => void;
  confirm: () => void;
  close: () => void;
}

// The newest change of the film: the chat knows its own by the revision on disk, also after a reload and when only a drawing changed.
function newestChange({ lastStep, cleanRev }: FilmProject, messages: ChatMessage[]): UndoTarget | null {
  const message = [...messages].reverse().find(({ change }) => change && !change.undone);
  const byHandSince = lastStep !== null && lastStep.label !== null && !lastStep.chatMessage && lastStep.at > Date.parse(message?.endedAt ?? "");
  if (message?.change && cleanRev !== null && message.change.afterRev === cleanRev && !byHandSince) return { messageId: message.id, name: messageName(message) };
  if (!lastStep) return null;
  return lastStep.chatMessage ? { messageId: lastStep.chatMessage, name: lastStep.label } : { at: lastStep.at, name: lastStep.label };
}

/** Keeps the one question of Undo. */
export function useUndo(project: FilmProject, chat: FilmChat, readOnly: boolean): Undo {
  const [question, setQuestion] = useState<UndoQuestion | null>(null);
  // Set at once, so a second press of the button in the same moment is not a second Undo.
  const working = useRef(false);
  const next = readOnly || project.isLoading ? null : newestChange(project, chat.messages);

  const open = (target: UndoTarget | null) => {
    if (target && !question) setQuestion({ target, working: false, refusal: null });
  };
  const { undoStep, undoMessage } = project, { undo: undoInChat } = chat;
  const confirm = useCallback(() => {
    if (!question || question.refusal || working.current) return;
    working.current = true;
    const { target } = question;
    setQuestion({ target, working: true, refusal: null });
    const done = "messageId" in target ? undoMessage(target.messageId, () => undoInChat(target.messageId)) : undoStep(target);
    void done
      .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
      .then((refusal) => setQuestion(refusal ? { target, working: false, refusal } : null))
      .finally(() => { working.current = false; });
  }, [question, undoStep, undoMessage, undoInChat]);

  return {
    next,
    question,
    ask: () => open(next),
    askMessage: (message) => open({ messageId: message.id, name: messageName(message) }),
    confirm,
    close: () => { if (!working.current) setQuestion(null); },
  };
}
