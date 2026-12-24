/**
 * File Description: Shared types and path helpers of `aideos all-check`: the options of a run, the
 * per-format round record the background agent's measurements are saved as, and the final result
 * file the calling agent waits for. Everything a run writes lives in videos/<slug>/all-check/.
 * Inputs and outputs: TypeScript definitions -> types for rounds, options, scores, and briefs.
 * Used by: backend/allCheck/round.ts, backend/allCheck/index.ts.
 */

import path from "node:path";
import { resolvePackageDir } from "../videoPackageLoader";
import type { StageProfileName } from "../review/thresholds";

/** The two deliverables of a film: 16:9 long-form and 9:16 reel. */
export type CheckFormat = "long" | "reel";

/** Coding agents aideos can start as a replacement agent (the same list as the harnesses it recognizes as an originating session). */
export type AgentName = "claude" | "agy" | "codex" | "opencode";
export const AGENT_NAMES: readonly AgentName[] = ["claude", "agy", "codex", "opencode"];

export const DEFAULT_ROUNDS = 6;
export const DEFAULT_TARGET = 9.0;

// Names the format a run checks first: long for legacy and two-format runs, else the one selected format.
export function firstCheckFormat(formats: CheckFormat[] | undefined): CheckFormat {
  return formats?.length === 1 ? formats[0] : "long";
}

/** An error whose message is already the one clear line (plus the fix) a user should read. */
export class AllCheckError extends Error {}

/** What a run was asked to do. */
export interface AllCheckOptions {
  slug: string;
  /** Absolute path of a reference mp4 the long cut must win or tie against. */
  reference?: string;
  /** Round budget: the most measure-and-fix rounds the agent may spend. */
  rounds: number;
  /** Reviewer score each format must reach. */
  target: number;
  /** Background agent, when named on the command line. */
  agent?: AgentName;
  /** Model for a replacement agent started by this run (default: the originating session's own model). */
  model?: string;
  /** Lets a model the config forbids for generation (gemini-3.1-pro) run anyway. */
  allowForbiddenModel?: boolean;
}

/** Saved at launch so the round and finish commands enforce the same rules the run started with. */
export interface AllCheckConfig {
  schema: "aideos.all-check.config/1";
  slug: string;
  reference?: string;
  /** Omitted for legacy runs, which require both formats. */
  formats?: CheckFormat[];
  rounds: number;
  target: number;
  /** The agent doing the fixing: the originating session itself (inSession) or a replacement started because that session was gone. */
  agent: string;
  /** The model that agent runs, when known (null: the harness's own default). */
  model?: string | null;
  /** True when the fixes run in the session that started the film and no new agent was started. */
  inSession?: boolean;
  startedAt: string;
  /** Whether the studio was already listening when the run started: only a studio all-check owns is shut down at the end. */
  studioWasRunning: boolean;
}

/** The agent's own frame check of a round: stills viewed, looking for clipping, overlap or off-frame content. */
export interface FrameCheck {
  status: "pending" | "clean" | "issues";
  issues: string[];
  /** Folder of the stills, relative to the round folder. */
  stillsDir: string;
  stills: string[];
  recordedAt?: string;
}

/** The result of measuring one format in one round. */
export interface FormatRoundRecord {
  schema: "aideos.all-check.round/1";
  round: number;
  format: CheckFormat;
  videoPath: string;
  /** SHA-256 of this format's film.json at render time, checked against its current manifest. */
  filmHash: string;
  createdAt: string;
  review: {
    /** The score the verdict was decided on: the mean of the individual criteria scores, combined over both draws when two ran. */
    score: number | null;
    /** Every reviewer draw behind the score (one, or two when the first was within 0.5 of the 9.0 bar): the call count of this review. */
    draws?: Array<{ draw: number; score: number; overallScore: number; gatesPassed: boolean; verdict: "ACCEPT" | "REVISE" }>;
    /** Plain words on how many draws ran and why. */
    drawNote?: string;
    verdict: "ACCEPT" | "REVISE" | null;
    /** False when a hard gate of the rubric failed, whatever the mean score. */
    gatesPassed: boolean | null;
    summary: string;
    /** Criteria the reviewer scored under 9 or failed, with their reasons. */
    failedCriteria: string[];
    /** The hard gates that failed (not passed, or under 6), with their reasons: the part of failedCriteria that blocks a pass. */
    failedGates?: string[];
    feedback: Array<{ priority: string; timestamp?: string; issue: string; recommendation: string }>;
    reportPath: string | null;
    /** Set when the review could not run at all (not signed in, quota): never read as a pass. */
    error?: string;
  };
  measured: {
    passed: boolean | null;
    gateFailures: string[];
    softFailures: string[];
    recommendations: string[];
    reportPath: string | null;
    /** The persistent-stage window that scored the measured review; absent when criterion 1 was not scored, the review errored, or the record predates it. */
    stageProfile?: StageProfileName;
    error?: string;
  };
  /** The export gate on this format (docs/EXPORT_GATE.md), one line per rule that failed or was not checked. Absent in records made before the gate. */
  exportGate?: { finished: boolean; problems: string[]; error?: string };
  pairwise?: {
    reference: string;
    winner: string | null;
    candidateScore: number | null;
    referenceScore: number | null;
    passed: boolean | null;
    reportPath: string | null;
    error?: string;
  };
  frameCheck: FrameCheck;
  /** True only when the reviewer, the measured checks, the export gate, the pairwise check (if any) and the frame check are all clean. */
  passed: boolean;
  /** Every reason `passed` is false, in the words the agent should act on. */
  failing: string[];
}

/** The file the calling agent waits for. */
export interface AllCheckResult {
  schema: "aideos.all-check.result/1";
  slug: string;
  status: "passed" | "failed";
  target: number;
  roundBudget: number;
  roundsUsed: number;
  formats?: CheckFormat[];
  reference?: string;
  agent: string;
  /** The round the verdict is taken from (the passing re-check of both, or the best round). */
  bestRound: number | null;
  long: { score: number | null; passed: boolean; round: number | null; finalPath: string | null } | null;
  reel: { score: number | null; passed: boolean; round: number | null; finalPath: string | null } | null;
  stillFailing: string[];
  /** When the run did not pass: the round whose film.json was put back on disk so the package matches the best round (null when nothing was restored). */
  restoredFilmFromRound: number | null;
  /** Files the agent created outside videos/<slug>/ during the run, which its rules forbid. */
  strayFiles: string[];
  reportPath: string;
  startedAt: string;
  finishedAt: string;
}

// The all-check working folder of a video package.
export function allCheckDir(slug: string): string {
  return path.join(resolvePackageDir(slug), "all-check");
}

// The folder of one round.
export function roundDir(slug: string, round: number): string {
  return path.join(allCheckDir(slug), `round-${round}`);
}

// Path of the record of one format in one round.
export function recordPath(slug: string, round: number, format: CheckFormat): string {
  return path.join(roundDir(slug, round), `${format}.json`);
}
