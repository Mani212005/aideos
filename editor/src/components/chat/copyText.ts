/**
 * File Description: What a copy button of the chat puts on the clipboard: the owner's words with their comments, or an answer without the marks it is written with, or the sentence of an error.
 * Inputs and outputs: a message or an answer -> plain text, without button labels or moments of the film.
 * Used by: editor/src/components/chat/FilmChat.tsx, editor/src/components/team/TeamCard.tsx.
 */

import type { ChatMessage } from "../../../../backend/studioChat/types";
import { answerBlocks, type Words } from "./answerBlocks";

/** What the owner wrote: the comments as they stand in the bubble, then the words below them. */
export function messageCopyText({ comments, words, text }: Pick<ChatMessage, "comments" | "words" | "text">): string {
  const own = comments && !words ? "" : (words ?? text);
  return [...(comments ?? []).map((comment) => comment.text), own].filter(Boolean).join("\n");
}

// The words of one line, without their looks.
const joined = (words: Words[]) => words.map(({ text }) => text).join("");

/** An answer as it reads on screen, with its lists marked. */
export function answerCopyText(answer: string): string {
  return answerBlocks(answer)
    .map((block) => block.kind === "list"
      ? block.items.map((words, at) => `${block.start === null ? "-" : `${block.start + at}.`} ${joined(words)}`).join("\n")
      : joined(block.words))
    .join("\n\n");
}

/** The sentence of an error box, without the buttons under it. */
export function errorCopyText({ error }: Pick<ChatMessage, "error">): string {
  return (error ?? "").trim();
}
