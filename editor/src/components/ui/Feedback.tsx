/**
 * File Description: Feedback primitives for the Aideos editor chrome.
 * Covers the states the editor must be able to show without freezing: EmptyState for a region
 * with nothing in it yet, Note for inline result messages, ProgressBar for long running jobs,
 * Spinner for short ones, IconToggle for lane on/off controls, and Toast for non-blocking status
 * that must not interrupt what the user is doing.
 * Inputs and outputs: toast message and status -> toast alert notifications.
 * Used by: editor/src/components/ui/index.ts.
 */

import React, { useEffect, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import { Button } from "./Button";
import { cn } from "./cn";

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Primary call to action for the empty region. */
  action?: React.ReactNode;
  /** Short numbered steps that teach the user how to fill this region. */
  steps?: React.ReactNode[];
  className?: string;
}

/** Explains why a region is empty, teaches the next step, and offers the action that fills it. */
export function EmptyState({ icon, title, description, action, steps, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex h-full w-full flex-col items-center justify-center gap-3 bg-sunken p-panel text-center text-ink",
        className,
      )}
    >
      {icon ? (
        <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-select text-select-ink">
          {icon}
        </div>
      ) : null}
      <h3 className="max-w-md font-title text-sm font-semibold">{title}</h3>
      {description ? (
        <p className="max-w-md font-sans text-xs leading-relaxed text-ink-soft">{description}</p>
      ) : null}
      {steps && steps.length > 0 ? (
        <ol className="mt-1 flex max-w-md flex-col gap-2 rounded-lg border border-line bg-paper-2 p-3 text-left">
          {steps.map((step, i) => (
            <li key={i} className="flex items-start gap-2 font-sans text-xs leading-snug text-ink">
              <span className="mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-select font-mono text-xs font-semibold text-select-ink">
                {i + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {action ? <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export type NoteTone = "info" | "success" | "danger" | "warn" | "quiet";

const NOTE_TONE: Record<NoteTone, string> = {
  info: "border-info/40 bg-info/10 text-ink",
  success: "border-success/40 bg-success/10 text-ink",
  danger: "border-danger/40 bg-danger/10 text-ink",
  warn: "border-warn/40 bg-warn/10 text-ink",
  quiet: "border-line bg-paper-3 text-ink",
};

export interface NoteProps extends React.HTMLAttributes<HTMLDivElement> {
  tone?: NoteTone;
  icon?: React.ReactNode;
}

/** Inline tinted message strip for operation results and validation output. */
export function Note({ tone = "info", icon, className, children, ...rest }: NoteProps) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2 font-mono text-xs leading-snug",
        NOTE_TONE[tone],
        className,
      )}
      {...rest}
    >
      {icon ? <span className="mt-px shrink-0">{icon}</span> : null}
      <span className="min-w-0 whitespace-pre-wrap break-words">{children}</span>
    </div>
  );
}

export interface ProgressBarProps {
  /** Completion from 0 to 100. Omit for an indeterminate moving stripe. */
  value?: number;
  label?: React.ReactNode;
}

/** Determinate or indeterminate progress track for long operations. */
export function ProgressBar({ value, label }: ProgressBarProps) {
  const isDeterminate = typeof value === "number" && Number.isFinite(value);
  const pct = isDeterminate ? Math.max(0, Math.min(100, value as number)) : 100;

  return (
    <div className="flex w-full flex-col gap-1">
      {label ? (
        <div className="flex items-baseline justify-between font-mono text-xs font-semibold text-ink-soft">
          <span className="truncate">{label}</span>
          {isDeterminate ? <span className="tabular-nums">{Math.round(pct)}%</span> : null}
        </div>
      ) : null}
      <div
        role="progressbar"
        aria-valuenow={isDeterminate ? Math.round(pct) : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        className="w-full overflow-hidden rounded-full border border-line bg-paper-3 h-4"
      >
        <div
          className={cn(
            "h-full transition-[width] duration-nb ease-nb",
            isDeterminate ? "bg-select" : "nb-progress-stripes animate-nb-marquee",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/** Compact busy indicator for short in-place operations. */
export function Spinner() {
  return (
    <span className="inline-flex items-center gap-2" role="status" aria-live="polite">
      <Loader2 className="h-3.5 w-3.5 animate-spin" />
    </span>
  );
}

export interface IconToggleProps {
  on: boolean;
  onChange: (next: boolean) => void;
  /** Icon shown when the toggle is on. */
  onIcon: React.ReactNode;
  /** Icon shown when the toggle is off. */
  offIcon: React.ReactNode;
  title: string;
  /** Accent used for the on state. */
  tone?: "primary" | "danger" | "info";
}

const TOGGLE_TONE = {
  primary: "border-primary bg-primary text-primary-ink",
  danger: "border-danger bg-danger text-select-ink",
  info: "border-info bg-info text-select-ink",
} as const;

/** Small on/off control used for lane visibility, lock and mute. */
export function IconToggle({
  on,
  onChange,
  onIcon,
  offIcon,
  title,
  tone = "primary",
}: IconToggleProps) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={on}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded border border-line nb-interactive h-[18px] w-[18px]",
        on ? TOGGLE_TONE[tone] : "bg-paper-3 text-ink-mute hover:bg-sunken hover:text-ink",
      )}
    >
      {on ? onIcon : offIcon}
    </button>
  );
}

interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface ToastMessage {
  id: number;
  tone: NoteTone;
  text: string;
  /** Optional secondary line under the main message (for example where a deleted film is kept). */
  detail?: string;
  /** Optional inline action button (for example Undo). */
  action?: ToastAction;
  /** Auto-dismiss duration in ms; defaults to 5200 ms. */
  durationMs?: number;
  /** Keep the toast until it is dismissed or replaced instead of auto-expiring. */
  sticky?: boolean;
}

export interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

/** Non-blocking stack of status messages under the header, where they cover neither the film controls nor the timeline. */
export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed left-1/2 top-16 z-[90] flex w-max max-w-[min(560px,92vw)] -translate-x-1/2 flex-col items-center gap-2"
    >
      {toasts.map((t) => (
        <Toast key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

interface ToastProps {
  toast: ToastMessage;
  onDismiss: (id: number) => void;
}

/** One auto-expiring status message inside the toast stack; pauses its timer while hovered or focused. */
function Toast({ toast, onDismiss }: ToastProps) {
  const duration = toast.durationMs ?? 5200;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [acting, setActing] = useState(false);
  const remainingRef = useRef(duration);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    remainingRef.current = duration;
  }, [toast.id, duration]);

  const paused = Boolean(toast.sticky) || hovered || focused || acting;

  useEffect(() => {
    if (paused) return;
    const wait = Math.max(200, remainingRef.current);
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => onDismiss(toast.id), wait);
    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(1000, remainingRef.current - elapsed);
        startedAtRef.current = null;
      }
    };
  }, [toast.id, paused, onDismiss]);

  const runAction = async () => {
    if (!toast.action || acting) return;
    setActing(true);
    try {
      await toast.action.onClick();
    } finally {
      setActing(false);
      onDismiss(toast.id);
    }
  };

  return (
    <div
      data-toast-id={toast.id}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      className={cn(
        "nb-enter pointer-events-auto flex items-center gap-3 rounded-lg border py-2 pl-4 pr-2 shadow-float",
        NOTE_TONE[toast.tone],
        // It floats over the page, so its ground is not see-through.
        "bg-paper-2",
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="whitespace-pre-wrap break-words font-sans text-sm leading-snug">{toast.text}</p>
        {toast.detail ? (
          <p className="mt-0.5 whitespace-pre-wrap break-words font-sans text-xs leading-snug text-ink-soft">
            {toast.detail}
          </p>
        ) : null}
      </div>
      {toast.action ? (
        <Button size="sm" tone="default" disabled={acting} onClick={() => void runAction()}>
          {toast.action.label}
        </Button>
      ) : null}
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss message"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink hover:bg-sunken"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}
