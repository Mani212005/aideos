/**
 * File Description: The window in which the owner says who does what: the Lead above the four others it gives the work to, each with its maker. A press on one shows only the names to choose from, and a choice counts at once.
 * Inputs and outputs: the team and the owner's makers -> a changed seat.
 * Used by: editor/src/App.tsx.
 */

import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { Connection, Job } from "../../../../backend/agentRun/connectionTypes";
import { JOB_LABEL, JOBS, type Seat, type Team } from "../../../../backend/team/types";
import { Goldfish } from "../Goldfish";
import { Button, cn } from "../ui";
import { TeamFrame } from "./TeamFrame";
import { modelsToShow, seatWords, whyNot } from "./teamWords";

/** The models of a maker that stand there before the owner asks for all. */
const FIRST_MODELS = 4;

interface WhoDoesWhatProps {
  team: Team;
  connections: Connection[];
  /** Answers with why the choice was not taken. */
  onSeat: (job: Job, seat: Seat) => Promise<string | null>;
  onConnect: () => void;
  onClose: () => void;
}

// Why a maker cannot take a job now, in a few words, or null when it can.
const reasonOf = (maker: Connection): string | null => (maker.enabled ? whyNot(maker) : "Not ticked");

/** The team, or the choice for one of them. */
export function WhoDoesWhat({ team, connections, onSeat, onConnect, onClose }: WhoDoesWhatProps) {
  const [job, setJob] = useState<Job | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Takes the choice and goes back to the team. */
  const choose = async (seat: Seat) => {
    const refused = await onSeat(job!, seat);
    setProblem(refused);
    if (!refused) setJob(null);
  };
  const member = (one: Job) => {
    const { name, detail } = seatWords(team[one], connections), lead = one === "orchestrator";
    const maker = connections.find(({ id }) => id === team[one].agent), reason = maker ? reasonOf(maker) : null;
    return (
      <button key={one} type="button" onClick={() => { setProblem(null); setJob(one); }} aria-label={`${JOB_LABEL[one]}: ${name} ${detail}.${reason ? ` ${reason}.` : ""} Change`} className="flex min-w-0 flex-col items-center rounded-lg px-3 py-3 text-center font-sans nb-interactive hover:bg-sunken">
        <Goldfish job={one} className={cn(lead ? "h-36 w-36 max-sm:h-28 max-sm:w-28" : "h-[72px] w-[72px]")} />
        <span className={cn("mt-2", lead ? "font-brand text-xl" : "text-base font-semibold")}>{JOB_LABEL[one]}</span>
        <span className="max-w-full truncate text-sm text-ink-soft">{name} {detail}</span>
        {reason ? <span className="text-xs text-warn">{reason}</span> : null}
      </button>
    );
  };
  return (
    <TeamFrame
      key={job ?? ""}
      title={job ? `Who does this job: ${JOB_LABEL[job]}` : "Who does what"}
      onClose={onClose}
      aside={job ? null : <Button tone="ghost" size="md" className="-ml-4" onClick={onConnect}>Connect another</Button>}
      next={job ? null : <Button data-first size="md" tone="primary" onClick={onClose}>Done</Button>}
    >
      {job ? (
        <div className="flex flex-col items-center gap-3 pt-6">
          <Button tone="ghost" size="md" iconOnly className="absolute left-4 top-4" onClick={() => setJob(null)} aria-label="Back to the team" title="Back to the team"><ArrowLeft className="h-4 w-4" aria-hidden /></Button>
          <Goldfish job={job} working className="mt-2 h-28 w-28" />
          <h2 className="font-brand text-xl">{JOB_LABEL[job]}</h2>
          <div className="mt-2 flex flex-wrap items-start justify-center gap-x-6 gap-y-4">
            {connections.filter(({ id, enabled }) => enabled || id === team[job].agent).map((maker) => <Maker key={maker.id} maker={maker} seat={team[job]} onChoose={(seat) => void choose(seat)} />)}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center pt-6">
          {member("orchestrator")}
          <Lines ends={[12.5, 37.5, 62.5, 87.5]} className="max-sm:hidden" />
          <Lines ends={[25, 75]} className="sm:hidden" />
          <div className="grid w-full grid-cols-4 max-sm:grid-cols-2">{JOBS.slice(1).map(member)}</div>
        </div>
      )}
      {problem ? <p role="alert" className="pt-3 text-center font-sans text-sm text-danger-text">{problem}</p> : null}
    </TeamFrame>
  );
}

// The lines from the Lead to the others.
function Lines({ ends, className }: { ends: number[]; className: string }) {
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden className={cn("h-8 w-full text-ink-soft opacity-45", className)}>
      {ends.map((x) => <path key={x} d={`M50 0C50 26 ${x} 12 ${x} 40`} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

// One maker with its models. The name alone leaves the model to the maker.
function Maker({ maker, seat, onChoose }: { maker: Connection; seat: Seat; onChoose: (seat: Seat) => void }) {
  const [all, setAll] = useState(false);
  const here = seat.agent === maker.id, reason = reasonOf(maker), models = modelsToShow(maker);
  const shown = all || models.findIndex(({ id }) => here && id === seat.model) >= FIRST_MODELS ? models : models.slice(0, FIRST_MODELS);
  const row = (label: string, chosen: boolean, model?: string) => (
    <button key={model ?? ""} type="button" data-first={chosen || undefined} aria-pressed={chosen} disabled={reason !== null} onClick={() => onChoose({ agent: maker.id, ...(model ? { model } : {}) })}
      className={cn("min-h-10 rounded-lg px-3 font-sans nb-interactive", model ? "text-sm" : "text-base font-semibold", chosen ? "bg-select text-select-ink" : model ? "text-ink-soft hover:bg-sunken hover:text-ink" : "text-ink hover:bg-sunken")}>{label}</button>
  );
  return (
    <div role="group" aria-label={maker.name} className={cn("flex w-36 flex-col gap-0.5", reason && "opacity-60")}>
      {row(maker.name, here && !seat.model)}
      {reason ? <p className="text-center font-sans text-xs text-ink-soft">{reason}</p> : null}
      {shown.map(({ id, name }) => row(name, here && id === seat.model, id))}
      {shown.length < models.length ? <button type="button" onClick={() => setAll(true)} className="min-h-8 rounded-lg font-sans text-xs text-ink-soft hover:bg-sunken hover:text-ink">More</button> : null}
    </div>
  );
}
