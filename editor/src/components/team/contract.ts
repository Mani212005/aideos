/**
 * File Description: The shapes the Studio server and the page share about the owner's agents: which makers are connected, who has which job in a film, and what each one is doing.
 * Inputs and outputs: none -> types and the order of the jobs.
 * Used by: editor/src/components/team/*, editor/src/state/useConnections.ts.
 */

import type { AgentId, Connection, Job } from "../../../../backend/agentRun/connectionTypes";

export type { AgentId, Connection, Job };

/** Who does a job. Without a model or a thinking level the maker's own choice counts. */
export interface Seat {
  agent: AgentId;
  model?: string;
  effort?: string;
}

export type Team = Record<Job, Seat>;

/** Where the team waits for the owner. */
export interface Stops {
  afterScript: boolean;
  beforeExport: boolean;
}

/** One piece of work somebody of the team has. */
export interface Work {
  id: string;
  job: Job;
  seat: Seat;
  state: "waiting" | "working" | "needs_you" | "done" | "failed" | "stopped";
  now?: string;
  /** What it asks the owner, while it needs them. */
  question?: string;
  sceneId?: string;
  startedAt?: string;
  endedAt?: string;
  result?: string;
}

/** The jobs in the order a film needs them. */
export const JOBS: Job[] = ["orchestrator", "script", "pictures", "flow", "review"];
