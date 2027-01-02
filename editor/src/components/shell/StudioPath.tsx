/**
 * File Description: The step bar shown before a film can be watched (Idea, Script, Voice, Film). Once a film can be watched, Film and Script live directly in the Studio header.
 * Inputs and outputs: the page on screen, whether the film has its voice, whether somebody works on it -> the way through an unmade film, or null once made.
 * Used by: editor/src/App.tsx.
 */

import { GoldfishMini } from "../Goldfish";
import { cn } from "../ui";

export type Stage = "script" | "storyboard" | "cut";

/** The way to a film; a step without a page of its own is only a mark. */
const STEPS = ["Idea", "Script", "Voice", "Storyboard", "Film"] as const;
/** The first step that is still to be done while a film has no voice. */
const NEXT = 2;

export interface StudioPathProps {
  stage: Stage;
  /** True once the film can be watched. */
  made: boolean;
  working: boolean;
  readOnly: boolean;
  onOpen: (stage: Stage) => void;
}

/** The way through an unmade film; once made, Film and Script are always visible in the header. */
export function StudioPath({ stage, made, working, readOnly, onOpen }: StudioPathProps) {
  if (made) return null;
  const pages: Record<(typeof STEPS)[number], (() => void) | null> = {
    Idea: null,
    Script: () => onOpen("script"),
    Voice: readOnly ? null : () => onOpen("script"),
    Storyboard: () => onOpen("storyboard"),
    Film: () => onOpen("cut"),
  };
  const here = { script: "Script", storyboard: "Storyboard", cut: "Film" }[stage];
  return (
    <nav aria-label="Production stages" className="relative flex shrink-0 items-center justify-center gap-2 border-b border-line bg-paper-2 px-2">
      <ol className="relative flex w-full max-w-[680px]">
        <li aria-hidden className={cn("pointer-events-none absolute top-0 z-10 -translate-x-1/2", working && "motion-safe:animate-bounce")} style={{ left: `${((NEXT + 0.5) / STEPS.length) * 100}%` }}><GoldfishMini className="h-8 w-8" /></li>
        {STEPS.map((step, index) => {
          const open = pages[step], done = index < NEXT;
          return (
            <li key={step} className="relative flex min-w-0 flex-1 flex-col items-center pt-8">
              {index > 0 ? <span aria-hidden className={cn("absolute right-1/2 top-4 h-px w-full", index <= NEXT ? "bg-select" : "bg-sunken-3")} /> : null}
              <span aria-hidden className={cn("absolute top-[11px] h-2.5 w-2.5 rounded-full border-[1.5px]", done ? "border-select bg-select" : "border-sunken-3 bg-paper-2")} />
              {open ? (
                <button type="button" onClick={open} aria-current={here === step ? "page" : undefined} className={cn("min-h-8 rounded-md px-2 font-sans text-sm hover:bg-sunken hover:text-ink", here === step ? "font-semibold text-select-text" : index <= NEXT ? "text-ink" : "text-ink-soft")}>{step}</button>
              ) : <span className={cn("flex min-h-8 items-center px-2 font-sans text-sm", done ? "text-ink" : "text-ink-soft")}>{step}</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
