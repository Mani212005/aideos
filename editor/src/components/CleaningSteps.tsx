/**
 * File Description: Shows what happens to a recording between Stop and the finished take: each step of the clean-up with a tick when it is over, and how long it takes already.
 * Inputs and outputs: the film whose take is cleaned -> the list of steps, read from the Studio while it is on the page.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import type { CleanupStep } from "../../../backend/audio/voiceBooth/trimPlan";
import { useElapsed } from "../state/useElapsed";
import { formatTimecode } from "../utils/time";
import { Spinner, cn } from "./ui";

/** What the owner reads for each step; the first one is over once the clean-up has begun. */
const STEPS: Array<{ step: CleanupStep | null; label: string }> = [
  { step: null, label: "Saving your recording" },
  { step: "words", label: "Hearing your words" },
  { step: "cuts", label: "Shortening pauses and repeats" },
  { step: "sound", label: "Making your voice clear" },
  { step: "check", label: "Setting the loudness" },
];
const POLL_MS = 500;

/** The steps of the clean-up that runs for a film. */
export function CleaningSteps({ filmId }: { filmId: string }) {
  const [since] = useState(() => new Date().toISOString());
  const [step, setStep] = useState<CleanupStep | null>(null);
  const elapsed = useElapsed(since, true);
  useEffect(() => {
    // An answer without a step comes before the first one and after the last one, so it changes nothing.
    const timer = window.setInterval(() => {
      void fetch(`/api/voice-booth/progress?filmId=${encodeURIComponent(filmId)}`)
        .then((res) => (res.ok ? (res.json() as Promise<{ step: CleanupStep | null }>) : null))
        .then((answer) => { if (answer?.step) setStep(answer.step); })
        .catch(() => {
          // The clean-up itself reports a Studio that is gone.
        });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [filmId]);
  const at = STEPS.findIndex((one) => one.step === step);
  return (
    <section data-testid="vb-cleaning" aria-label="Your recording is being cleaned" className="mx-auto flex max-w-md flex-col gap-4 py-10 font-sans">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-title text-lg font-semibold text-ink">Your recording is saved. Now it is cleaned.</h3>
        <span className="font-mono text-sm tabular-nums text-ink-soft">{formatTimecode(elapsed)}</span>
      </div>
      <ol className="flex flex-col gap-3 text-sm">
        {STEPS.map(({ label }, index) => (
          <li key={label} aria-current={index === at ? "step" : undefined} className={cn("flex items-center gap-3", index > at ? "text-ink-soft" : "text-ink", index === at && "font-semibold")}>
            <span className="flex h-5 w-5 items-center justify-center">{index < at ? <Check className="h-4 w-4 text-success" aria-hidden /> : index === at ? <Spinner /> : <span className="h-1.5 w-1.5 rounded-full bg-line" />}</span>
            {label}
          </li>
        ))}
      </ol>
      <p className="text-xs text-ink-soft">This takes about 15 seconds for each minute you spoke.</p>
    </section>
  );
}
