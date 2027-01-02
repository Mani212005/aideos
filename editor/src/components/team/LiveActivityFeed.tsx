/**
 * File Description: Live coding-chat activity view shown directly inside the work card (never hidden behind a click): streams the model's thinking (labelled honestly as summary or thinking per maker) and each command with a plain name, a plain sentence for hard commands, duration, pass/fail status, one-click command/answer inspection, and honest time-since-last-sign-of-life notices.
 * Inputs and outputs: FilmLiveActivity, wishId (or chat message id), and whether work is currently running -> calm, non-jumping scrollable live feed plus helper to read the active command headline.
 * Used by: editor/src/components/team/TeamCard.tsx, editor/src/components/chat/FilmChat.tsx.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Ban, Check, ChevronDown, ChevronRight, X } from "lucide-react";
import {
  formatBriefDuration,
  formatSignOfLifeAge,
  MAKER_THINKING_SUPPORT,
  silenceNotice,
  type FilmLiveActivity,
  type LiveCommandStep,
  type LiveFeedEntry,
  type LiveRunMeta,
} from "../../../../backend/agentBridge/liveActivityTypes";
import { JOB_LABEL } from "../../../../backend/team/types";
import { Spinner, cn } from "../ui";

// Live ticking clock (seconds since mount) active only while a run is working so ages and running command durations stay fresh.
function useTickingNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

// Honest maker thinking note for the active or latest run of this wish.
function makerNoteFor(runs: readonly LiveRunMeta[]): string | null {
  const active = runs.find((run) => run.active) ?? runs[runs.length - 1];
  if (!active) return null;
  return MAKER_THINKING_SUPPORT[active.agent].note;
}

// One command row in the visible feed, with one-click expansion for the real command and its answer.
function CommandRow({
  step,
  nowMs,
  showJob,
}: {
  step: LiveCommandStep;
  nowMs: number;
  showJob: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const running = step.status === "running";
  const elapsedMs = running
    ? Math.max(0, nowMs - Date.parse(step.startedAt))
    : step.durationMs ?? 0;

  return (
    <li data-testid="live-command-row" data-command={step.command} data-status={step.status} className="rounded-md border border-line bg-paper-2">
      <button
        type="button"
        data-testid="live-command-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="flex w-full items-start gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-sunken"
      >
        <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden>
          {running ? (
            <Spinner />
          ) : step.status === "done" ? (
            <Check className="h-3.5 w-3.5 text-success" strokeWidth={2.5} />
          ) : step.status === "blocked" ? (
            <Ban className="h-3.5 w-3.5 text-warn" />
          ) : (
            <X className="h-3.5 w-3.5 text-danger-text" strokeWidth={2.5} />
          )}
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="font-sans text-xs font-medium text-ink">{step.label}</span>
            {showJob && step.job ? (
              <span className="font-sans text-[11px] text-ink-mute">{JOB_LABEL[step.job]}</span>
            ) : null}
          </span>
          {step.plainNote ? (
            <span className="mt-0.5 block font-sans text-[11px] leading-snug text-ink-soft">
              {step.plainNote}
            </span>
          ) : null}
        </span>

        <span className="flex shrink-0 items-center gap-1 pt-0.5 font-sans text-[11px] tabular-nums text-ink-mute">
          <span>{formatBriefDuration(elapsedMs)}</span>
          {expanded ? <ChevronDown className="h-3 w-3" aria-hidden /> : <ChevronRight className="h-3 w-3" aria-hidden />}
        </span>
      </button>

      {expanded ? (
        <div
          data-testid="live-command-detail"
          className="flex flex-col gap-1.5 border-t border-line bg-sunken px-2.5 py-2 font-mono text-[11px] leading-snug text-ink-soft"
        >
          <div>
            <p className="font-sans text-[10px] font-semibold uppercase tracking-wide text-ink-mute">Command</p>
            <p className="mt-0.5 break-all text-ink">{step.command}</p>
            {step.args ? (
              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-paper-2 p-1.5 text-[11px] text-ink-soft">
                {step.args}
              </pre>
            ) : null}
          </div>
          <div>
            <p className="font-sans text-[10px] font-semibold uppercase tracking-wide text-ink-mute">Answer</p>
            {step.answer ? (
              <pre className="mt-0.5 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-paper-2 p-1.5 text-[11px] text-ink-soft">
                {step.answer}
              </pre>
            ) : (
              <p className="mt-0.5 font-sans text-[11px] text-ink-mute">
                {running ? "Waiting for answer..." : step.status === "blocked" ? "Blocked before running." : "No text answer returned."}
              </p>
            )}
          </div>
        </div>
      ) : null}
    </li>
  );
}

export interface LiveActivityFeedProps {
  activity: FilmLiveActivity | null;
  wishId: string;
  /** True while this wish or chat message is actively running. */
  active: boolean;
  /** Show role labels on entries when multiple team jobs run under one wish. */
  showJob?: boolean;
  className?: string;
}

/** Visible coding-chat stream of the model's thinking and commands directly inside the work card. */
export function LiveActivityFeed({ activity, wishId, active, showJob = false, className }: LiveActivityFeedProps) {
  const runs = useMemo(
    () => (activity ? activity.runs.filter((run) => run.wishId === wishId) : []),
    [activity, wishId],
  );
  const entries = useMemo<LiveFeedEntry[]>(
    () =>
      activity
        ? activity.entries.filter((item) =>
            item.entryKind === "thought" ? item.thought.wishId === wishId : item.step.wishId === wishId,
          )
        : [],
    [activity, wishId],
  );

  const hasActiveRun = active || runs.some((run) => run.active);
  const nowMs = useTickingNow(hasActiveRun);

  // Follow the bottom smoothly while pinned, without jumping if the owner scrolls up to inspect an earlier command.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const lastEntry = entries[entries.length - 1];
  const lastStamp = !lastEntry
    ? ""
    : lastEntry.entryKind === "thought"
      ? String(lastEntry.thought.text.length)
      : lastEntry.step.status;
  const feedStamp = `${entries.length}:${lastStamp}`;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [feedStamp]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
  };

  const latestActivityIso = useMemo(() => {
    let latest = 0;
    for (const run of runs) {
      const t = Date.parse(run.lastActivityAt);
      if (Number.isFinite(t) && t > latest) latest = t;
    }
    return latest > 0 ? latest : null;
  }, [runs]);

  const silenceSec = hasActiveRun && latestActivityIso ? Math.max(0, (nowMs - latestActivityIso) / 1000) : 0;
  const silence = hasActiveRun && latestActivityIso ? silenceNotice(silenceSec) : null;
  const makerNote = makerNoteFor(runs);

  if (!hasActiveRun && entries.length === 0) return null;

  return (
    <div
      data-testid="live-activity-feed"
      className={cn("flex flex-col gap-2 border-t border-line bg-sunken/50 px-3 py-2.5", className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-[11px] text-ink-mute">
        <span data-testid="live-maker-thinking-note">{makerNote ?? "Live activity"}</span>
        {hasActiveRun && latestActivityIso ? (
          <span data-testid="live-sign-of-life" className="tabular-nums">
            Last sign of life {formatSignOfLifeAge(silenceSec)}
          </span>
        ) : null}
      </div>

      {silence ? (
        <p
          role="status"
          data-testid="live-silence-notice"
          className={cn(
            "rounded border px-2 py-1 font-sans text-xs leading-snug",
            silence.tone === "warn" ? "border-warn bg-paper-2 text-warn" : "border-line bg-paper-2 text-ink-soft",
          )}
        >
          {silence.text}
        </p>
      ) : null}

      {entries.length > 0 ? (
        <div
          ref={scrollRef}
          onScroll={onScroll}
          data-testid="live-activity-scroll"
          className="max-h-72 overflow-y-auto pr-0.5"
        >
          <ul className="flex flex-col gap-1.5">
            {entries.map((item) =>
              item.entryKind === "thought" ? (
                <li
                  key={item.thought.id}
                  data-testid="live-thought-block"
                  data-thought-kind={item.thought.kind}
                  className="border-l-2 border-line pl-2.5 py-0.5"
                >
                  <p className="flex items-baseline gap-1.5 font-sans text-[11px] font-medium text-ink-mute">
                    <span>{item.thought.kind === "summary" ? "Thinking summary" : "Thinking"}</span>
                    {showJob && item.thought.job ? <span>· {JOB_LABEL[item.thought.job]}</span> : null}
                  </p>
                  <p className="mt-0.5 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-ink-soft">
                    {item.thought.text}
                  </p>
                </li>
              ) : (
                <CommandRow key={item.step.id} step={item.step} nowMs={nowMs} showJob={showJob} />
              ),
            )}
          </ul>
        </div>
      ) : hasActiveRun ? (
        <p className="font-sans text-xs text-ink-soft">Waiting for the first thought or command...</p>
      ) : null}
    </div>
  );
}
