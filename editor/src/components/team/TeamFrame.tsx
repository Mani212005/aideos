/**
 * File Description: The frame of the two screens about the owner's agents, Connect and Team: a title with one sentence, the content, and one next step. The top stays where it is and the height follows the content.
 * Inputs and outputs: title, sentence, content and the buttons at the foot -> a window over the Studio, or the whole page at the very first start.
 * Used by: editor/src/components/team/Connect.tsx, editor/src/components/team/TeamBoard.tsx.
 */

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button, cn } from "../ui";

export interface TeamFrameProps {
  title: string;
  about: string;
  children: ReactNode;
  /** What else can be done, quiet and on the left. */
  aside?: ReactNode;
  /** The one next step. */
  next: ReactNode;
  /** Missing at the very first start, where there is nothing behind it. */
  onClose?: () => void;
}

/** A window with one next step. */
export function TeamFrame({ title, about, children, aside, next, onClose }: TeamFrameProps) {
  const frame = useRef<HTMLElement>(null);
  // The focus goes in, stays in, and goes back to the button that opened it.
  useEffect(() => {
    const before = document.activeElement;
    frame.current?.focus({ preventScroll: true });
    return () => { if (before instanceof HTMLElement) before.focus(); };
  }, []);
  const onTab = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const parts = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled)")];
    const edge = event.shiftKey ? parts[0] : parts[parts.length - 1];
    if (document.activeElement !== edge && !(event.shiftKey && document.activeElement === event.currentTarget)) return;
    event.preventDefault();
    (event.shiftKey ? parts[parts.length - 1] : parts[0])?.focus();
  };
  return (
    <div className={cn("fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 pt-[max(16px,calc(50vh-290px))]", onClose ? "bg-[color-mix(in_srgb,var(--nb-matte)_60%,transparent)]" : "bg-paper")}>
      {onClose ? <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="fixed inset-0 cursor-default" /> : null}
      <section
        ref={frame}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(event) => { if (event.key === "Escape") onClose?.(); onTab(event); }}
        className="relative flex w-full max-w-[640px] flex-col rounded-lg border border-line bg-paper-2 text-ink outline-none"
      >
        <header className="flex shrink-0 items-start gap-4 px-6 pb-4 pt-6 max-sm:px-4">
          <div className="min-w-0 flex-1">
            <h1 className="font-title text-lg font-semibold tracking-tight">{title}</h1>
            <p className="mt-1 font-sans text-sm text-ink-soft">{about}</p>
          </div>
          {onClose ? <Button tone="ghost" size="sm" iconOnly onClick={onClose} aria-label="Close" title="Close"><X className="h-4 w-4" aria-hidden /></Button> : null}
        </header>
        <div className="min-h-0 flex-1 px-6 max-sm:px-4">{children}</div>
        <footer className="flex shrink-0 items-center justify-between gap-4 p-6 max-sm:p-4">
          <div className="min-w-0">{aside}</div>
          {next}
        </footer>
      </section>
    </div>
  );
}
