/**
 * File Description: Queries GitHub Actions via `gh` to verify a full, non-skipped `all-green` CI run on `main` for the exact release commit, and downloads the matching `mac-engine-arm64` artifact from `mac-engine.yml`.
 * Inputs and outputs: repository owner/name and exact 40-hex commit SHA -> verified GitHub CI run metadata or downloaded engine artifact directory.
 * Used by: scripts/release.ts and scripts/release_channel.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { environment } from "../backend/env";
import { spawnSyncBounded } from "../backend/proc";

/** Parsed GitHub owner and repository name from a Git remote URL. */
export interface GitHubRepo {
  owner: string;
  repo: string;
}

/** One verified job in the GitHub CI run. */
export interface GitHubCiJob {
  name: string;
  status: string;
  conclusion: string | null;
}

/** Verified full GitHub CI run for a release commit on `main`. */
export interface VerifiedGitHubCi {
  runId: number;
  runUrl: string;
  commit: string;
  jobs: Array<{ name: string; conclusion: string }>;
}

/** Downloaded `mac-engine-arm64` artifact from GitHub Actions for a release commit. */
export interface DownloadedGitHubEngine {
  runId: number;
  runUrl: string;
  dir: string;
}

/** Injectable `gh` CLI runner so tests never hit the network. */
export type GhRunner = (args: string[]) => { status: number | null; stdout: string; stderr: string; error?: Error };

/** Job groups that must all run and succeed (none skipped) in a full `ci.yml` run on `main`. */
const REQUIRED_CI_GROUPS = ["changes", "static", "rust", "lavapipe", "unit", "journeys", "all-green"] as const;

const MAC_ENGINE_ARTIFACT = "mac-engine-arm64";

/** Runs `gh` with PAGER disabled so output is always plain text/JSON. */
function defaultGhRunner(args: string[]): { status: number | null; stdout: string; stderr: string; error?: Error } {
  const result = spawnSyncBounded("gh", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120_000,
    env: { ...environment, GH_PAGER: "cat" },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
}

/** Parses `owner/repo` from an HTTPS or SSH GitHub origin remote URL. */
export function parseGitHubRepo(remoteUrl: string): GitHubRepo {
  const trimmed = remoteUrl.trim();
  const match = /(?:github\.com[:/])([^/:\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(trimmed);
  if (!match) {
    throw new Error(`Could not parse GitHub owner/repo from origin remote URL: ${remoteUrl}`);
  }
  return { owner: match[1], repo: match[2] };
}

/** Calls `gh api` and parses its JSON body, failing clearly when GitHub cannot be reached. */
function ghApiJson<T>(endpoint: string, runGh: GhRunner): T {
  const result = runGh(["api", endpoint]);
  if (result.error) {
    throw new Error(`Could not run gh CLI to reach GitHub (${result.error.message}). Install and sign in with \`gh auth login\`.`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim().split("\n")[0] || `exit ${result.status ?? "null"}`;
    throw new Error(`GitHub API request failed (${endpoint}): ${detail}`);
  }
  try {
    return JSON.parse(result.stdout) as T;
  } catch (error) {
    throw new Error(`Invalid JSON from GitHub API (${endpoint}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/** Checks whether a CI job name belongs to one of the required groups (exact match or sharded prefix). */
function matchesGroup(jobName: string, group: string): boolean {
  return jobName === group || jobName.startsWith(`${group} (`);
}

/** Checks that a completed CI run's job list represents a full, non-skipped green run. */
function ciRunProblems(jobs: GitHubCiJob[]): string[] {
  const problems: string[] = [];
  if (jobs.length === 0) return ["run has no jobs"];
  for (const job of jobs) {
    if (job.status !== "completed" || job.conclusion !== "success") {
      problems.push(`job "${job.name}" is ${job.status}/${job.conclusion ?? "none"} (every job must pass; skipped jobs are refused)`);
    }
  }
  for (const group of REQUIRED_CI_GROUPS) {
    if (!jobs.some((job) => matchesGroup(job.name, group))) {
      problems.push(`missing required job "${group}"`);
    }
  }
  return problems;
}

interface WorkflowRunsPayload {
  workflow_runs?: Array<{
    id: number;
    html_url: string;
    head_sha: string;
    head_branch: string;
    status: string;
    conclusion: string | null;
    event?: string;
  }>;
}

interface JobsPayload {
  jobs?: GitHubCiJob[];
}

interface ArtifactsPayload {
  artifacts?: Array<{
    name: string;
    expired: boolean;
  }>;
}

/** Verifies that `commit` has a completed, full, non-skipped green `ci.yml` (`all-green`) run on `main`. */
export function verifyGitHubCiGreen(
  repo: GitHubRepo,
  commit: string,
  runGh: GhRunner = defaultGhRunner,
): VerifiedGitHubCi {
  const wanted = commit.trim().toLowerCase();
  const payload = ghApiJson<WorkflowRunsPayload>(
    `repos/${repo.owner}/${repo.repo}/actions/workflows/ci.yml/runs?branch=main&head_sha=${wanted}&per_page=20`,
    runGh,
  );
  const runs = (payload.workflow_runs ?? []).filter(
    (run) => run.head_sha?.toLowerCase() === wanted && run.head_branch === "main",
  );
  if (runs.length === 0) {
    throw new Error(`No GitHub CI run (ci.yml) found on main for commit ${wanted}. Wait for main CI to finish and pass.`);
  }
  const greenRuns = runs.filter((run) => run.status === "completed" && run.conclusion === "success");
  if (greenRuns.length === 0) {
    const latest = runs[0];
    throw new Error(
      `GitHub CI on main for ${wanted} is not green (latest run ${latest.id}: ${latest.status}/${latest.conclusion ?? "pending"} - ${latest.html_url}).`,
    );
  }

  let lastReason = "no green full run found";
  for (const run of greenRuns) {
    const jobsPayload = ghApiJson<JobsPayload>(
      `repos/${repo.owner}/${repo.repo}/actions/runs/${run.id}/jobs?per_page=100`,
      runGh,
    );
    const jobs = jobsPayload.jobs ?? [];
    const problems = ciRunProblems(jobs);
    if (problems.length === 0) {
      return {
        runId: run.id,
        runUrl: run.html_url,
        commit: wanted,
        jobs: jobs.map((job) => ({ name: job.name, conclusion: job.conclusion as string })),
      };
    }
    lastReason = `run ${run.id} (${run.html_url}): ${problems.join("; ")}`;
  }

  throw new Error(`GitHub CI on main for ${wanted} is not a full green run: ${lastReason}`);
}

/** Downloads the `mac-engine-arm64` artifact from a green `mac-engine.yml` run for `commit` into `destDir`. */
export function fetchGitHubMacEngine(
  repo: GitHubRepo,
  commit: string,
  destDir: string,
  runGh: GhRunner = defaultGhRunner,
): DownloadedGitHubEngine {
  const wanted = commit.trim().toLowerCase();
  const payload = ghApiJson<WorkflowRunsPayload>(
    `repos/${repo.owner}/${repo.repo}/actions/workflows/mac-engine.yml/runs?head_sha=${wanted}&per_page=20`,
    runGh,
  );
  const greenRuns = (payload.workflow_runs ?? []).filter(
    (run) => run.head_sha?.toLowerCase() === wanted && run.status === "completed" && run.conclusion === "success",
  );
  for (const run of greenRuns) {
    const artifacts = ghApiJson<ArtifactsPayload>(
      `repos/${repo.owner}/${repo.repo}/actions/runs/${run.id}/artifacts`,
      runGh,
    );
    const match = (artifacts.artifacts ?? []).find((a) => a.name === MAC_ENGINE_ARTIFACT && !a.expired);
    if (!match) continue;
    const resolved = path.resolve(destDir);
    fs.rmSync(resolved, { recursive: true, force: true });
    fs.mkdirSync(resolved, { recursive: true });
    const download = runGh([
      "run", "download", String(run.id),
      "--repo", `${repo.owner}/${repo.repo}`,
      "-n", MAC_ENGINE_ARTIFACT,
      "-D", resolved,
    ]);
    if (download.error || download.status !== 0) {
      const detail = download.error ? download.error.message : (download.stderr || download.stdout).trim() || `exit ${download.status ?? "null"}`;
      throw new Error(`Could not download ${MAC_ENGINE_ARTIFACT} from mac-engine.yml run ${run.id}: ${detail}`);
    }
    return { runId: run.id, runUrl: run.html_url, dir: resolved };
  }

  throw new Error(
    `No completed mac-engine.yml artifact (${MAC_ENGINE_ARTIFACT}) found for commit ${wanted}. ` +
    "Run `gh workflow run mac-engine.yml --ref main` on that commit, wait for it to finish, and retry (or pass `--engine-dir <dir>`).",
  );
}
