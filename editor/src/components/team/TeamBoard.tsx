/**
 * File Description: The Team screen of one film: one maker for everything, or one for each job. It starts with one for everything, so nothing has to be filled in.
 * Inputs and outputs: the makers, the team and the ready teams -> the changed team, and whether it is the owner's usual one.
 * Used by: the Studio's agent button, once a film keeps its team.
 */

import { Check } from "lucide-react";
import { Button, SegmentedTabs, cn } from "../ui";
import { JOBS, type Connection, type Job, type Seat, type Stops, type Team } from "./contract";
import { SeatPicker } from "./SeatPicker";
import { TeamFrame } from "./TeamFrame";
import { JOB_WORDS, standIn, whyNot } from "./teamWords";

export interface TeamBoardProps {
  connections: Connection[];
  team: Team;
  /** True while each job has its own seat on screen. */
  split: boolean;
  /** Where the team waits for the owner. */
  stops: Stops;
  /** True when this team is to be kept as the usual one. */
  keep: boolean;
  /** The team the owner usually takes, when this film has another. */
  usualTeam?: Team;
  onSplit: (split: boolean) => void;
  onTeam: (team: Team) => void;
  onStops: (stops: Stops) => void;
  onKeep: (keep: boolean) => void;
  onConnect: () => void;
  onDone: () => void;
}

// A tick with its words.
function Tick({ on, onChange, children }: { on: boolean; onChange: (on: boolean) => void; children: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} onClick={() => onChange(!on)} className="inline-flex h-8 items-center gap-2 rounded-lg font-sans text-sm text-ink nb-interactive">
      <span aria-hidden className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border", on ? "border-primary bg-primary text-primary-ink" : "border-ink-mute")}>{on ? <Check className="h-3 w-3" strokeWidth={3} /> : null}</span>
      {children}
    </button>
  );
}

/** A team in which one seat does everything. */
export function oneForAll(seat: Seat): Team {
  return { orchestrator: seat, script: seat, pictures: seat, flow: seat, review: seat };
}

// One line of the board: a job, who does it, and somebody else in one click when that maker cannot.
function Line({ name, about, seat, job, connections, onSeat, onConnect, side }: { name: string; about: string; seat: Seat; job?: Job; connections: Connection[]; onSeat: (seat: Seat) => void; onConnect: () => void; side: "above" | "below" }) {
  const maker = connections.find(({ id }) => id === seat.agent);
  const reason = maker ? whyNot(maker, job) : "is not here any more";
  const other = reason ? standIn(connections, job ?? "orchestrator") : undefined;
  return (
    <div className="flex min-h-[62px] items-center gap-4 py-2 max-sm:flex-wrap max-sm:gap-y-2">
      <div className="min-w-0 flex-1 max-sm:basis-full">
        <h2 className="font-sans text-base font-semibold tracking-normal text-ink">{name}</h2>
        <p className={cn("font-sans text-sm", reason ? "text-warn" : "text-ink-soft")}>{reason ? `${maker?.name ?? seat.agent}: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}` : about}</p>
      </div>
      {other ? <Button size="md" tone="ghost" className="text-select-text max-sm:-ml-4" onClick={() => onSeat({ agent: other.id })}>Use {other.name} instead</Button> : null}
      <SeatPicker seat={seat} connections={connections} job={job} side={side} onChange={onSeat} onConnect={onConnect} className="max-w-[260px]" />
    </div>
  );
}

/** Who does which job. */
export function TeamBoard({ connections, team, split, stops, keep, usualTeam, onSplit, onTeam, onStops, onKeep, onConnect, onDone }: TeamBoardProps) {
  const lead = team.orchestrator;
  const line = { connections, onConnect };
  return (
    <TeamFrame
      title="Who does what"
      about="For this film. You can change it at any time, also while they work."
      onClose={onDone}
      aside={<Tick on={keep} onChange={onKeep}>Keep this as my usual team</Tick>}
      next={<Button size="lg" tone="primary" onClick={onDone}>Done</Button>}
    >
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          size="sm"
          ariaLabel="How the work is shared"
          value={split ? "each" : "one"}
          onChange={(value) => { onSplit(value === "each"); if (value === "one") onTeam(oneForAll(lead)); }}
          items={[{ value: "one", label: "One for everything" }, { value: "each", label: "A team" }]}
        />
        {usualTeam ? <Button size="sm" onClick={() => { onSplit(true); onTeam(usualTeam); }}>Use my usual team</Button> : null}
      </div>
      <div className="mt-3 divide-y divide-line border-b border-line">
        {split
          ? JOBS.map((job, index) => <Line key={job} {...line} job={job} {...JOB_WORDS[job]} seat={team[job]} side={index > 2 ? "above" : "below"} onSeat={(seat) => onTeam({ ...team, [job]: seat })} />)
          : <Line {...line} name="The whole film" about="Script, pictures, flow and review" seat={lead} side="below" onSeat={(seat) => onTeam(oneForAll(seat))} />}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4">
        <span className="font-sans text-sm text-ink-soft">Ask me</span>
        <Tick on={stops.afterScript} onChange={(afterScript) => onStops({ ...stops, afterScript })}>after the script</Tick>
        <Tick on={stops.beforeExport} onChange={(beforeExport) => onStops({ ...stops, beforeExport })}>before the export</Tick>
      </div>
    </TeamFrame>
  );
}
