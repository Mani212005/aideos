/**
 * File Description: The line under the header on every page that is not the film itself. Before a film can be watched it shows the way there, Idea, Script, Voice, Look, Film, with the goldfish on the step that comes next. Once there is a film it leads back to it and to the script, the look and the check.
 * Inputs and outputs: the page on screen, whether the film has its voice, whether somebody works on it -> the way through one film.
 * Used by: editor/src/App.tsx.
 */

import { ArrowLeft, Mic } from "lucide-react";
import { GoldfishMini } from "../Goldfish";
import { Button, cn } from "../ui";

export type Stage = "script" | "look" | "cut" | "review";

/** The pages beside the film. */
const ROOMS: ReadonlyArray<{ id: Stage; label: string; title: string }> = [
  { id: "script", label: "Script", title: "Change the words. Record or choose the voice." },
  { id: "look", label: "Look", title: "Change how the film looks." },
  { id: "review", label: "Check", title: "Check the film and export it." },
];
/** The way to a film; a step without a page of its own is only a mark. */
const STEPS = ["Idea", "Script", "Voice", "Look", "Film"] as const;
/** The first step that is still to be done while a film has no voice. */
const NEXT = 2;

export interface StudioPathProps {
  stage: Stage;
  /** True once the film can be watched. */
  made: boolean;
  working: boolean;
  /** The check found something in the film itself. */
  needsAttention: boolean;
  readOnly: boolean;
  onOpen: (stage: Stage) => void;
  onVoice: () => void;
}

/** The way through one film. */
export function StudioPath({ stage, made, working, needsAttention, readOnly, onOpen, onVoice }: StudioPathProps) {
  const voice = (
    <Button tone="ghost" size="md" className="px-3" onClick={onVoice} disabled={readOnly} title={readOnly ? "Recording needs the Studio on your computer" : "Record the voice of this film yourself"}>
      <Mic className="h-4 w-4" aria-hidden /> Voice Booth
    </Button>
  );
  if (made) {
    return (
      <nav aria-label="Production stages" className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line bg-paper-2 px-2 py-1.5">
        <Button tone="ghost" size="md" className="px-3" onClick={() => onOpen("cut")}><ArrowLeft className="h-4 w-4" aria-hidden /> Back to the film</Button>
        <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />
        {ROOMS.map(({ id, label, title }) => (
          <Button key={id} tone="ghost" size="md" title={title} aria-current={stage === id ? "page" : undefined} aria-description={id === "review" && needsAttention ? "Needs attention" : undefined} onClick={() => onOpen(id)} className={cn("px-3", stage === id && "bg-select-tint text-select-text hover:bg-select-tint")}>
            {label}
          </Button>
        ))}
        <span className="ml-auto">{voice}</span>
      </nav>
    );
  }
  const pages: Record<(typeof STEPS)[number], (() => void) | null> = { Idea: null, Script: () => onOpen("script"), Voice: readOnly ? null : onVoice, Look: () => onOpen("look"), Film: () => onOpen("cut") };
  const here = { script: "Script", look: "Look", cut: "Film", review: "Film" }[stage];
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
      <span className="absolute right-2 max-lg:hidden">{voice}</span>
    </nav>
  );
}
