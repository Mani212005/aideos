/**
 * File Description: The one card of the comments: beside the spot, over the marked part or over the moment it is about. It says what the comment is about, takes the words with a few ready ones, and adds the comment or sends it at once; an existing comment can be read, changed, closed or deleted there.
 * Inputs and outputs: the film's comments and the name of who works on the film -> a card that stays inside the window.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Trash2, X } from "lucide-react";
import type { FilmComment } from "../../../../backend/studioChat/types";
import type { DraftComment, FilmComments } from "../../state/useFilmComments";
import { formatTimecode } from "../../utils/time";
import { saidIn } from "../../utils/filmParts";
import { Button, Textarea } from "../ui";
import { fly } from "./fly";
import { Pin } from "./Pin";

/** The card's width, and its distance from what it is about and from the window's edges (px). */
const CARD_WIDTH = 324;
const CARD_GAP = 14;
const EDGE = 8;

/** Ready words: nobody has to find the first sentence. */
const IDEAS = {
  spot: ["Make this bigger", "Another colour", "Take this away"],
  part: ["Shorter pauses", "Say it differently", "Move it to the start"],
};
const TAKE_OUT = "Take this part out of the film.";

/** What a comment's state is called. */
const COMMENT_STATE: Record<FilmComment["state"], string> = { open: "Open", sent: "Being worked on", done: "Done" };

/** When a comment is: a moment, or from one to the other. */
export function whenOf({ atSec, toSec }: { atSec: number; toSec?: number }): string {
  return toSec === undefined ? formatTimecode(atSec, true) : `${formatTimecode(atSec, true)} to ${formatTimecode(toSec, true)}`;
}

// The element a card belongs to, and whether the card stands over it. Where it is not on screen the picture takes its place.
function anchorOf(comments: FilmComments): { node: Element; above: boolean } | null {
  const about = comments.draft ?? comments.opened;
  if (!about) return null;
  const find = (selector: string) => {
    const node = document.querySelector(selector);
    return node && node.getClientRects().length > 0 ? node : null;
  };
  if (about.spot.kind === "point") {
    const pin = find(comments.draft ? "[data-comment-draft]" : `[data-comment-pin="${about.number}"] button`);
    if (pin) return { node: pin, above: false };
  }
  const node = about.toSec !== undefined ? find("[data-film-part]") : comments.draft ? find("[data-film-now]") : find(`[data-comment-mark="${about.number}"]`);
  if (node) return { node, above: true };
  const controls = find("[data-film-controls]");
  return controls && { node: controls, above: true };
}

// The card's frame, moved so that all of it is in the window.
function Card({ comments, label, children, keep, onLeave }: { comments: FilmComments; label: string; children: ReactNode; /** True while a press elsewhere must not lose what is written. */ keep: boolean; onLeave: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const latest = useRef(comments);
  latest.current = comments;
  // Unseen until it is placed, but there: a hidden field could not take the cursor. It follows whatever moves its place: a scroll, a new size, a pin that was drawn a moment later.
  useLayoutEffect(() => {
    let turn = 0;
    const place = () => {
      turn = requestAnimationFrame(place);
      const anchor = anchorOf(latest.current);
      if (!anchor || !card.current) return;
      const box = anchor.node.getBoundingClientRect(), { offsetWidth: width, offsetHeight: height } = card.current;
      const within = (value: number, size: number, room: number) => Math.max(EDGE, Math.min(value, room - size - EDGE));
      // On a narrow window there is no room beside a pin, so the card goes under it and leaves the spot in sight.
      const under = !anchor.above && box.right + CARD_GAP + width + EDGE > window.innerWidth && box.left - CARD_GAP - width < EDGE;
      const beside = box.right + CARD_GAP + width + EDGE <= window.innerWidth ? box.right + CARD_GAP : box.left - CARD_GAP - width;
      const left = Math.round(within(anchor.above || under ? box.left + box.width / 2 - width / 2 : beside, width, window.innerWidth));
      const top = Math.round(within(anchor.above ? box.top - height - CARD_GAP + 4 : under ? box.bottom + CARD_GAP : box.top - 14, height, window.innerHeight));
      setAt((now) => (now && now.left === left && now.top === top ? now : { left, top }));
    };
    place();
    return () => cancelAnimationFrame(turn);
  }, []);
  // A press on something else leaves the card; the film, its timeline and the comments beside the message lead to a new one themselves.
  const leave = useRef(() => {});
  leave.current = () => { if (!keep) onLeave(); };
  useEffect(() => {
    const press = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('[data-testid="comment-card"], [data-testid="comment-place"], [data-testid="timeline-pane"], [data-comment-pin], [data-testid="film-chat"]')) leave.current();
    };
    window.addEventListener("pointerdown", press);
    return () => window.removeEventListener("pointerdown", press);
  }, []);
  return createPortal(
    <div
      ref={card}
      role="dialog"
      aria-label={label}
      data-testid="comment-card"
      className="nb-card fixed z-[60] flex flex-col gap-2 rounded-lg border border-line bg-paper-2 p-3 font-sans text-sm text-ink shadow-float"
      style={{ width: `min(${CARD_WIDTH}px, calc(100vw - ${2 * EDGE}px))`, left: at?.left ?? 0, top: at?.top ?? 0, opacity: at ? 1 : 0 }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onLeave();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

// The first line of a card: its number, what it is about and when, and the way out.
function About({ number, state, what, when, onClose }: { number: number; state: FilmComment["state"]; what: string; when: string; onClose: () => void }) {
  return (
    <p className="flex items-center gap-2">
      <Pin number={number} state={state} />
      <strong className="min-w-0 truncate font-semibold" title={what}>{what}</strong>
      <span className="ml-auto shrink-0 text-xs tabular-nums text-ink-soft">{when}</span>
      <button type="button" aria-label="Close" title="Close (Esc)" onClick={onClose} className="-mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-soft hover:bg-sunken hover:text-ink"><X className="h-3.5 w-3.5" aria-hidden /></button>
    </p>
  );
}

interface WordsProps {
  text: string;
  onText: (text: string) => void;
  hint: string;
  ideas?: string[];
  action: string;
  /** True when the cursor belongs in the field at once. */
  write: boolean;
  /** Saves the words, or saves and sends them; answers with why not. */
  onSave: (text: string, now: boolean) => Promise<string | null>;
  /** True while the comment can also be sent at once. */
  free: boolean;
  children?: ReactNode;
}

// The field of a comment: Enter saves, Command or Control with Enter sends at once, Shift with Enter starts a new line.
function Words({ text, onText, hint, ideas = [], action, write, onSave, free, children }: WordsProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (write) field.current?.focus({ preventScroll: true });
  }, [write]);
  useLayoutEffect(() => {
    if (!field.current) return;
    field.current.style.height = "auto";
    field.current.style.height = `${Math.min(150, field.current.scrollHeight + 2)}px`;
  }, [text]);
  const save = async (now: boolean) => {
    if (!text.trim()) return field.current?.focus();
    if (saving) return;
    setSaving(true);
    setProblem(await onSave(text.trim(), now));
    setSaving(false);
  };
  return (
    <>
      <Textarea
        ref={field}
        rows={1}
        value={text}
        maxLength={2000}
        aria-label="Your comment"
        data-testid="comment-field"
        placeholder={hint}
        className="min-h-10 resize-none"
        onChange={(event) => onText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void save(free && (event.metaKey || event.ctrlKey));
        }}
      />
      {ideas.length && !text.trim() ? (
        <div className="flex flex-wrap gap-1.5">
          {ideas.map((idea) => <button key={idea} type="button" onClick={() => { onText(idea); field.current?.focus({ preventScroll: true }); }} className="nb-interactive min-h-8 rounded-full bg-select-tint px-3 font-sans text-xs text-ink">{idea}</button>)}
        </div>
      ) : null}
      {problem ? <p role="alert" className="text-danger-text">{problem}</p> : null}
      <div className="flex items-center gap-1.5">
        <Button size="md" tone="primary" className="px-3" disabled={saving} title={`${action} (Enter)`} onClick={() => void save(false)}>{action}</Button>
        {free ? <Button size="md" tone="ghost" className="px-3" disabled={saving} title="Send only this one now (Cmd+Enter)" onClick={() => void save(true)}>Send now</Button> : null}
        {children}
      </div>
    </>
  );
}

// A new comment.
function Draft({ comments, draft }: { comments: FilmComments; draft: DraftComment }) {
  const { scenes, words } = comments;
  const isPart = draft.toSec !== undefined;
  const scene = scenes.find(({ fromSec, toSec }) => draft.atSec >= fromSec && draft.atSec < toSec);
  const said = isPart ? saidIn(words, { fromSec: draft.atSec, toSec: draft.toSec! }) : "";
  const what = isPart ? (said ? `"${said}"` : "A pause") : draft.spot.kind === "point" ? `This spot${scene ? ` in scene ${scene.number}` : ""}` : "This moment";
  /** Keeps the comment and lets its number travel to where it waits. */
  const save = async (text: string, now: boolean) => {
    const from = document.querySelector('[data-comment-draft], [data-testid="comment-card"] [data-pin]')?.getBoundingClientRect();
    const refusal = await comments.save(text, now);
    if (!refusal && !now && from) fly(from, `[data-tray-comment="${draft.number}"] [data-pin]`);
    return refusal;
  };
  return (
    <>
      <About number={draft.number} state="open" what={what} when={whenOf(draft)} onClose={comments.cancel} />
      <Words key={`${draft.atSec} ${draft.toSec} ${draft.spot.kind === "point" ? `${draft.spot.x} ${draft.spot.y}` : ""}`} text={draft.text} onText={comments.write} write={draft.write} action="Add" onSave={save} free={comments.free}
        hint={isPart ? "What should change in this part?" : "What should change here?"} ideas={isPart ? IDEAS.part : draft.spot.kind === "point" ? IDEAS.spot : []}>
        {isPart ? (
          <Button size="md" tone="ghost" className="ml-auto px-3 text-danger-text hover:text-danger-text" title={comments.free ? "Ask for this part to be taken out now" : "Add this to your comments"} onClick={() => void save(TAKE_OUT, comments.free)}
            onPointerEnter={() => document.querySelector("[data-film-part]")?.setAttribute("data-going", "")} onPointerLeave={() => document.querySelector("[data-film-part]")?.removeAttribute("data-going")}>Take it out</Button>
        ) : null}
      </Words>
    </>
  );
}

// An existing comment with what can be done with it.
function Opened({ comment, comments }: { comment: FilmComment; comments: FilmComments }) {
  const [text, setText] = useState(comment.text);
  const [problem, setProblem] = useState<string | null>(null);
  const { id, state } = comment;
  /** Runs a request and shows its refusal. */
  const run = async (request: Promise<string | null>) => setProblem(await request);
  const remove = <Button size="md" tone="ghost" iconOnly className="ml-auto" title="Delete" aria-label="Delete this comment" onClick={() => void run(comments.remove(id))}><Trash2 className="h-4 w-4" aria-hidden /></Button>;
  return (
    <>
      <About number={comment.number} state={state} what={`Comment ${comment.number}`} when={`${whenOf(comment)}${state === "open" ? "" : `, ${COMMENT_STATE[state].toLowerCase()}`}`} onClose={comments.close} />
      {comment.filmChanged ? (
        <div className="flex flex-col gap-2 text-xs text-ink-soft">
          <p><strong className="font-semibold text-ink">The film has changed since.</strong> This moment may show something else now.{comment.picture ? " You saw this:" : ""}</p>
          {comment.picture ? <img src={`/api/chat/${comments.filmId}/picture/${comment.picture}`} alt="The film when you wrote this" className="max-h-40 self-start rounded-lg border border-line" /> : null}
        </div>
      ) : null}
      {problem ? <p role="alert" className="text-danger-text">{problem}</p> : null}
      {state === "open" ? (
        <>
          <p className="sr-only">{comment.text}</p>
          <Words text={text} onText={setText} hint="What should change here?" action="Save" write={false} free={comments.free}
            onSave={async (words, now) => {
              const refusal = words === comment.text ? null : await comments.edit(id, words);
              if (refusal) return refusal;
              if (now) return comments.send([id]);
              comments.close();
              return null;
            }}>
            <Button size="md" tone="ghost" className="px-3" title="It is done already" onClick={() => void run(comments.setDone(id, true))}>Done</Button>
            {remove}
          </Words>
        </>
      ) : (
        <>
          <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{comment.text}</p>
          {state === "done" ? <div className="flex items-center gap-1.5"><Button size="md" onClick={() => void run(comments.setDone(id, false))}>Open again</Button>{remove}</div> : null}
        </>
      )}
    </>
  );
}

/** The open card, when there is one. */
export function CommentCards({ comments }: { comments: FilmComments }) {
  const { draft, opened } = comments;
  if (draft) return <Card comments={comments} label={draft.toSec === undefined ? "New comment" : "This part of the film"} keep={draft.text.trim() !== ""} onLeave={comments.cancel}><Draft comments={comments} draft={draft} /></Card>;
  if (opened) return <Card key={opened.id} comments={comments} label={`Comment ${opened.number}`} keep={false} onLeave={comments.close}><Opened key={`${opened.id} ${opened.state}`} comment={opened} comments={comments} /></Card>;
  return null;
}
