/**
 * File Description: The list of the owner's comments beside the chat: every open one with its number and moment, one button that sends them all to Claude, and the done ones on request.
 * Inputs and outputs: the film's comments -> jumps to a comment's moment, and all open comments sent as one message.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import { useState } from "react";
import { MAX_COMMENTS_SENT, type FilmComment } from "../../../../backend/studioChat/types";
import type { FilmComments } from "../../state/useFilmComments";
import { clock } from "../chat/filmWords";
import { Button, cn } from "../ui";
import { COMMENT_STATE, pinClass } from "./CommentPins";

// One comment of the list; a click goes there.
function Row({ comment, onShow }: { comment: FilmComment; onShow: () => void }) {
  return (
    <li>
      <button type="button" onClick={onShow} title="Go to this comment" className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left font-sans text-sm text-ink hover:bg-sunken">
        <span className={cn("h-6 w-6 shrink-0", pinClass(comment.state === "done"))}>{comment.number}</span>
        <span className={cn("min-w-0 flex-1 truncate", comment.state === "done" && "text-ink-soft")}>{comment.text}</span>
        <span className="shrink-0 text-xs tabular-nums text-ink-soft">{comment.state === "sent" ? COMMENT_STATE.sent : comment.filmChanged ? "Film changed" : clock(comment.atSec)}</span>
      </button>
    </li>
  );
}

/** The comments of the film, in its order. */
export function CommentList({ comments, busy, disabled }: { comments: FilmComments; busy: boolean; disabled: boolean }) {
  const [showDone, setShowDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (comments.unreadable) return <p role="alert" data-testid="comments-unreadable" className="shrink-0 border-t border-line p-3 font-sans text-sm text-danger-text">{comments.unreadable}</p>;
  if (comments.all.length === 0) return null;
  const ordered = [...comments.all].sort((a, b) => a.atSec - b.atSec || a.number - b.number);
  const [open, done] = [ordered.filter(({ state }) => state === "open"), ordered.filter(({ state }) => state === "done")];
  const rows = showDone ? ordered : ordered.filter(({ state }) => state !== "done");
  const next = open.slice(0, MAX_COMMENTS_SENT);
  return (
    <section aria-label="Comments" data-testid="comment-list" className="flex max-h-[40%] shrink-0 flex-col gap-2 border-t border-line p-3">
      <div className="flex min-h-8 items-center gap-2">
        <h3 className="min-w-0 flex-1 font-sans text-sm font-semibold text-ink">Comments</h3>
        {done.length > 0 ? <Button size="sm" tone="ghost" aria-pressed={showDone} onClick={() => setShowDone(!showDone)}>{showDone ? "Hide done" : `${done.length} done`}</Button> : null}
        {open.length > 0 ? (
          <Button size="sm" tone="primary" disabled={disabled || busy} title={`Send ${next.length === 1 ? "this comment" : `${next.length} comments`} to Claude`} onClick={async () => setProblem(await comments.send(next.map(({ id }) => id)))}>
            {open.length === 1 ? "Send to Claude" : `Send ${next.length} to Claude`}
          </Button>
        ) : null}
      </div>
      {problem ? <p role="alert" className="font-sans text-sm text-danger-text">{problem}</p> : null}
      {rows.length > 0 ? <ul className="min-h-0 overflow-y-auto">{rows.map((comment) => <Row key={comment.id} comment={comment} onShow={() => comments.show(comment)} />)}</ul> : null}
    </section>
  );
}
