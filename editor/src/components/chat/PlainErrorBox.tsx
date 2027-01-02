/**
 * File Description: Calm plain-language error box for failed team runs and failed chat messages: always shows what happened, what is safe, and what to press, while keeping the raw model/system details one click away with a copy button.
 * Inputs and outputs: raw error text, context, optional action buttons -> accessible danger Note with collapsible raw details.
 * Used by: editor/src/components/team/TeamCard.tsx, editor/src/components/chat/FilmChat.tsx.
 */

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Note } from "../ui";
import { CopyButton } from "./CopyButton";
import { explainError, type PlainErrorContext } from "./plainError";

export interface PlainErrorBoxProps {
  raw: string | undefined;
  context: PlainErrorContext;
  /** Optional buttons (alternative makers, Send again, etc.) shown right below the plain guidance. */
  actions?: ReactNode;
  copyLabel?: string;
}

/** Shows a plain error summary (what happened, what is safe, what to press) with raw text one click away. */
export function PlainErrorBox({ raw, context, actions, copyLabel = "Copy the error" }: PlainErrorBoxProps) {
  const [open, setOpen] = useState(false);
  const explained = explainError(raw, context);
  const hasRaw = explained.raw.length > 0 && explained.raw !== explained.whatHappened;

  return (
    <Note tone="danger" className="group/copy relative pr-9" data-testid="plain-error-box">
      <div className="flex flex-col items-start gap-1.5 font-sans text-xs leading-relaxed">
        <p data-testid="plain-error-happened" className="text-sm font-semibold text-danger-text">
          {explained.whatHappened}
        </p>
        <p data-testid="plain-error-safe" className="text-ink">
          {explained.whatIsSafe}
        </p>
        <p data-testid="plain-error-press" className="text-ink-soft">
          {explained.whatToPress}
        </p>
        {actions ? <div className="mt-1 flex flex-wrap gap-1.5">{actions}</div> : null}
        {hasRaw ? (
          <div className="mt-1 w-full">
            <button
              type="button"
              data-testid="plain-error-details-toggle"
              aria-expanded={open}
              onClick={() => setOpen((shown) => !shown)}
              className="inline-flex items-center gap-1 rounded text-xs font-medium text-ink-soft hover:text-ink"
            >
              {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
              {open ? "Hide details" : "Show details"}
            </button>
            {open ? (
              <pre
                data-testid="plain-error-raw"
                className="mt-1.5 max-h-44 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-paper-2 p-2 font-mono text-[11px] leading-snug text-ink-soft"
              >
                {explained.raw}
              </pre>
            ) : null}
          </div>
        ) : null}
      </div>
      {explained.raw ? <CopyButton text={explained.raw} label={copyLabel} always className="right-1.5 top-1.5" /> : null}
    </Note>
  );
}
