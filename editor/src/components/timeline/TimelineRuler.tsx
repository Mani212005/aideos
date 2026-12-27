/**
 * File Description: Time ruler for the Aideos timeline.
 * Draws a tick scale whose label density adapts to the current zoom so the ruler is readable from
 * a ten second close-up to a five minute overview, hosts the playhead grab target, and marks the owner's comments at their moments and along their parts. Labels are
 * mono timecodes so they line up column-wise with every other number in the editor.
 * Inputs and outputs: timeline duration, zoom factor, playhead frame -> calibrated time ruler and playhead marker.
 * Used by: editor/src/components/TimelineEditor.tsx, editor/src/components/timeline/CalmTimeline.tsx.
 */

import type { FilmComment } from "../../../../backend/studioChat/types";
import { cn } from "../ui";
import { formatTimecode } from "../../utils/time";
import { Check } from "lucide-react";
import { pinClass } from "../comments/Pin";

/** Candidate tick intervals in seconds, chosen so labelled ticks stay about 90 pixels apart. */
const TICK_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const TARGET_TICK_PX = 90;

/** Pick the tick interval that keeps labels comfortably spaced at the current zoom. */
export function tickStepForZoom(pxPerSec: number): number {
  for (const step of TICK_STEPS) {
    if (step * pxPerSec >= TARGET_TICK_PX) return step;
  }
  return TICK_STEPS[TICK_STEPS.length - 1];
}

/** Half a comment's mark, and how far marks stand apart so that each can be read and pressed (px). */
const MARK_HALF_PX = 12;
const MARK_GAP_PX = 18;

// Where each comment's mark stands: at its moment, but never behind another one or half outside.
function markPlaces(comments: readonly FilmComment[], pxPerSec: number, widthPx: number): Array<{ comment: FilmComment; left: number }> {
  let taken = -Infinity;
  return [...comments].sort((a, b) => a.atSec - b.atSec || a.number - b.number).map((comment) => {
    const left = Math.max(taken + MARK_GAP_PX, MARK_HALF_PX, Math.min(widthPx - MARK_HALF_PX, comment.atSec * pxPerSec));
    taken = left;
    return { comment, left };
  });
}

export interface TimelineRulerProps {
  durationSec: number;
  pxPerSec: number;
  widthPx: number;
  comments?: FilmComment[];
  onComment?: (comment: FilmComment) => void;
}

/** Adaptive time ruler drawn above the timeline lanes. */
export function TimelineRuler({ durationSec, pxPerSec, widthPx, comments = [], onComment }: TimelineRulerProps) {
  const step = tickStepForZoom(pxPerSec);
  const minorStep = step / 5;
  const ticks: Array<{ sec: number; major: boolean }> = [];

  for (let sec = 0; sec <= durationSec + step; sec += minorStep) {
    const rounded = Number(sec.toFixed(3));
    const isMajor = Math.abs(rounded / step - Math.round(rounded / step)) < 1e-6;
    ticks.push({ sec: rounded, major: isMajor });
  }

  return (
    <div
      className="relative shrink-0 border-b border-line bg-paper-2 select-none"
      style={{ height: 30, width: widthPx }}
    >
      {ticks.map(({ sec, major }) => (
        <div
          key={sec}
          className={cn("absolute bottom-0 w-px bg-sunken-3", major ? "h-4" : "h-1.5")}
          style={{ left: sec * pxPerSec }}
        >
          {major ? (
            <span className="absolute -top-1 left-1.5 whitespace-nowrap font-sans text-xs leading-none tabular-nums text-ink-soft">
              {formatTimecode(sec, step < 1)}
            </span>
          ) : null}
        </div>
      ))}
      {comments.map((comment) => comment.toSec === undefined ? null : (
        <span key={comment.id} aria-hidden className={cn("absolute bottom-0 h-[3px] rounded-full", comment.state === "done" ? "bg-pin-done" : "bg-select")} style={{ left: comment.atSec * pxPerSec, width: (comment.toSec - comment.atSec) * pxPerSec }} />
      ))}
      {markPlaces(comments, pxPerSec, widthPx).map(({ comment, left }) => (
        <button
          key={comment.id}
          type="button"
          data-comment-mark={comment.number}
          title={`Comment ${comment.number}: ${comment.text}`}
          aria-label={`Go to comment ${comment.number}: ${comment.text}`}
          className={cn("absolute top-0.5 z-10 h-6 w-6 -translate-x-1/2 cursor-pointer hover:z-20", pinClass(comment.state))}
          style={{ left }}
          // The ruler moves the playhead on a press; a mark goes to its own moment instead.
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onComment?.(comment)}
        >
          {comment.state === "done" ? <Check className="h-3 w-3" strokeWidth={3.5} aria-hidden /> : comment.number}
        </button>
      ))}
    </div>
  );
}
