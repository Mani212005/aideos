/**
 * File Description: Shows the real voice clean-up steps while a recording is being processed after the owner chooses "Use this take": polls /api/voice-booth/progress for the active step, ticks finished steps, and shows elapsed time in either the Paper Page footer bar or a vertical chat list.
 * Inputs and outputs: filmId, layout variant ("bar" or "list"), and optional attach phase -> live step progress UI.
 * Used by: editor/src/components/paper/PaperPage.tsx and editor/src/components/team/TakeRecording.tsx.
 */

import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import type { CleanupStep } from "../../../../backend/audio/voiceBooth/trimPlan";
import { useElapsed } from "../../state/useElapsed";
import { formatTimecode } from "../../utils/time";
import { Spinner, cn } from "../ui";

const CLEAN_STEPS: ReadonlyArray<{ step: CleanupStep; label: string }> = [
  { step: "words", label: "Hearing your words" },
  { step: "cuts", label: "Shortening pauses and repeats" },
  { step: "sound", label: "Making your voice clear" },
  { step: "check", label: "Setting the loudness" },
];

const POLL_MS = 500;

export interface CleaningProgressProps {
  filmId: string;
  variant: "bar" | "list";
  /** When "attaching", all clean-up steps show done and an extra final step is active. */
  phase?: "cleaning" | "attaching";
}

/** Live voice clean-up step progress read from GET /api/voice-booth/progress. */
export function CleaningProgress({ filmId, variant, phase = "cleaning" }: CleaningProgressProps) {
  const [since] = useState(() => new Date().toISOString());
  const [step, setStep] = useState<CleanupStep | null>(null);
  const elapsed = useElapsed(since, true);

  useEffect(() => {
    if (phase !== "cleaning") return;
    let alive = true;
    const poll = () => {
      void fetch(`/api/voice-booth/progress?filmId=${encodeURIComponent(filmId)}`)
        .then((res) => (res.ok ? (res.json() as Promise<{ step: CleanupStep | null }>) : null))
        .then((answer) => {
          if (alive && answer?.step) setStep(answer.step);
        })
        .catch(() => {
          // The processing request itself reports any server error.
        });
    };
    poll();
    const timer = window.setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [filmId, phase]);

  const items: Array<{ id: string; label: string }> =
    phase === "attaching"
      ? [...CLEAN_STEPS.map((s) => ({ id: s.step, label: s.label })), { id: "attach", label: "Giving the film your voice" }]
      : CLEAN_STEPS.map((s) => ({ id: s.step, label: s.label }));

  const activeIndex =
    phase === "attaching"
      ? items.length - 1
      : Math.max(0, CLEAN_STEPS.findIndex((one) => one.step === step));

  if (variant === "bar") {
    return (
      <div
        className="pp-take pp-steps"
        role="status"
        aria-live="polite"
        aria-label="Processing your recording"
        data-testid="pp-cleaning-steps"
      >
        <ol className="pp-steps-list">
          {items.map((item, index) => {
            const done = index < activeIndex;
            const active = index === activeIndex;
            return (
              <li
                key={item.id}
                data-step-id={item.id}
                data-step-state={done ? "done" : active ? "active" : "pending"}
                aria-current={active ? "step" : undefined}
                className={cn("pp-step", done && "pp-step-done", active && "pp-step-active")}
              >
                <span className="pp-step-icon" aria-hidden="true">
                  {done ? (
                    <Check className="h-3.5 w-3.5 text-success" />
                  ) : active ? (
                    <Spinner />
                  ) : (
                    <span className="pp-step-dot" />
                  )}
                </span>
                <span className="pp-step-label">{item.label}</span>
              </li>
            );
          })}
        </ol>
        <span className="pp-step-meta">
          <span className="pp-step-count">{activeIndex + 1} of {items.length}</span>
          <time className="pp-step-time">{formatTimecode(elapsed)}</time>
        </span>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Processing your recording"
      data-testid="take-cleaning-steps"
      className="flex flex-col gap-2 rounded-lg border border-line bg-sunken px-3 py-2.5 font-sans text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-ink">Working on your recording</span>
        <span className="font-mono tabular-nums text-ink-soft">{formatTimecode(elapsed)}</span>
      </div>
      <ol className="flex flex-col gap-1.5">
        {items.map((item, index) => {
          const done = index < activeIndex;
          const active = index === activeIndex;
          return (
            <li
              key={item.id}
              data-step-id={item.id}
              data-step-state={done ? "done" : active ? "active" : "pending"}
              aria-current={active ? "step" : undefined}
              className={cn("flex items-center gap-2", index > activeIndex ? "text-ink-soft" : "text-ink", active && "font-semibold")}
            >
              <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                {done ? (
                  <Check className="h-3.5 w-3.5 text-success" />
                ) : active ? (
                  <Spinner />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-line" />
                )}
              </span>
              <span>{item.label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
