/**
 * File Description: The frame of the screens about the owner's agents: a title with one sentence, the content, and one next step. The top stays where it is and the height follows the content.
 * Inputs and outputs: title, sentence, content and the buttons at the foot -> a window over the Studio, or the whole page at the very first start.
 * Used by: editor/src/components/team/Connect.tsx, editor/src/components/team/WhoDoesWhat.tsx, editor/src/components/shell/UndoWindow.tsx.
 */

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button, cn } from "../ui";

interface TeamFrameProps {
  title: string;
  /** Missing where the content speaks for itself; the title is then only for screen readers. */
  about?: string;
  children?: ReactNode;
  /** A short question instead of a page of choices; its buttons close it. */
  small?: boolean;
  /** What else can be done, quiet and on the left. */
  aside?: ReactNode;
  /** The one next step. */
  next: ReactNode;
  /** Missing at the very first start, where there is nothing behind it. */
  onClose?: () => void;
}

/** A window with one next step. */
export function TeamFrame({ title, about, children, small = false, aside, next, onClose }: TeamFrameProps) {
  const frame = useRef<HTMLElement>(null);
  // The focus goes in, stays in, and goes back to the button that opened it, or to the part it was in when the button is gone or has nothing to do any more.
  useEffect(() => {
    const before = document.activeElement;
    const place = before?.closest<HTMLElement>('[tabindex="-1"]');
    (frame.current?.querySelector<HTMLElement>("[data-first]") ?? frame.current)?.focus({ preventScroll: true });
    return () => {
      if (!(before instanceof HTMLElement)) return;
      before.focus();
      if (document.activeElement !== before) place?.focus({ preventScroll: true });
    };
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
    <div className={cn("fixed inset-0 z-50 flex justify-center overflow-y-auto p-4 ", small ? "items-center" : "items-start pt-[max(16px,calc(50vh-290px))]", onClose ? "bg-[color-mix(in_srgb,var(--nb-matte)_60%,transparent)]" : "bg-paper")}>
      {onClose ? <button type="button" aria-label="Close" tabIndex={-1} onClick={(event) => { if (event.detail < 2) onClose(); }} className="fixed inset-0 cursor-default" /> : null}
      <section
        ref={frame}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(event) => { if (event.key === "Escape") onClose?.(); onTab(event); }}
        className={cn("relative flex w-full flex-col rounded-lg border border-line bg-paper-2 text-ink outline-hidden", small ? "max-w-[420px]" : "max-w-[640px]")}
      >
        {about === undefined ? null : <header className="flex shrink-0 items-start gap-4 px-6 pb-4 pt-6 max-sm:px-4">
          <div className="min-w-0 flex-1">
            <h1 className="break-words font-title text-lg font-semibold tracking-tight">{title}</h1>
            <p className="mt-1 whitespace-pre-line font-sans text-sm text-ink-soft">{about}</p>
          </div>
          {onClose && !small ? <Button tone="ghost" size="sm" iconOnly onClick={onClose} aria-label="Close" title="Close"><X className="h-4 w-4" aria-hidden /></Button> : null}
        </header>}
        {children ? <div className="min-h-0 flex-1 px-6 max-sm:px-4">{children}</div> : null}
        <footer className={cn("sticky -bottom-4 flex shrink-0 items-center justify-between gap-4 rounded-b-lg bg-paper-2 p-6 max-sm:p-4", small && "pt-2 max-sm:pt-2")}>
          <div className="min-w-0">{aside}</div>
          {next}
        </footer>
      </section>
    </div>
  );
}
