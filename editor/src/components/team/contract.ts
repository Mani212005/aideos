/**
 * File Description: The shapes the Studio server and the page share about the owner's agents: which makers are connected, who has which job in a film, and what each one is doing.
 * Inputs and outputs: none -> types and the order of the jobs.
 * Used by: editor/src/components/team/*.
 */

export type AgentId = "claude" | "codex" | "agy" | "opencode";
export type ConnectionState = "connected" | "sign_in_needed" | "not_installed" | "allowance_empty" | "problem";
export type Job = "orchestrator" | "script" | "pictures" | "flow" | "review";

/** One model of a maker, with the thinking levels it knows. */
export interface AgentModel {
  id: string;
  name: string;
  efforts: string[];
}

/** One maker on this Mac. */
export interface Connection {
  id: AgentId;
  name: string;
  state: ConnectionState;
  message?: string;
  refillsAt?: string;
  signingIn?: boolean;
  /** The owner's tick: aideos may use it. */
  enabled: boolean;
  /** The maker's own page with the program. */
  installUrl: string;
  /** What is left, when the maker's interface tells it. */
  allowance?: { leftPercent: number; window: "hours" | "week" };
  /** How Claude is paid: with the plan the owner signed in to, or with a key they set up themselves. */
  authMode?: "plan" | "key";
  models: AgentModel[];
  can: Job[];
  checkedAt: string;
}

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
