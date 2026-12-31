/**
 * File Description: The comments of one message in the conversation: number, words and moment, each ticked off as soon as the film changed where it asked for it.
 * Inputs and outputs: the comments a message carried and the film's comments as they are now -> rows; a click goes to the comment.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import type { ChatMessage } from "../../../../backend/studioChat/types";
import type { FilmComments } from "../../state/useFilmComments";
import { whenOf } from "../comments/CommentCards";
import { Pin } from "../comments/Pin";

/** The rows. A comment that was deleted since keeps its words but leads nowhere. */
export function SentComments({ message, comments }: { message: ChatMessage; comments: FilmComments }) {
  return (
    <ul className="flex flex-col">
      {message.comments?.map((sent) => {
        const now = comments.all.find(({ id }) => id === sent.id);
        // Another message may have taken it up again; then this one no longer says what became of it.
        const mine = now?.messageId === message.id || now?.state === "done";
        return (
          <li key={sent.id}>
            <button type="button" disabled={!now} onClick={() => now && comments.show(now)} title={now ? "Go to this comment" : undefined} className="grid w-full grid-cols-[24px_minmax(0,1fr)_auto] gap-2 rounded-lg p-1.5 text-left font-sans text-sm text-ink enabled:hover:bg-select/10">
              <Pin number={sent.number} state={now && mine ? now.state : "open"} />
              <span className="select-text self-center break-words">{sent.text}</span>
              <span className="text-xs leading-6 tabular-nums text-ink-soft">{whenOf(sent)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
