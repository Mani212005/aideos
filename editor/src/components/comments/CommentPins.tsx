/**
 * File Description: The comments on the picture of the film: a click anywhere on the picture starts one there, and the numbered pins stand at their moment, each with its tip on the spot, so it does not hide what it is about.
 * Inputs and outputs: the film's comments -> the layer over the preview; the card beside a pin is CommentCards.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useRef } from "react";
import { Check } from "lucide-react";
import type { FilmComments } from "../../state/useFilmComments";
import { cn } from "../ui";
import { pinClass } from "./Pin";

/** The layer over the film picture. */
export function CommentPins({ comments, moving }: { comments: FilmComments; moving: boolean }) {
  const { here, draft, opened } = comments;
  const hint = useRef<HTMLSpanElement>(null);
  return (
    <>
      <button
        type="button"
        aria-label="Comment on the picture"
        data-testid="comment-place"
        className="group absolute inset-0 z-20 cursor-crosshair"
        onPointerMove={(event) => {
          if (!hint.current || event.pointerType === "touch") return;
          const box = event.currentTarget.getBoundingClientRect();
          hint.current.style.opacity = "1";
          hint.current.style.transform = `translate(${event.clientX - box.left + 14}px, ${event.clientY - box.top + 12}px)`;
        }}
        onClick={(event) => {
          event.stopPropagation();
          const box = event.currentTarget.getBoundingClientRect();
          const share = (at: number, from: number, size: number) => Math.min(1, Math.max(0, (at - from) / size));
          // Pressed with a key it has no place, so the comment starts in the middle.
          comments.place(event.detail === 0 ? { x: 0.5, y: 0.5 } : { x: share(event.clientX, box.left, box.width), y: share(event.clientY, box.top, box.height) });
        }}
      >
        {draft || opened || comments.marking ? null : (
          <span ref={hint} aria-hidden className="pointer-events-none absolute left-0 top-0 hidden whitespace-nowrap rounded-md bg-matte opacity-0 px-2 py-1 font-sans text-xs font-semibold text-matte-text [@media(hover:hover)]:group-hover:block">Click to comment</span>
        )}
      </button>
      {moving ? null : here.map((comment) => comment.spot.kind === "whole" ? null : (
        <div key={comment.id} data-comment-pin={comment.number} className="absolute z-30 h-0 w-0" style={{ left: `${comment.spot.x * 100}%`, top: `${comment.spot.y * 100}%` }}>
          <button
            type="button"
            aria-label={`Comment ${comment.number}: ${comment.text}`}
            title={comment.text}
            className={cn("absolute bottom-0 left-0 h-7 w-7 shadow-float", pinClass(comment.state))}
            onClick={(event) => {
              event.stopPropagation();
              if (opened === comment) comments.close();
              else comments.show(comment);
            }}
          >
            {comment.state === "done" ? <Check className="h-3.5 w-3.5" strokeWidth={3.5} aria-hidden /> : comment.number}
          </button>
        </div>
      ))}
      {draft?.spot.kind === "point" ? (
        <div className="absolute z-30 h-0 w-0" style={{ left: `${draft.spot.x * 100}%`, top: `${draft.spot.y * 100}%` }}>
          <span key={`${draft.spot.x} ${draft.spot.y}`} aria-hidden data-comment-draft className={cn("nb-drop absolute bottom-0 left-0 h-7 w-7 shadow-float", pinClass("open"))}>{draft.number}</span>
        </div>
      ) : null}
    </>
  );
}
