/**
 * File Description: The content-sized button that opens the Fish Tank from the Start box and the film chat, plus the small shared SeatTag element used wherever a maker or model is named.
 * Inputs and outputs: mode ("team" | "alone"), seat, trouble and connections -> accessible button with fish, short name and centered arrow; full model name on hover, focus and for screen readers.
 * Used by: editor/src/components/shell/StartBox.tsx, editor/src/components/chat/FilmChat.tsx, editor/src/components/team/TeamCard.tsx.
 */

import type { Connection } from "../../../../backend/agentRun/connectionTypes";
import { JOBS, type Seat } from "../../../../backend/team/types";
import { GoldfishMini } from "../Goldfish";
import { cn } from "../ui";
import { displaySeat } from "./teamModels";
import { effortWord, inSentence } from "./teamWords";
import "./fishTank.css";

/** One agent alone, or the whole team. */
export type Who = "alone" | "team";

export interface TeamButtonProps {
  who: Who;
  seat: Seat | null;
  trouble?: string | null;
  connections: readonly Connection[];
  compact?: boolean;
  onOpen: () => void;
}

/** Content-sized trigger button for the Start box and chat composer. */
export function TeamButton({ who, seat, trouble = null, connections, compact = false, onOpen }: TeamButtonProps) {
  const info = seat ? displaySeat(seat, connections) : null;
  const soloVisible = info ? (info.shortModel || info.makerName) : "One agent";
  const soloFull = info
    ? [info.makerName, info.fullModel, info.effort ? effortWord(info.effort) : ""].filter(Boolean).join(" \u00b7 ")
    : "One agent";
  const label = who === "team" ? "The team" : soloVisible;
  const fullTitle = who === "team"
    ? "The team. Choose who does each job"
    : `${soloFull}${trouble ? `, ${inSentence(trouble)}` : ""}. Choose who works`;
  const fishJobs = who === "team" ? JOBS.slice(0, 3) : JOBS.slice(0, 1);

  return (
    <button
      type="button"
      data-testid="team-button"
      aria-haspopup="dialog"
      aria-label={fullTitle}
      title={fullTitle}
      data-tip={who === "alone" && info?.shortened ? soloFull : undefined}
      onClick={onOpen}
      className={cn("ft-trigger", compact && "ft-trigger-compact")}
    >
      <span aria-hidden className="ft-trigger-fish">
        {fishJobs.map((job) => (
          <GoldfishMini key={job} job={job} className="bg-paper-2" />
        ))}
      </span>
      <span className="ft-trigger-label">
        {who === "alone" && trouble ? (
          <>
            {info?.makerName ?? label}
            <span className="text-warn">, {inSentence(trouble)}</span>
          </>
        ) : (
          label
        )}
      </span>
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="ft-trigger-chevron"
      >
        <path
          d="M4 6.25 8 10.25 12 6.25"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}

/** Small shared maker-and-model label with full name on hover/focus and for screen readers. */
export function SeatTag({ seat, connections = [], className }: { seat: Seat; connections?: readonly Connection[]; className?: string }) {
  const { makerName, shortModel, fullModel, effort, free } = displaySeat(seat, connections);
  const freeSuffix = free && !/\bfree\b/i.test(shortModel) ? " \u00b7 Free" : "";
  const shown = shortModel ? `${makerName} \u00b7 ${shortModel}${freeSuffix}` : makerName;
  const full = [makerName, fullModel, free && !/\bfree\b/i.test(fullModel) ? "Free" : "", effort ? effortWord(effort) : ""].filter(Boolean).join(" \u00b7 ");
  return (
    <span className={cn("text-xs text-ink-soft", className)} title={full} aria-label={full}>
      {shown}
    </span>
  );
}
