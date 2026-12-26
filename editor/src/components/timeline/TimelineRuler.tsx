/**
 * File Description: Time ruler for the Aideos timeline.
 * Draws a tick scale whose label density adapts to the current zoom so the ruler is readable from
 * a ten second close-up to a five minute overview, hosts the playhead grab target, and marks the owner's comments at their moments. Labels are
 * mono timecodes so they line up column-wise with every other number in the editor.
 * Inputs and outputs: timeline duration, zoom factor, playhead frame -> calibrated time ruler and playhead marker.
 * Used by: editor/src/components/TimelineEditor.tsx.
 */

import type { FilmComment } from "../../../../backend/studioChat/types";
import { cn } from "../ui";
import { formatTimecode } from "../../utils/time";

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
      className="relative shrink-0 border-b border-line bg-sunken-2 select-none"
      style={{ height: 26, width: widthPx }}
    >
      {ticks.map(({ sec, major }) => (
        <div
          key={sec}
          className={cn("absolute bottom-0 w-px bg-ink", major ? "h-3 opacity-100" : "h-1.5 opacity-40")}
          style={{ left: sec * pxPerSec }}
        >
          {major ? (
            <span className="absolute -top-[12px] left-1 whitespace-nowrap font-mono text-xs font-semibold leading-none text-ink-soft">
              {formatTimecode(sec, step < 1)}
            </span>
          ) : null}
        </div>
      ))}
      {comments.map((comment) => (
        <button
          key={comment.id}
          type="button"
          data-comment-mark={comment.number}
          title={`Comment ${comment.number}: ${comment.text}`}
          aria-label={`Go to comment ${comment.number}: ${comment.text}`}
          className={cn("absolute bottom-0.5 z-10 flex h-4 min-w-4 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full px-1 font-sans text-xs font-semibold leading-none tabular-nums", comment.state === "done" ? "bg-ink-mute text-paper" : "bg-select text-select-ink")}
          style={{ left: comment.atSec * pxPerSec }}
          // The ruler moves the playhead on a press; a mark goes to its own moment instead.
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onComment?.(comment)}
        >
          {comment.number}
        </button>
      ))}
    </div>
  );
}
