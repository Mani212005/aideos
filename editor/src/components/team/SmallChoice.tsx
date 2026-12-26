/**
 * File Description: A small choice between a few words, with the look of the agent picker instead of the browser's own list.
 * Inputs and outputs: the choices and the chosen one -> the new choice.
 * Used by: editor/src/components/team/Connect.tsx.
 */

import { Check, ChevronDown } from "lucide-react";
import { cn } from "../ui";
import { onArrows, usePopover } from "./usePopover";

/** A button that shows the choice and a list to change it. */
export function SmallChoice<T extends string>({ label, value, choices, onChange }: { label: string; value: T; choices: ReadonlyArray<{ value: T; label: string }>; onChange: (value: T) => void }) {
  const { open, setOpen, close, root, button, pane, onKeyDown, onBlur } = usePopover();
  return (
    <div ref={root} className="relative shrink-0" onKeyDown={onKeyDown} onBlur={onBlur}>
      <button ref={button} type="button" aria-label={label} aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg px-3 font-sans text-xs text-ink-soft nb-interactive hover:bg-sunken hover:text-ink", open && "bg-sunken text-ink")}>
        {choices.find((one) => one.value === value)?.label}
        <ChevronDown aria-hidden className="h-3.5 w-3.5" />
      </button>
      {open ? (
        <div ref={pane} onKeyDown={onArrows} className="absolute right-0 top-full z-10 mt-1 w-56 rounded-lg border border-line bg-paper-2 p-2 shadow-frame">
          <div data-column role="radiogroup" aria-label={label} className="flex flex-col gap-0.5">
            {choices.map((one) => (
              <button key={one.value} type="button" role="radio" aria-checked={one.value === value} onClick={() => { close(); if (one.value !== value) onChange(one.value); }} className={cn("flex min-h-9 items-center gap-2 rounded-lg px-2 text-left font-sans text-sm nb-interactive", one.value === value ? "bg-select-tint font-semibold text-select-text" : "text-ink hover:bg-sunken")}>
                <span className="flex-1">{one.label}</span>
                <Check aria-hidden className={cn("h-3.5 w-3.5", one.value !== value && "invisible")} />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
