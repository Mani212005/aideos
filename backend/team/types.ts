/**
 * File Description: The shapes of a film's team of agents: who has which job, and where the team waits for the owner.
 * Inputs and outputs: none -> types, and the jobs in the order a film needs them.
 * Used by: backend/team/teamStore.ts, backend/team/routes.ts.
 */

import type { AgentId, Job } from "../agentRun/connectionTypes";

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

/** The team of one film as the Studio shows it. */
export interface FilmTeam {
  team: Team;
  /** True when this film has the owner's usual team. */
  usual: boolean;
  stops: Stops;
}

/** The jobs in the order a film needs them. */
export const JOBS = ["orchestrator", "script", "pictures", "flow", "review"] as const satisfies readonly Job[];
