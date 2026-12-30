/**
 * File Description: The main Fish Tank view: Lead above Words, Pictures, Movement and Check in Team mode, or one large "All jobs" fish in One agent mode, with a same-shape loading skeleton.
 * Inputs and outputs: mode, team/solo seats, connections and loading state -> clickable fish buttons passing the chosen job and its art bounds for the grow animation.
 * Used by: editor/src/components/team/FishTank.tsx.
 */

import type { KeyboardEvent } from "react";
import type { Connection, Job } from "../../../../backend/agentRun/connectionTypes";
import { JOB_LABEL, JOBS, type Seat, type Team } from "../../../../backend/team/types";
import { Goldfish } from "../Goldfish";
import { Skeleton, cn } from "../ui";
import { displaySeat, makerStatus } from "./teamModels";
import { effortWord } from "./teamWords";

export interface FishTankGridProps {
  solo: boolean;
  loading: boolean;
  team: Team | null;
  soloSeat: Seat | null;
  connections: readonly Connection[];
  onPickFish: (job: Job, originRect: DOMRect | null) => void;
}

/** Displays the fish in the tank, or a matching skeleton while subscriptions are being read. */
export function FishTankGrid({ solo, loading, team, soloSeat, connections, onPickFish }: FishTankGridProps) {
  const jobs: readonly Job[] = solo ? ["orchestrator"] : JOBS;

  if (loading || (!solo && !team)) {
    return (
      <div className={cn("ft-tank", solo && "ft-tank-solo")} aria-busy="true" aria-label="Loading team">
        {jobs.map((job) => {
          const lead = solo || job === "orchestrator";
          return (
            <div key={job} className={cn("ft-fish-btn pointer-events-none", lead && "ft-fish-lead")}>
              <Skeleton className={cn("rounded-full", lead ? "h-[138px] w-[138px] max-sm:h-24 max-sm:w-24" : "h-20 w-20 max-sm:h-[60px] max-sm:w-[60px]")} />
              <Skeleton className={cn("mt-2", lead ? "h-8 w-24" : "h-6 w-20")} />
              <Skeleton className="mt-1 h-4 w-28" />
            </div>
          );
        })}
      </div>
    );
  }

  // Arrow-key movement across the fish buttons.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % buttons.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "ArrowDown") next = index === 0 && buttons.length > 1 ? 1 : index;
    else if (event.key === "ArrowUp") next = index > 0 ? 0 : index;
    buttons[next]?.focus();
  };

  return (
    <div className={cn("ft-tank", solo && "ft-tank-solo")} onKeyDown={onKeyDown}>
      {jobs.map((job) => {
        const lead = solo || job === "orchestrator";
        const seat: Seat = solo ? (soloSeat ?? team?.orchestrator ?? { agent: "claude" }) : team![job];
        const info = displaySeat(seat, connections);
        const maker = connections.find((c) => c.id === seat.agent);
        const warning = maker ? makerStatus(maker, true).fishWarning : null;
        const role = solo ? "All jobs" : JOB_LABEL[job];
        const freeSuffix = info.free && !/\bfree\b/i.test(info.shortModel) ? " \u00b7 Free" : "";
        const subText = info.shortModel ? `${info.makerName} \u00b7 ${info.shortModel}${freeSuffix}` : info.makerName;
        const fullSub = [info.makerName, info.fullModel, info.free && !/\bfree\b/i.test(info.fullModel) ? "Free" : "", info.effort ? effortWord(info.effort) : ""].filter(Boolean).join(" \u00b7 ");
        const ariaLabel = `${role}: ${fullSub}.${warning ? ` ${warning}.` : ""} Change`;

        return (
          <button
            key={job}
            type="button"
            data-fish-job={job}
            data-first={lead ? true : undefined}
            aria-label={ariaLabel}
            title={fullSub}
            data-tip={info.shortened ? fullSub : undefined}
            onClick={(event) => {
              const art = event.currentTarget.querySelector<HTMLElement>(".ft-fish-art");
              onPickFish(job, art?.getBoundingClientRect() ?? null);
            }}
            className={cn("ft-fish-btn nb-interactive", lead && "ft-fish-lead")}
          >
            <span className="ft-fish-art">
              <Goldfish job={job} />
            </span>
            <span className="ft-fish-role">{role}</span>
            <span className="ft-fish-sub">{subText}</span>
            {warning ? <span className="ft-fish-warn">{warning}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
