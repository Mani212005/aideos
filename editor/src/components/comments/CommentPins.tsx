/**
 * File Description: The comments on the picture of the film: the click that chooses a spot, the numbered pins at their moment, and the card beside a pin to write, read, change, send or delete a comment.
 * Inputs and outputs: the film's comments -> pins over the preview and a card that stays inside the window.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Trash2 } from "lucide-react";
import type { FilmComment } from "../../../../backend/studioChat/types";
import type { FilmComments } from "../../state/useFilmComments";
import { clock } from "../chat/filmWords";
import { Button, Textarea, cn } from "../ui";

/** The card's width, and its distance from the pin and from the window's edges (px). */
const CARD_WIDTH = 288;
const CARD_GAP = 14;
const EDGE = 8;

/** A numbered mark; `done` ones step back. */
export function pinClass(done: boolean): string {
  return cn("flex items-center justify-center rounded-full border-2 border-matte-text font-sans text-xs font-semibold tabular-nums", done ? "bg-ink-mute text-paper" : "bg-select text-select-ink");
}

// A card beside its pin, moved so that all of it is in the window.
function Card({ label, children, onEscape }: { label: string; children: ReactNode; onEscape: () => void }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  // Unseen until it is placed, but there: a hidden field could not take the cursor. Runs after every render: the preview can change its size, and the card its height.
  useLayoutEffect(() => {
    const place = () => {
      if (!anchor.current || !card.current) return;
      const pin = anchor.current.getBoundingClientRect();
      const right = pin.left + CARD_GAP + 8;
      const left = Math.max(EDGE, right + CARD_WIDTH + EDGE <= window.innerWidth ? right : pin.left - CARD_GAP - 8 - CARD_WIDTH);
      const top = Math.max(EDGE, Math.min(pin.top - 16, window.innerHeight - card.current.offsetHeight - EDGE));
      setAt((now) => (now && now.left === left && now.top === top ? now : { left, top }));
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });
  return (
    <>
      <span ref={anchor} aria-hidden className="absolute left-1/2 top-1/2" />
      {createPortal(
        <div
          ref={card}
          role="dialog"
          aria-label={label}
          data-testid="comment-card"
          className="fixed z-[60] flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-3 font-sans text-sm text-ink"
          style={{ width: CARD_WIDTH, left: at?.left ?? 0, top: at?.top ?? 0, opacity: at ? 1 : 0 }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") onEscape();
          }}
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}

// The field of a comment: Enter saves, Shift and Enter starts a new line.
function Words({ start, action, onSave, onCancel }: { start: string; action: string; onSave: (text: string) => Promise<string | null>; onCancel: () => void }) {
  const [text, setText] = useState(start);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    if (!text.trim() || saving) return;
    setSaving(true);
    setProblem(await onSave(text.trim()));
    setSaving(false);
  };
  return (
    <>
      <Textarea
        autoFocus
        rows={3}
        value={text}
        maxLength={2000}
        aria-label="Your comment"
        data-testid="comment-field"
        placeholder="What should be different here?"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void save();
        }}
      />
      {problem ? <p role="alert" className="text-danger-text">{problem}</p> : null}
      <div className="flex justify-end gap-1.5">
        <Button size="sm" tone="ghost" onClick={onCancel}>Cancel</Button>
        <Button size="sm" tone="primary" disabled={saving || !text.trim()} onClick={() => void save()}>{action}</Button>
      </div>
    </>
  );
}

/** What a comment's state is called. */
export const COMMENT_STATE: Record<FilmComment["state"], string> = { open: "Open", sent: "With Claude", done: "Done" };

// An existing comment with what can be done with it.
function Opened({ comment, comments }: { comment: FilmComment; comments: FilmComments }) {
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (request: Promise<string | null>) => setProblem(await request);
  const { id, state } = comment;
  return (
    <>
      <p className="flex items-center gap-2 text-xs text-ink-soft"><strong className="font-semibold text-ink">Comment {comment.number}</strong><span className="tabular-nums">{clock(comment.atSec)}</span><span className="ml-auto">{COMMENT_STATE[state]}</span></p>
      {editing ? (
        <Words start={comment.text} action="Save" onCancel={() => setEditing(false)} onSave={async (text) => {
          const refusal = await comments.edit(id, text);
          if (!refusal) setEditing(false);
          return refusal;
        }} />
      ) : <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{comment.text}</p>}
      {comment.filmChanged ? (
        <div className="flex flex-col gap-2 text-xs text-ink-soft">
          <p><strong className="font-semibold text-ink">The film has changed since.</strong> This moment may show something else now.{comment.picture ? " You saw this:" : ""}</p>
          {comment.picture ? <img src={`/api/chat/${comments.filmId}/picture/${comment.picture}`} alt="The film when you wrote this" className="max-h-40 self-start rounded-lg border border-line" /> : null}
        </div>
      ) : null}
      {problem ? <p role="alert" className="text-danger-text">{problem}</p> : null}
      {editing || state === "sent" ? null : (
        <div className="flex flex-wrap gap-1.5">
          {state === "open" ? <Button size="sm" tone="primary" onClick={() => void run(comments.send([id]))}>Send to Claude</Button> : <Button size="sm" onClick={() => void run(comments.setDone(id, false))}>Open again</Button>}
          <Button size="sm" onClick={() => setEditing(true)}>Edit</Button>
          {state === "open" ? <Button size="sm" onClick={() => void run(comments.setDone(id, true))}>Done</Button> : null}
          <Button size="sm" iconOnly className="ml-auto" title="Delete" aria-label="Delete this comment" onClick={() => void run(comments.remove(id))}><Trash2 className="h-3.5 w-3.5" aria-hidden /></Button>
        </div>
      )}
    </>
  );
}

/** The layer over the film picture. */
export function CommentPins({ comments }: { comments: FilmComments }) {
  const { here, placing, draft, opened } = comments;
  return (
    <>
      {here.map((comment) => (
        <div key={comment.id} className={cn("absolute h-0 w-0", opened === comment ? "z-40" : "z-30")} style={{ left: `${comment.spot.x * 100}%`, top: `${comment.spot.y * 100}%` }}>
          <button
            type="button"
            data-comment-pin={comment.number}
            aria-label={`Comment ${comment.number}: ${comment.text}`}
            title={comment.text}
            className={cn("absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2", pinClass(comment.state === "done"))}
            onClick={(event) => {
              event.stopPropagation();
              if (opened === comment) comments.close();
              else comments.show(comment);
            }}
          >
            {comment.state === "done" ? <Check className="h-3.5 w-3.5" aria-hidden /> : comment.number}
          </button>
          {opened === comment ? <Card label={`Comment ${comment.number}`} onEscape={comments.close}><Opened key={comment.id} comment={comment} comments={comments} /></Card> : null}
        </div>
      ))}
      {draft ? (
        <div className="absolute z-40 h-0 w-0" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}>
          <span aria-hidden data-comment-draft className={cn("absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2", pinClass(false))}>{draft.number}</span>
          <Card label="New comment" onEscape={comments.cancel}>
            <p className="flex items-center gap-2 text-xs text-ink-soft"><strong className="font-semibold text-ink">Comment {draft.number}</strong><span className="tabular-nums">{clock(draft.atSec)}</span></p>
            <Words key={`${draft.x} ${draft.y}`} start="" action="Save" onSave={comments.save} onCancel={comments.cancel} />
          </Card>
        </div>
      ) : null}
      {placing ? (
        <button
          type="button"
          aria-label="Click the spot for your comment"
          data-testid="comment-place"
          className="absolute inset-0 z-50 cursor-crosshair"
          onClick={(event) => {
            event.stopPropagation();
            const box = event.currentTarget.getBoundingClientRect();
            const share = (at: number, from: number, size: number) => Math.min(1, Math.max(0, (at - from) / size));
            comments.place({ x: share(event.clientX, box.left, box.width), y: share(event.clientY, box.top, box.height) });
          }}
        >
          <span className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 whitespace-nowrap rounded-lg bg-matte px-3 py-1.5 font-sans text-sm text-matte-text">Click a spot</span>
        </button>
      ) : null}
    </>
  );
}
