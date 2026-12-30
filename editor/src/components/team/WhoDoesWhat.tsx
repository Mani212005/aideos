/**
 * File Description: The window in which the owner says who does what: the Lead above the four others it gives the work to, each with its maker. A press on one shows the makers with their models, and in the foot how hard the chosen one thinks. A choice counts at once.
 * Inputs and outputs: the team and the owner's makers -> a changed seat.
 * Used by: editor/src/App.tsx.
 */

import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { Connection, Job } from "../../../../backend/agentRun/connectionTypes";
import { effortsFor } from "../../../../backend/agentRun/connectionTypes";
import { JOB_LABEL, JOBS, type Seat, type Team } from "../../../../backend/team/types";
import { Goldfish } from "../Goldfish";
import { Button, cn } from "../ui";
import { OtherModel } from "./OtherModel";
import { TeamFrame } from "./TeamFrame";
import { effortWord, modelsToShow, seatWords, whyNot, withEffort, withModel } from "./teamWords";

/** The most models of a maker that stand there before the owner asks for all; its older ones always wait behind "More". */
const FIRST_MODELS = 10;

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
  /** Takes the choice and stays, so the thinking level can follow the model. */
  const choose = async (seat: Seat) => setProblem(await onSeat(job!, seat));
  const efforts = job ? effortsFor(connections.find(({ id }) => id === team[job].agent)?.models ?? [], team[job].model) : [];
  const member = (one: Job) => {
    const { name, detail } = seatWords(team[one], connections), lead = one === "orchestrator";
    const maker = connections.find(({ id }) => id === team[one].agent), reason = maker ? reasonOf(maker) : null;
    return (
      <button key={one} type="button" onClick={() => { setProblem(null); setJob(one); }} aria-label={`${JOB_LABEL[one]}: ${name} ${detail}.${reason ? ` ${reason}.` : ""} Change`} className="flex min-w-0 flex-col items-center rounded-lg px-3 py-3 text-center font-sans nb-interactive hover:bg-sunken">
        <Goldfish job={one} className={cn(lead ? "h-36 w-36 max-sm:h-28 max-sm:w-28" : "h-[72px] w-[72px]")} />
        <span className={cn("mt-2", lead ? "font-brand text-xl" : "text-base font-semibold")}>{JOB_LABEL[one]}</span>
        <span className="max-w-full text-balance break-words text-sm text-ink-soft">{name} {detail}</span>
        {reason ? <span className="text-xs text-warn">{reason}</span> : null}
      </button>
    );
  };
  return (
    <TeamFrame
      key={job ?? ""}
      title={job ? `Who does this job: ${JOB_LABEL[job]}` : "Who does what"}
      onClose={onClose}
      aside={job ? (efforts.length > 0 ? <Thinking efforts={efforts} chosen={team[job].effort} onChoose={(effort) => void choose(withEffort(team[job], effort))} /> : null) : <Button tone="ghost" size="md" className="-ml-4" onClick={onConnect}>Connect another</Button>}
      next={job ? <Button size="md" tone="primary" onClick={() => { setProblem(null); setJob(null); }}>Done</Button> : <Button data-first size="md" tone="primary" onClick={onClose}>Done</Button>}
    >
      {job ? (
        <div className="flex flex-col items-center gap-2 pt-4">
          <Button tone="ghost" size="md" iconOnly className="absolute left-4 top-4" onClick={() => setJob(null)} aria-label="Back to the team" title="Back to the team"><ArrowLeft className="h-4 w-4" aria-hidden /></Button>
          <Goldfish job={job} working className="h-20 w-20" />
          <h2 className="font-brand text-xl">{JOB_LABEL[job]}</h2>
          <div className="mt-1 flex flex-wrap items-start justify-center gap-x-4 gap-y-4">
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

// How hard the chosen model thinks. Only what it offers itself, and "Usual" for what it does when nobody says.
function Thinking({ efforts, chosen, onChoose }: { efforts: string[]; chosen?: string; onChoose: (effort?: string) => void }) {
  return (
    <div role="group" aria-label="Thinking" className="flex flex-wrap items-center gap-0.5">
      <span className="mr-1 font-sans text-sm text-ink-soft">Thinking</span>
      {[undefined, ...efforts].map((effort) => (
        <button key={effort ?? ""} type="button" aria-pressed={effort === chosen} onClick={() => onChoose(effort)}
          className={cn("min-h-9 rounded-lg px-2.5 font-sans text-sm nb-interactive", effort === chosen ? "bg-select text-select-ink" : "text-ink-soft hover:bg-sunken hover:text-ink")}>{effort ? effortWord(effort) : "Usual"}</button>
      ))}
    </div>
  );
}

// One maker with its models. The name alone leaves the model to the maker.
function Maker({ maker, seat, onChoose }: { maker: Connection; seat: Seat; onChoose: (seat: Seat) => void }) {
  const [all, setAll] = useState(false);
  const here = seat.agent === maker.id, reason = reasonOf(maker), models = modelsToShow(maker);
  const first = models.filter(({ older }) => !older).slice(0, FIRST_MODELS);
  const shown = all ? models : models.filter((model) => first.includes(model) || (here && model.id === seat.model));
  const row = (label: string, chosen: boolean, model?: string) => (
    <button key={model ?? ""} type="button" data-first={chosen || undefined} aria-pressed={chosen} disabled={reason !== null} onClick={() => onChoose(withModel(seat, maker, model))}
      className={cn("min-h-9 rounded-lg px-1.5 font-sans nb-interactive", model ? "break-words text-sm" : "text-base font-semibold", chosen ? "bg-select text-select-ink" : model ? "text-ink-soft hover:bg-sunken hover:text-ink" : "text-ink hover:bg-sunken")}>{label}</button>
  );
  return (
    <div role="group" aria-label={maker.name} className={cn("flex w-40 flex-col gap-0.5", reason && "opacity-60")}>
      {row(maker.name, here && !seat.model)}
      {reason ? <p className="text-center font-sans text-xs text-ink-soft">{reason}</p> : null}
      {here && seat.model && !maker.models.some(({ id }) => id === seat.model) ? row(seat.model, true, seat.model) : null}
      {shown.map(({ id, name }) => row(name, here && id === seat.model, id))}
      {shown.length < models.length ? <button type="button" onClick={() => setAll(true)} className="min-h-8 rounded-lg font-sans text-xs text-ink-soft hover:bg-sunken hover:text-ink">More</button> : null}
      {maker.anyModel && !reason ? <OtherModel onChoose={(model) => onChoose(withModel(seat, maker, model))} /> : null}
    </div>
  );
}
