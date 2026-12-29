/**
 * File Description: The comments that wait to go out with the next message: they stand inside the message field, each with its number, its words and its moment; the done ones are a press away.
 * Inputs and outputs: the film's comments -> jumps to a comment's moment, and comments taken out again.
 * Used by: editor/src/components/chat/Composer.tsx.
 */

import { useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { FilmComment } from "../../../../backend/studioChat/types";
import type { FilmComments } from "../../state/useFilmComments";
import { cn } from "../ui";
import { whenOf } from "./CommentCards";
import { Pin } from "./Pin";

// One comment of the list; a click goes there.
function Row({ comment, onShow, onRemove }: { comment: FilmComment; onShow: () => void; onRemove?: () => void }) {
  return (
    <li data-tray-comment={comment.number} className="nb-row group flex items-start rounded-lg hover:bg-sunken">
      <button type="button" onClick={onShow} title="Go to this comment" className="grid min-w-0 flex-1 grid-cols-[24px_minmax(0,1fr)_auto] gap-2 p-1.5 text-left font-sans text-sm text-ink">
        <Pin number={comment.number} state={comment.state} />
        <span className={cn("line-clamp-3 self-center break-words", comment.state === "done" && "text-ink-soft")}>{comment.text}</span>
        <span className="text-xs leading-6 tabular-nums text-ink-soft">{comment.filmChanged ? "Film changed" : whenOf(comment)}</span>
      </button>
      {onRemove ? (
        <button type="button" onClick={onRemove} aria-label={`Delete comment ${comment.number}`} title="Delete" className="mr-0.5 mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-soft opacity-0 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"><X className="h-3.5 w-3.5" aria-hidden /></button>
      ) : null}
    </li>
  );
}

/** The waiting comments, in the order of the film. */
export function CommentTray({ comments }: { comments: FilmComments }) {
  const [showDone, setShowDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const { waiting } = comments;
  const done = comments.all.filter(({ state }) => state === "done");
  // A new comment is in sight, also in a long list.
  const count = waiting.length, held = useRef(count);
  useLayoutEffect(() => {
    if (count > held.current) list.current?.scrollTo({ top: list.current.scrollHeight });
    held.current = count;
  }, [count]);
  if (comments.unreadable) return <p role="alert" data-testid="comments-unreadable" className="px-1 font-sans text-sm text-danger-text">{comments.unreadable}</p>;
  if (count === 0 && done.length === 0) return null;
  const rows = [...waiting, ...(showDone ? done : [])];
  return (
    <section aria-label="Comments" className={cn("flex flex-col gap-1", rows.length > 0 && "border-b border-line pb-2")}>
      {rows.length > 0 ? (
        <ul ref={list} className="-mx-1 max-h-[172px] overflow-y-auto">
          {rows.map((comment) => <Row key={comment.id} comment={comment} onShow={() => comments.show(comment)} onRemove={comment.state === "open" ? () => void comments.remove(comment.id).then(setProblem) : undefined} />)}
        </ul>
      ) : null}
      {problem ? <p role="alert" className="px-1 font-sans text-sm text-danger-text">{problem}</p> : null}
      {done.length > 0 ? <button type="button" aria-pressed={showDone} onClick={() => setShowDone(!showDone)} className="self-start rounded-md px-1.5 py-0.5 font-sans text-xs text-ink-soft hover:bg-sunken hover:text-ink">{showDone ? "Hide done comments" : `${done.length} done`}</button> : null}
    </section>
  );
}
