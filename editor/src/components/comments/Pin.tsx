/**
 * File Description: The number of a comment, drawn the same everywhere: on the picture, on the timeline, on its card, beside the message field and in the conversation. A done one shows a tick.
 * Inputs and outputs: a number and the comment's state -> the mark.
 * Used by: editor/src/components/comments/{CommentPins,CommentCards,CommentTray}.tsx, editor/src/components/timeline/TimelineRuler.tsx, editor/src/components/chat/SentComments.tsx.
 */

import { Check } from "lucide-react";
import type { FilmComment } from "../../../../backend/studioChat/types";
import { cn } from "../ui";

/** The shape and colours of a comment's number; it breathes while somebody works on it. */
export function pinClass(state: FilmComment["state"]): string {
  return cn(
    "flex shrink-0 items-center justify-center rounded-full rounded-bl-[4px] border-2 border-pin-ink font-sans text-xs font-bold leading-none tabular-nums text-pin-ink",
    state === "done" ? "bg-pin-done" : "bg-pin",
    state === "sent" && "nb-breathe",
  );
}

/** The mark itself. */
export function Pin({ number, state, className }: { number: number; state: FilmComment["state"]; className?: string }) {
  return (
    <span data-pin key={state} className={cn("h-6 w-6", pinClass(state), state === "done" && "nb-pop", className)}>
      {state === "done" ? <Check className="h-3 w-3" strokeWidth={3.5} aria-label={`${number}, done`} /> : number}
    </span>
  );
}
