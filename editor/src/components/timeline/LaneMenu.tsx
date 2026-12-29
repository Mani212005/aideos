/**
 * File Description: The name of a row of the calm timeline, which opens what belongs to that row but is not needed every day.
 * Inputs and outputs: the row's name and its actions -> a button with a small menu above it.
 * Used by: editor/src/components/timeline/CalmTimeline.tsx.
 */

import { ChevronDown } from "lucide-react";
import { onArrows, usePopover } from "../team/usePopover";
import { cn } from "../ui";

/** One thing a row can do. */
export interface LaneAction {
  label: string;
  onChoose: () => void;
  /** Set for something that is on or off. */
  on?: boolean;
  testId?: string;
}

/** The row's name with its menu. */
export function LaneMenu({ name, actions }: { name: string; actions: LaneAction[] }) {
  const { open, setOpen, close, root, button, pane, onKeyDown, onBlur } = usePopover();
  if (actions.length === 0) return <span className="flex items-center font-sans text-sm font-medium text-ink-soft">{name}</span>;
  return (
    <div ref={root} className="relative flex items-center" onKeyDown={onKeyDown} onBlur={onBlur}>
      <button ref={button} type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} className={cn("-ml-2 inline-flex min-h-7 items-center gap-1 rounded-md px-2 font-sans text-sm font-medium text-ink-soft hover:bg-sunken hover:text-ink", open && "bg-sunken text-ink")}>
        {name}
        <ChevronDown aria-hidden className="h-3 w-3" />
      </button>
      {open ? (
        <div ref={pane} onKeyDown={onArrows} className="nb-card absolute -left-2 bottom-full z-50 mb-1 w-64 rounded-lg border border-line bg-paper-2 p-1.5 shadow-float">
          <div data-column role="group" aria-label={name} className="flex flex-col">
            {actions.map(({ label, onChoose, on, testId }) => (
              <button key={label} type="button" data-testid={testId} aria-pressed={on} onClick={() => { close(); onChoose(); }} className="flex min-h-10 items-center gap-2 rounded-md px-2.5 text-left font-sans text-sm text-ink hover:bg-sunken">
                <span className="flex-1">{label}</span>
                {on === undefined ? null : <span className="text-xs text-ink-soft">{on ? "On" : "Off"}</span>}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
