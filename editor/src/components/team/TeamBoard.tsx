/**
 * File Description: The Team screen of one film: one maker for everything, or one for each job. It starts with one for everything, so nothing has to be filled in.
 * Inputs and outputs: the makers, the team and the ready teams -> the changed team, and whether it is the owner's usual one.
 * Used by: the Studio's agent button.
 */

import { Button, SegmentedTabs, Switch } from "../ui";
import { JOBS, type Connection, type Seat, type Team } from "./contract";
import { SeatPicker } from "./SeatPicker";
import { TeamFrame } from "./TeamFrame";
import { JOB_WORDS, whyNot } from "./teamWords";

export interface TeamBoardProps {
  connections: Connection[];
  team: Team;
  /** True while each job has its own seat on screen. */
  split: boolean;
  usual: boolean;
  /** The team the owner usually takes, when this film has another. */
  usualTeam?: Team;
  onSplit: (split: boolean) => void;
  onTeam: (team: Team) => void;
  onUsual: (usual: boolean) => void;
  onConnect: () => void;
  onDone: () => void;
}

/** A team in which one seat does everything. */
export function oneForAll(seat: Seat): Team {
  return { orchestrator: seat, script: seat, pictures: seat, flow: seat, review: seat };
}

/** Who does which job. */
export function TeamBoard({ connections, team, split, usual, usualTeam, onSplit, onTeam, onUsual, onConnect, onDone }: TeamBoardProps) {
  const lead = team.orchestrator;
  const makerOf = (seat: Seat) => connections.find(({ id }) => id === seat.agent);
  return (
    <TeamFrame
      title="Who does what"
      about="For this film. You can change it at any time, also while they work."
      onClose={onDone}
      aside={<Switch on={usual} onChange={onUsual} label="My usual team" />}
      next={<Button size="lg" tone="primary" onClick={onDone}>Done</Button>}
    >
      <div className="flex h-9 items-center justify-between">
        <SegmentedTabs
          size="sm"
          ariaLabel="How the work is shared"
          value={split ? "each" : "one"}
          onChange={(value) => { onSplit(value === "each"); if (value === "one") onTeam(oneForAll(lead)); }}
          items={[{ value: "one", label: "One for everything" }, { value: "each", label: "A team" }]}
        />
        {usualTeam && !usual ? <Button size="sm" tone="ghost" onClick={() => { onSplit(true); onTeam(usualTeam); }}>Take my usual team</Button> : null}
      </div>
      {split ? (
        <ul className="mt-3 flex flex-col divide-y divide-line">
          {JOBS.map((job, index) => {
            const maker = makerOf(team[job]);
            const reason = maker && whyNot(maker, job);
            return (
              <li key={job} className="flex h-[62px] items-center gap-4">
                <div className="min-w-0 flex-1">
                  <h2 className="font-sans text-base font-semibold tracking-normal text-ink">{JOB_WORDS[job].name}</h2>
                  <p className={reason ? "truncate font-sans text-sm text-warn" : "truncate font-sans text-sm text-ink-soft"}>{reason && maker ? `${maker.name}: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}` : JOB_WORDS[job].about}</p>
                </div>
                <SeatPicker seat={team[job]} connections={connections} job={job} side={index > 2 ? "above" : "below"} onChange={(seat) => onTeam({ ...team, [job]: seat })} onConnect={onConnect} className="max-w-[260px]" />
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="mt-3 flex items-center gap-4 rounded-lg border border-line p-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-sans text-base font-semibold tracking-normal text-ink">The whole film</h2>
            <p className="font-sans text-sm text-ink-soft">Script, pictures, flow and review</p>
          </div>
          <SeatPicker seat={lead} connections={connections} onChange={(seat) => onTeam(oneForAll(seat))} onConnect={onConnect} className="max-w-[260px]" />
        </div>
      )}
    </TeamFrame>
  );
}
