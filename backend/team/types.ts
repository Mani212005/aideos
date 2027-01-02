/**
 * File Description: The shapes of a film's team of agents: who has which job, where the team waits for the owner, and one piece of its work.
 * Inputs and outputs: none -> types, and the jobs in the order a film needs them.
 * Used by: backend/team/*.
 */

import type { AgentAlternative, AgentId, Job, TokenUsage } from "../agentRun/connectionTypes";
import type { ChatChange } from "../studioChat/types";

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
  /** True when the owner chose a team for this film. Without one, the model they picked does every job. */
  chosen: boolean;
  stops: Stops;
}

type WorkState = "waiting" | "working" | "needs_you" | "done" | "failed" | "stopped";

/** What a piece of work changed, as the owner sees it. */
export type WorkChange = Omit<ChatChange, "afterRev"> & {
  /** Why it cannot be taken back alone: what others changed too while it was going on. */
  blocked?: string[];
};

/** The whole check of the drawn film: the same one all-check makes. */
export interface FilmCheck {
  format: "long" | "reel";
  /** "running": it is being drawn and measured; "done": judged; "old": the film was changed since. */
  state: "running" | "done" | "old";
  /** How far a running check is. */
  percent?: number;
  /** Why a running check has not begun yet; it begins by itself. */
  waits?: string;
  /** Which check of this wish it was. */
  round: number;
  at: string;
  /** What the tools found, and then what the agent saw on the stills. */
  faults: string[];
  /** Whether somebody looked at the stills. Without that the film has not passed. */
  looked: boolean;
  passed: boolean;
  /** The mark of the film that was judged. */
  mark: string;
}

/** A recording of the owner that the film does not use yet. */
export interface RecordedTake {
  id: string;
  /** When it was recorded. */
  at: string;
  sec: number;
  /** How it begins, once its words were heard. */
  heard?: string;
  /** The take of the same recording it stands for, when that was cleaned again. */
  cleanedFrom?: string;
  /** True when the raw take is saved on disk and has not been allowed to process yet. */
  raw?: true;
}

/** What stands between a new script and the rest of the work. */
export interface ScriptStop {
  /** The mark of the words the owner reads. Their yes carries it back, so it never counts for other words. */
  rev: string;
  /** What the owner does before the yes: have a computer voice made, record the lines themselves, or nothing. */
  needs: "voice" | "recording" | "nothing";
  /** The film has a design: only its voice may be made anew, never its scenes, because that would replace the design. */
  hasDesign: boolean;
  /** The voice of the film said these words already when the owner was asked. */
  spoken: boolean;
  /** The lines the voice of the film, or the owner's own recording, does not say yet. */
  lines?: string[];
  /** The owner's recordings that wait to be used for it, newest first; only while a voice is missing. */
  takes?: RecordedTake[];
  /** The Short has its voice and the wide film of the same wish still waits for its recording. */
  shortSpoken?: true;
}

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
  /** True when the final check could not run because this Mac needs more disk space. */
  needsRoom?: true;
  /** What it asks the owner, while it needs them. */
  question?: string;
  /** Ready answers to that question, shown as buttons; the owner can also write something else. */
  choices?: string[];
  /** What the owner answered in their own words, or with a ready answer, oldest first. */
  said?: Array<{ at: string; text: string }>;
  /** Set with the question after a script. A plain yes then is answer { done: true, scriptRev: script.rev }. */
  script?: ScriptStop;
  /** Set while the team waits for the owner to review and approve the storyboard of this shape. */
  storyboard?: { format: Shape; round: number; state: string };
  sceneId?: string;
  startedAt?: string;
  endedAt?: string;
  /** Its last words, at most 10 lines: the hand-over to the next job. */
  result?: string;
  /** What it changed in the film; a Lead's holds everything its jobs changed. */
  change?: WorkChange;
  /** The last whole check of the film this work made. */
  check?: FilmCheck;
  /** True when the team is through with the film and only the owner's export is left. While it asks the owner, this means a plain yes ends the wish: answer { done: true }. */
  readyToExport?: true;
  /** True when the owner already approved the script and voice for this wish, so the script job is skipped and script approval is never asked again. */
  scriptAccepted?: true;
  /** Of a Lead the Studio started from the owner's voice: the shape it makes. */
  makes?: Shape;
  /** Of such a Lead: the work of the other shape it comes after. It starts when that one is over. */
  after?: string;
  /** True when every seat has the same maker and model, so one worker does the whole film in one session without a Lead or given jobs. */
  solo?: true;
  /** True when a solo worker ran a clean design or film check after its latest change. */
  checked?: true;
  /** Official tokens reported by the maker for this piece of work (read, written, thinking when reported). */
  usage?: TokenUsage;
}

/** A shape of a film: the wide one, or the tall Short. */
export type Shape = "long" | "reel";

/** What the owner calls each job. */
export const JOB_LABEL: Record<Job, string> = { orchestrator: "Lead", script: "Words", pictures: "Pictures", flow: "Movement", review: "Check" };

/** The jobs in the order a film needs them. */
export const JOBS = ["orchestrator", "script", "pictures", "flow", "review"] as const satisfies readonly Job[];

/** True when every seat has the same maker and model, so one worker does everything in one session instead of a team with a Lead. */
export function isOneWorkerTeam(team: Team): boolean {
  const first = team[JOBS[0]];
  return JOBS.every((job) => team[job].agent === first.agent && (team[job].model ?? "") === (first.model ?? ""));
}
