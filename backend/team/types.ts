/**
 * File Description: The shapes of a film's team of agents: who has which job, where the team waits for the owner, and one piece of its work.
 * Inputs and outputs: none -> types, and the jobs in the order a film needs them.
 * Used by: backend/team/*.
 */

import type { AgentAlternative, AgentId, Job } from "../agentRun/connectionTypes";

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

export type WorkState = "waiting" | "working" | "needs_you" | "done" | "failed" | "stopped";

/** One piece of work somebody of the team has. */
export interface Work {
  id: string;
  job: Job;
  seat: Seat;
  state: WorkState;
  /** What was asked for. */
  what: string;
  /** The Lead's work this job was given by; without it the owner gave it. */
  by?: string;
  /** What it does now, or why it waits. */
  now?: string;
  /** Who could do it instead, while its own maker cannot work. */
  alternatives?: AgentAlternative[];
  /** What it asks the owner, while it needs them. */
  question?: string;
  sceneId?: string;
  startedAt?: string;
  endedAt?: string;
  /** Its last words, at most 10 lines: the hand-over to the next job. */
  result?: string;
  /** True when the team is through with the film and only the owner's export is left. */
  readyToExport?: true;
}

/** What the owner calls each job. */
export const JOB_LABEL: Record<Job, string> = { orchestrator: "Lead", script: "Idea and script", pictures: "Pictures", flow: "Flow", review: "Final review" };

/** The jobs in the order a film needs them. */
export const JOBS = ["orchestrator", "script", "pictures", "flow", "review"] as const satisfies readonly Job[];
