/**
 * File Description: The Working screen: who of the team does what right now, always beside the film. Each job keeps its place and its height, whatever happens. The one that needs the owner has the only strong button.
 * Inputs and outputs: the team, the work and the makers -> stops, a changed seat, and the way to a scene or a question.
 * Used by: the panel beside the film.
 */

import { useEffect, useState } from "react";
import { Check, Square, X } from "lucide-react";
import { Button, cn } from "../ui";
import { JOBS, type Connection, type Job, type Seat, type Team, type Work } from "./contract";
import { SeatPicker } from "./SeatPicker";
import { JOB_WORDS } from "./teamWords";

// The seconds since a moment, counted on while it is shown.
function Clock({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return <span className="font-sans text-xs tabular-nums text-ink-soft">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}

// The state of a job as a small sign; the words beside it say the same.
function Sign({ state }: { state: Work["state"] }) {
  const round = "flex h-4 w-4 shrink-0 items-center justify-center rounded-full";
  if (state === "working") return <span aria-hidden className={cn(round, "border-2 border-info")}><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-info" /></span>;
  if (state === "done") return <span aria-hidden className={cn(round, "bg-success text-paper-2")}><Check className="h-3 w-3" strokeWidth={3} /></span>;
  if (state === "needs_you") return <span aria-hidden className={cn(round, "bg-warn")}><span className="h-1.5 w-1.5 rounded-full bg-paper-2" /></span>;
  if (state === "failed") return <span aria-hidden className={cn(round, "bg-danger text-paper-2")}><X className="h-3 w-3" strokeWidth={3} /></span>;
  return <span aria-hidden className={cn(round, "border-2 border-sunken-3")} />;
}

const STATE_WORDS: Record<Work["state"], string> = { waiting: "Waiting", working: "Working", needs_you: "Needs you", done: "Done", failed: "Did not work", stopped: "Stopped" };

export interface WorkListProps {
  connections: Connection[];
  team: Team;
  work: Work[];
  onSeat: (job: Job, seat: Seat) => void;
  onStop: (id: string) => void;
  onStopAll: () => void;
  /** Goes to what a job asks, or to the scene it works on. */
  onOpen: (work: Work) => void;
  onConnect: () => void;
}

/** The team at work. */
export function WorkList({ connections, team, work, onSeat, onStop, onStopAll, onOpen, onConnect }: WorkListProps) {
  const running = work.some(({ state }) => state === "working");
  return (
    <section aria-label="The team at work" className="shrink-0 border-b border-line py-2">
      <div className="flex h-8 items-center justify-between pl-4 pr-2">
        <h2 className="font-sans text-sm font-semibold tracking-normal text-ink">The team</h2>
        <Button size="sm" tone="ghost" className={cn(!running && "invisible")} onClick={onStopAll}>Stop all</Button>
      </div>
      <ul>
        {JOBS.filter((job) => job !== "orchestrator").map((job) => {
          const latest = work.filter((one) => one.job === job).at(-1);
          const state = latest?.state ?? "waiting";
          const words = state === "done" ? latest?.result : state === "needs_you" ? (latest?.question ?? latest?.now) : latest?.now;
          return (
            <li key={job} className={cn("flex h-[66px] items-start gap-3 px-4 py-1", state === "needs_you" && "bg-select-tint")}>
              <span className="flex h-6 items-center"><Sign state={state} /></span>
              <div className="min-w-0 flex-1">
                <div className="flex h-6 items-center gap-3">
                  <h3 className="shrink-0 font-sans text-sm font-semibold tracking-normal text-ink">{JOB_WORDS[job].name}</h3>
                  <SeatPicker quiet short align="right" seat={team[job]} connections={connections} job={job} onChange={(seat) => onSeat(job, seat)} onConnect={onConnect} />
                </div>
                <p title={words} className={cn("line-clamp-2 font-sans text-xs", state === "failed" ? "text-danger-text" : state === "needs_you" ? "text-ink" : "text-ink-soft")}>
                  <span className="sr-only">{STATE_WORDS[state]}. </span>{words ?? STATE_WORDS[state]}
                </p>
              </div>
              {state === "working" && latest ? (
                <div className="flex h-6 shrink-0 items-center gap-1">
                  {latest.startedAt ? <Clock since={latest.startedAt} /> : null}
                  <Button size="xs" tone="ghost" iconOnly onClick={() => onStop(latest.id)} title="Stop" aria-label={`Stop ${JOB_WORDS[job].name}`}><Square className="h-3 w-3" aria-hidden /></Button>
                </div>
              ) : state === "needs_you" && latest ? <Button size="sm" tone="primary" className="mt-1" onClick={() => onOpen(latest)}>Answer</Button> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
