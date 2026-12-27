/**
 * File Description: The small choice between one agent and the whole team, with the way to who does what.
 * Inputs and outputs: who is chosen -> the new choice.
 * Used by: editor/src/components/chat/FilmChat.tsx, editor/src/components/shell/StartBox.tsx.
 */

import { Check, ChevronDown } from "lucide-react";
import { JOBS } from "../../../../backend/team/types";
import { GoldfishMini } from "../Goldfish";
import { cn } from "../ui";
import { onArrows, usePopover } from "./usePopover";

/** One agent, or the team. */
export type Who = "alone" | "team";

// The fish of a choice.
function Fish({ who }: { who: Who }) {
  return (
    <span aria-hidden className="flex shrink-0">
      {JOBS.slice(0, who === "team" ? 3 : 1).map((job) => <GoldfishMini key={job} job={job} className="h-5 w-5 bg-paper-2 [&:not(:first-child)]:-ml-2.5" />)}
    </span>
  );
}

interface WhoPickerProps {
  who: Who;
  /** The one agent by name. */
  name: string;
  /** Where the list opens. */
  below?: boolean;
  onWho: (who: Who) => void;
  onTeam: () => void;
}

/** A button that shows who does it, and a list to change that. */
export function WhoPicker({ who, name, below = false, onWho, onTeam }: WhoPickerProps) {
  const { open, setOpen, close, root, button, pane, onKeyDown, onBlur } = usePopover();
  const choices: Array<{ value: Who; label: string; note: string }> = [
    { value: "alone", label: `${name} alone`, note: "For a small wish" },
    { value: "team", label: "The team", note: "For a new film or a big change" },
  ];
  const label = choices.find(({ value }) => value === who)!.label;
  return (
    <div ref={root} className="relative shrink-0" onKeyDown={onKeyDown} onBlur={onBlur}>
      <button ref={button} type="button" data-testid="who-picker" aria-label={`${label}. Change`} title={label} aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg px-2 font-sans text-xs text-ink-soft nb-interactive hover:bg-sunken hover:text-ink", open && "bg-sunken text-ink")}>
        <Fish who={who} />
        {who === "team" || below ? <span>{label}</span> : null}
        <ChevronDown aria-hidden className="h-3.5 w-3.5" />
      </button>
      {open ? (
        <div ref={pane} onKeyDown={onArrows} className={cn("absolute left-0 z-50 w-64 rounded-lg border border-line bg-paper-2 p-1.5 shadow-frame", below ? "top-full mt-1" : "bottom-full mb-2")}>
          <div data-column role="radiogroup" aria-label="Who does this" className="flex flex-col gap-0.5">
            {choices.map((one) => (
              <button key={one.value} type="button" role="radio" aria-checked={one.value === who} onClick={() => { close(); onWho(one.value); }} className={cn("grid min-h-12 grid-cols-[44px_minmax(0,1fr)_16px] items-center gap-2 rounded-lg px-2 text-left font-sans text-sm nb-interactive", one.value === who ? "bg-select-tint" : "hover:bg-sunken")}>
                <Fish who={one.value} />
                <span><span className="block font-semibold text-ink">{one.label}</span><span className="block text-xs text-ink-soft">{one.note}</span></span>
                <Check aria-hidden className={cn("h-3.5 w-3.5", one.value !== who && "invisible")} />
              </button>
            ))}
            <button type="button" onClick={() => { close(); onTeam(); }} className="min-h-9 rounded-lg px-2 text-left font-sans text-sm text-select-text nb-interactive hover:bg-sunken">Who does what</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
