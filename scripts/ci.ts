/**
 * File Description: The one list of CI commands. A job is a named, ordered list of steps; GitHub
 * Actions, the local validation tool (.no-mistakes.yaml) and contributors all run `bun run ci`, so
 * a green run in one place means the same commands were green everywhere. Runs every step of a job
 * even after a failure (so one run reports every problem), prints a timing table and writes it to
 * the GitHub step summary when there is one.
 * The journeys job can run as one of N parallel shards (`--shard 2/3`): a deterministic plan from
 * scripts/ciJourneyShards.ts gives each shard a disjoint set of journey files, and exactly one shard the studio smoke step.
 * Every step has a bun form (the default) and an npm form; AIDEOS_TOOLCHAIN (scripts/toolchain.ts) picks which one runs.
 * Inputs and outputs: job names (static, unit, journeys, nightly; none means the PR set), flags (--bail, --list, --shard i/n for the journeys job) and AIDEOS_TOOLCHAIN -> exit code 0 when every step passed or was skipped, 1 otherwise.
 * Used by: bun run ci (`npx tsx scripts/ci.ts` on the npm path), .github/workflows/*.yml, .no-mistakes.yaml, scripts/ci.test.ts.
 */

import { environment } from "../backend/env";
import { REPO_ROOT as repositoryRoot } from "../backend/paths";

import { spawn } from "node:child_process";
import { spawnSyncBounded } from "../backend/proc";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findChromeBinary } from "../backend/scene/chromeBinary";
import { SMOKE_ITEM, UNIT_TESTS, UNIT_TEST_GLOBS, parseShardSpec, planJourneyShard, planUnitShard, type ShardPlan, type ShardSpec } from "./ciJourneyShards";
import { activeToolchain, pick, testCommand, withTestReport, type Toolchain } from "./toolchain";

const ROOT = repositoryRoot;
/** Pins rustfmt and clippy for a rustup cargo; a cargo installed another way ignores it and uses its own version. */
const rustLintEnv = { RUSTUP_TOOLCHAIN: fs.readFileSync(path.join(ROOT, "native/.rust-version"), "utf8").trim() };

/** One command of a job. `skip` returns a reason to leave the step out on this machine. */
export interface CiStep {
  name: string;
  /** Program and arguments, run from the repo root (or `cwd`) without a shell. */
  cmd: string[];
  /** Working directory relative to the repo root; the repo root when absent. */
  cwd?: string;
  /** Rewrites the command just before it runs (used to find the right ruff launcher). */
  resolve?: (cmd: string[]) => string[];
  /** Extra environment for this step only. */
  env?: Record<string, string | undefined>;
  /** Collects TODO cases from the journey runner and fails when any journey is unfinished. */
  todoCases?: boolean;
  /** A reason this step does not apply here (reported as skipped, never as a pass). */
  skip?: () => string | null;
  /** Makes this step the part of itself that one shard runs (only the unit and journeys jobs have sharded steps). */
  forShard?: (plan: ShardPlan) => CiStep;
  /** Consecutive steps sharing a parallelGroup run concurrently (buffered so output never interleaves), unless --bail is set. */
  parallelGroup?: string;
}

/** A named group of steps that runs as one GitHub job. */
export interface CiJob {
  id: string;
  title: string;
  steps: CiStep[];
  /** Plans one shard of the job; absent when the job cannot be split. */
  planShard?: (shard: ShardSpec) => ShardPlan;
}

/** The outcome of one step. */
export interface StepResult {
  job: string;
  step: string;
  status: "passed" | "failed" | "skipped";
  seconds: number;
  note?: string;
  todoNames?: string[];
  skippedNames?: string[];
}

/** The ruff release CI installs; the uvx fallback pins the same one so laptop and CI agree on formatting. */
export const RUFF_VERSION = "0.17.0";

/** The ShellCheck release CI installs, pinned so laptop and CI enforce the same shell rules. */
export const SHELLCHECK_VERSION = "0.12.0";

/** The actionlint release CI installs, pinned so laptop and CI enforce the same workflow rules. */
export const ACTIONLINT_VERSION = "1.7.12";

/** True when running under GitHub Actions (or any CI that sets CI=true). */
const inCi = (): boolean => environment.CI === "true" || environment.GITHUB_ACTIONS === "true";

/** Tests that may skip in CI: exact test name -> the reason. Every other skip there fails its step, because CI installs every tool a test needs. */
export const ALLOWED_CI_SKIPS: Readonly<Record<string, string>> = {
  "on a Mac the narration check starts Whisper with one OpenMP thread, so it does not crash": "checks a setting that only macOS uses; the CI runner is Linux",
};

/** The skipped tests that must fail a step: none on a laptop, in CI every one without a reason in the list. */
export function forbiddenSkips(names: string[], ci: boolean, allowed: Readonly<Record<string, string>> = ALLOWED_CI_SKIPS): string[] {
  return ci ? names.filter((name) => !allowed[name]?.trim()) : [];
}

/**
 * Finds a way to run ruff: an installed binary, `python3 -m ruff`, or `uvx ruff`. Returns the
 * command prefix, or null when none works.
 */
export function resolveRuff(probe: (cmd: string[]) => boolean = defaultProbe): string[] | null {
  const candidates = [["ruff"], ["python3", "-m", "ruff"], ["uvx", `ruff@${RUFF_VERSION}`]];
  return candidates.find((c) => probe([...c, "--version"])) ?? null;
}

/** Runs a command quietly and reports whether it exited 0. */
function defaultProbe(cmd: string[]): boolean {
  const r = spawnSyncBounded(cmd[0], cmd.slice(1), { stdio: "ignore", cwd: ROOT });
  return r.status === 0;
}

/** A ruff step; without ruff it is skipped on a laptop and a failure under CI, where it must exist. */
function ruffStep(name: string, args: string[]): CiStep {
  return {
    name,
    cmd: ["ruff", ...args],
    resolve: (cmd) => {
      const prefix = resolveRuff();
      return prefix ? [...prefix, ...cmd.slice(1)] : cmd;
    },
    skip: () => (resolveRuff() || inCi() ? null : "ruff is not installed (brew install ruff, or uv tool install ruff); CI always runs it"),
    parallelGroup: "static-checks",
  };
}

/** Finds shellcheck on PATH, or returns null when absent. */
export function resolveShellcheck(probe: (cmd: string[]) => boolean = defaultProbe): string[] | null {
  return probe(["shellcheck", "--version"]) ? ["shellcheck"] : null;
}

/** Finds actionlint on PATH, or returns null when absent. */
export function resolveActionlint(probe: (cmd: string[]) => boolean = defaultProbe): string[] | null {
  return probe(["actionlint", "-version"]) ? ["actionlint"] : null;
}

/** ShellCheck on the tracked shell entry points; skipped on a laptop when absent, never in CI. */
function shellcheckStep(): CiStep {
  return {
    name: "shellcheck (bin/aideos, scripts/install_aideos.sh)",
    cmd: ["shellcheck", "bin/aideos", "scripts/install_aideos.sh"],
    skip: () => (resolveShellcheck() || inCi() ? null : `shellcheck ${SHELLCHECK_VERSION} is not installed (brew install shellcheck); CI always runs it`),
    parallelGroup: "static-checks",
  };
}

/** actionlint on .github/workflows; skipped on a laptop when absent, never in CI. */
function actionlintStep(): CiStep {
  return {
    name: "actionlint (.github/workflows)",
    cmd: ["actionlint"],
    skip: () => (resolveActionlint() || inCi() ? null : `actionlint ${ACTIONLINT_VERSION} is not installed (brew install actionlint); CI always runs it`),
    parallelGroup: "static-checks",
  };
}

/** Reason to skip a step that needs a Rust toolchain: none under CI (the runner ships one and a missing cargo must fail), a hint on a laptop without it. */
const cargoMissing = (): string | null =>
  inCi() || spawnSyncBounded("cargo", ["--version"], { stdio: "ignore", cwd: ROOT }).status === 0
    ? null
    : "cargo is not installed (see https://rustup.rs); CI always runs it";

/** Makes a step run only in the shard that owns `item` (its own name unless given); every other shard reports it skipped. */
function oneShard(step: CiStep, item: string = step.name): CiStep {
  return {
    ...step,
    forShard: (plan) => (plan.steps.includes(item) ? step : { ...step, skip: () => `runs in another shard (this is ${plan.shard.index}/${plan.shard.total})` }),
  };
}

/** Makes a test step run only its shard's files; a shard with none is skipped, never widened (a bare test runner would run everything). */
function shardFiles(step: CiStep, toolchain: Toolchain): CiStep {
  return {
    ...step,
    forShard: (plan) => ({
      ...step,
      cmd: testCommand(toolchain, plan.files),
      skip: () => (plan.files.length ? null : `no test files are planned for shard ${plan.shard.index}/${plan.shard.total}`),
    }),
  };
}

/** Every job for one toolchain. Add a step here (both its bun and its npm form) and it runs in CI, in the local validation tool and for contributors. */
export function jobsFor(toolchain: Toolchain): CiJob[] {
  /** A step command in its npm form and its bun form; the active toolchain picks one. The npm forms never run a
   * package.json script that itself starts bun (those scripts are the bun default), so the npm path needs no bun. */
  const cmd = (npm: string[], bun: string[]): string[] => pick(toolchain, { npm, bun });

  /** Pays a fresh runner's slow first Chrome launch before any test bounds a launch; skipped on a laptop without Chrome, never under CI. */
  const warmChromeStep: CiStep = {
    name: "warm the system Chrome (first launch on a fresh runner)",
    cmd: cmd(["npx", "tsx", "scripts/warmChrome.ts"], ["bun", "scripts/warmChrome.ts"]),
    skip: () => (findChromeBinary() || inCi() ? null : "no Chrome installed; CI always runs it"),
  };

  const journeyTestsStep = shardFiles({
    name: "journey tests",
    cmd: testCommand(toolchain, ["backend/journeys/**/*.journey.ts"]),
    // The studio journeys (backend/journeys/j3_studio_edit.journey.ts) need Chrome: under CI a missing one fails, never skips.
    env: { npm_config_loglevel: "silent", ...(inCi() ? { AIDEOS_SMOKE_REQUIRED: "1" } : {}) },
    todoCases: true,
  }, toolchain);

  const studioSmokeStep = oneShard({
    name: SMOKE_ITEM,
    cmd: cmd(["npx", "tsx", "scripts/smoke_studio.ts"], ["bun", "scripts/smoke_studio.ts"]),
    env: inCi() ? { AIDEOS_SMOKE_REQUIRED: "1" } : {},
  });

  /** Regenerates the files the journey tests may have left changed (what the `presmoke:studio` pre-hook does), in the shard that runs the smoke. */
  const ensureGeneratedCmd = cmd(["npx", "tsx", "scripts/ensure_generated.ts"], ["bun", "scripts/ensure_generated.ts"]);
  const ensureGeneratedBeforeSmokeStep = oneShard({ name: "ensure generated files", cmd: ensureGeneratedCmd }, SMOKE_ITEM);

  /** The editor build and the front page build: npm scripts on the npm path; on the bun path their commands run on the Bun runtime in editor/ (no npm pre-hook). */
  const editorBuildSteps: CiStep[] = toolchain === "bun"
    ? [
        { name: "editor build (tsc -b)", cmd: ["bun", "x", "--bun", "--no-install", "tsc", "-b"], cwd: "editor" },
        { name: "editor build (vite build)", cmd: ["bun", "x", "--bun", "--no-install", "vite", "build"], cwd: "editor" },
        { name: "front page build", cmd: ["bun", "x", "--bun", "--no-install", "vite", "build", "--config", "vite.front.config.ts"], cwd: "editor" },
      ]
    : [
        { name: "editor build (tsc -b plus vite)", cmd: ["npm", "--prefix", "editor", "run", "build"] },
        { name: "front page build", cmd: ["npm", "--prefix", "editor", "run", "build:front"] },
      ];

  /** The unit job after its test files: each check runs whole, in one shard. */
  const unitChecks: CiStep[] = [
    {
      name: "native render IR and renderer (cargo test)",
      cmd: ["cargo", "test", "--locked", "--manifest-path", "native/Cargo.toml"],
      skip: cargoMissing,
    },
    {
      name: "validate hello-scene",
      cmd: cmd(["npm", "run", "validate", "--silent", "--", "examples/hello-scene/film.json"], ["bun", "scripts/validate_film.ts", "examples/hello-scene/film.json"]),
    },
    {
      name: "design:check fixtures",
      cmd: cmd(["npm", "run", "design:check", "--silent", "--", "--all"], ["bun", "backend/cli.ts", "design-check", "--all"]),
      env: { AIDEOS_VIDEOS_DIR: "test_fixtures/packages" },
    },
    {
      name: "eval:look (every committed look plan parses)",
      cmd: cmd(["npx", "tsx", "scripts/check_look_plans.ts"], ["bun", "scripts/check_look_plans.ts"]),
    },
  ];

  return [
    {
      id: "static",
      title: "Static checks: tracked sources, headers, wiring, eslint, type-checks, editor build, ruff, shellcheck, actionlint, knip",
      steps: [
        { name: "tracked sources", cmd: cmd(["npx", "tsx", "scripts/check_tracked_sources.ts"], ["bun", "scripts/check_tracked_sources.ts"]) },
        { name: "ensure generated files", cmd: ensureGeneratedCmd },
        { name: "file headers", cmd: cmd(["npx", "tsx", "scripts/check_headers.ts"], ["bun", "scripts/check_headers.ts"]), parallelGroup: "static-checks" },
        { name: "no import circles", cmd: cmd(["npx", "tsx", "scripts/check_import_circles.ts"], ["bun", "scripts/check_import_circles.ts"]), parallelGroup: "static-checks" },
        { name: "every test file is wired", cmd: cmd(["npx", "tsx", "scripts/check_tests_wired.ts"], ["bun", "scripts/check_tests_wired.ts"]), parallelGroup: "static-checks" },
        {
          name: "eslint (src, backend, scripts, editor, test_fixtures/stillTalking)",
          cmd: [
            ...cmd(["npx", "eslint"], ["bun", "x", "--bun", "--no-install", "eslint"]),
            "src", "backend", "scripts", "editor/src", "editor/front", "editor/vite.config.ts", "editor/vite.front.config.ts", "test_fixtures/stillTalking",
          ],
          parallelGroup: "static-checks",
        },
        { name: "tsc root (tracked source only)", cmd: cmd(["npx", "tsx", "scripts/typecheck_tracked.ts"], ["bun", "scripts/typecheck_tracked.ts"]), parallelGroup: "static-checks" },
        toolchain === "bun"
          ? { name: "oxlint editor", cmd: ["bun", "x", "--no-install", "oxlint"], cwd: "editor", parallelGroup: "static-checks" }
          : { name: "oxlint editor", cmd: ["npm", "--prefix", "editor", "run", "lint"], parallelGroup: "static-checks" },
        ruffStep("ruff check", ["check", "."]),
        ruffStep("ruff format --check", ["format", "--check", "."]),
        shellcheckStep(),
        actionlintStep(),
        { name: "knip (unused files, exports, dependencies)", cmd: cmd(["npx", "tsx", "scripts/check_knip.ts"], ["bun", "scripts/check_knip.ts"]), parallelGroup: "static-checks" },
        ...editorBuildSteps,
      ],
    },
    {
      id: "rust",
      title: "Rust checks: cargo fmt --check and cargo clippy",
      steps: [
        {
          name: "native rustfmt (cargo fmt --check)",
          cmd: ["cargo", "fmt", "--manifest-path", "native/Cargo.toml", "--check"],
          env: rustLintEnv,
          skip: cargoMissing,
        },
        {
          name: "native clippy (cargo clippy --locked --all-targets -- -D warnings)",
          cmd: ["cargo", "clippy", "--locked", "--manifest-path", "native/Cargo.toml", "--all-targets", "--", "-D", "warnings"],
          env: rustLintEnv,
          skip: cargoMissing,
        },
      ],
    },
    {
      id: "unit",
      title: "Unit and feature tests, fixture design checks, evals",
      planShard: (shard) => planUnitShard(shard, ROOT, unitChecks.map((step) => step.name)),
      steps: [
        warmChromeStep,
        shardFiles({ name: UNIT_TESTS, cmd: testCommand(toolchain, UNIT_TEST_GLOBS), todoCases: true }, toolchain),
        ...unitChecks.map((step) => oneShard(step)),
      ],
    },
    {
      id: "journeys",
      title: "Headless user journeys: stage checks, real pipeline, real render, real studio",
      planShard: (shard) => planJourneyShard(shard, ROOT),
      steps: [
        warmChromeStep,
        journeyTestsStep,
        ensureGeneratedBeforeSmokeStep,
        studioSmokeStep,
      ],
    },
    {
      id: "nightly",
      title: "Nightly: longer render with time, memory, temp disk and output-size budgets",
      steps: [{ name: "render budget", cmd: cmd(["npx", "tsx", "scripts/nightly_budget.ts"], ["bun", "scripts/nightly_budget.ts"]) }],
    },
  ];
}

/** The toolchain this process runs CI with (AIDEOS_TOOLCHAIN; bun when unset). */
export const TOOLCHAIN: Toolchain = activeToolchain(environment);

/** Every job, for the active toolchain. */
export const JOBS: CiJob[] = jobsFor(TOOLCHAIN);

/** The jobs `bun run ci` runs when none is named: everything a pull request runs. */
export const PR_JOBS = ["static", "rust", "unit", "journeys"];

/** Resolves the bare program name `bun` to this runner's own Bun binary when it is not on PATH (Bun lifecycle scripts); other programs pass through. */
function resolveProgram(program: string): string {
  if (program !== "bun") return program;
  if (process.versions.bun) return process.execPath;
  const launcher = environment.npm_execpath;
  return launcher && path.basename(launcher).replace(/\.exe$/i, "") === "bun" ? launcher : program;
}

/** Runs one step to completion, streaming (or buffering when running in parallel) its output, and returns its result. */
export function runStep(
  job: CiJob,
  step: CiStep,
  options: { bufferOutput?: boolean } = {},
): Promise<StepResult & { bufferedOutput?: string }> {
  const reason = step.skip?.() ?? null;
  if (reason) return Promise.resolve({ job: job.id, step: step.name, status: "skipped", seconds: 0, note: reason });
  const started = Date.now();
  return new Promise((resolve) => {
    const cmd = step.resolve ? step.resolve(step.cmd) : step.cmd;
    let todoNames: string[] = [];
    let skippedNames: string[] = [];
    const chunks: string[] = [];
    const bufferOutput = Boolean(options.bufferOutput);
    const reportDir = step.todoCases ? fs.mkdtempSync(path.join(ROOT, ".ci-todo-report-")) : null;
    const reportPath = reportDir ? path.join(reportDir, "todos.json") : null;
    const runCmd = reportPath ? withTestReport(cmd, reportPath) : cmd;
    const child = spawn(resolveProgram(runCmd[0]), runCmd.slice(1), {
      cwd: step.cwd ? path.join(ROOT, step.cwd) : ROOT,
      stdio: bufferOutput ? ["ignore", "pipe", "pipe"] : step.todoCases ? ["inherit", "pipe", "inherit"] : "inherit",
      env: { ...environment, ...step.env },
    });
    if (bufferOutput) {
      child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
      child.stderr?.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    } else if (step.todoCases) {
      child.stdout?.on("data", (chunk: Buffer) => {
        process.stdout.write(chunk);
      });
    }
    // Removes the temporary journey TODO report directory if it exists.
    const cleanup = () => {
      if (reportDir) {
        try {
          fs.rmSync(reportDir, { recursive: true, force: true });
        } catch (error) {
          console.warn("Could not remove the journey report directory", reportDir, error);
        }
      }
    };
    if (reportDir) process.once("exit", cleanup);
    const done = (status: StepResult["status"], note?: string) => {
      if (reportDir) process.removeListener("exit", cleanup);
      cleanup();
      resolve({
        job: job.id,
        step: step.name,
        status,
        seconds: (Date.now() - started) / 1000,
        note,
        ...(todoNames.length ? { todoNames } : {}),
        ...(skippedNames.length ? { skippedNames } : {}),
        ...(bufferOutput ? { bufferedOutput: chunks.join("") } : {}),
      });
    };
    child.on("error", (err) => done("failed", err.message));
    child.on("close", (code) => {
      if (reportPath && reportDir) {
        try {
          const raw = JSON.parse(fs.readFileSync(reportPath, "utf8"));
          if (raw && typeof raw === "object") {
            todoNames = (raw.todos ?? []) as string[];
            skippedNames = (raw.skipped ?? []) as string[];
          }
        } catch (err) {
          return done("failed", `could not read structured TODO report: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (code !== 0) return done("failed", `exit ${code}`);
      if (todoNames.length) return done("failed", `${todoNames.length} unfinished journey cases; replace todos with enforced tests`);
      const forbidden = forbiddenSkips(skippedNames, inCi());
      if (forbidden.length) return done("failed", `${forbidden.length} test(s) skipped in CI without a reason in ALLOWED_CI_SKIPS (scripts/ci.ts), usually a missing tool: ${forbidden.join(", ")}`);
      return done("passed");
    });
  });
}

/** Formats results as a markdown table (the GitHub step summary and the terminal summary). */
export function summaryTable(results: StepResult[]): string {
  const rows = results.map((r) => {
    const gaps = r.job === "journeys" && r.step === "journey tests" ? `KNOWN GAPS (todo): ${r.todoNames?.length ?? 0}: ${r.todoNames?.join(", ") || "none"}` : "";
    const j1Scope = r.job === "journeys" && r.step === "journey tests" ? "J1-END-TO-END-REVIEW: PR rendering is a contact-frame excerpt; full-film budgets run nightly; measured review and captain watch are separate." : "";
    const skips = r.skippedNames?.length ? `NOT COVERED (skipped): ${r.skippedNames.length}: ${r.skippedNames.join(", ")}` : "";
    return `| ${r.job} | ${r.step} | ${r.status} | ${r.seconds.toFixed(1)}s | ${[r.note, gaps, j1Scope, skips].filter(Boolean).join("; ")} |`;
  });
  return ["| job | step | status | time | note |", "| --- | --- | --- | --- | --- |", ...rows].join("\n");
}

/** One sentence per step that had skipped tests, for the warning annotation and the job summary. */
export function notCoveredNotices(results: StepResult[]): string[] {
  return results
    .filter((r) => r.skippedNames && r.skippedNames.length > 0)
    .map((r) => `${r.job} / ${r.step} has ${r.skippedNames!.length} test(s) NOT COVERED: ${r.skippedNames!.join(", ")}`);
}

/** Formats todo journey cases for the console, GitHub warning annotation and job summary. */
export function knownGapNotices(results: StepResult[]): string[] {
  return results.flatMap((r) => r.job === "journeys" && r.step === "journey tests" ? [
    `KNOWN GAPS (todo): ${r.todoNames?.length ?? 0}: ${r.todoNames?.join(", ") || "none"}; J1-END-TO-END-REVIEW: PR rendering is a contact-frame excerpt; full-film budgets run nightly; measured review and captain watch are separate.`,
  ] : []);
}

/** Prints a group header that GitHub Actions folds, and a plain banner elsewhere. */
function banner(text: string, open: boolean): void {
  if (environment.GITHUB_ACTIONS === "true") console.log(open ? `::group::${text}` : "::endgroup::");
  else if (open) console.log(`\n=== ${text}`);
}

/** One line per file and step of a shard plan, for the console and the job summary, so a reader can see what this shard ran. */
export function describeShardPlan(job: string, plan: ShardPlan): string {
  const { index, total } = plan.shard;
  return [
    `${job} shard ${index}/${total}: ${plan.files.length} test file(s), ${plan.steps.length} other step(s), planned ${Math.round(plan.plannedSeconds)} s`,
    ...[...plan.files, ...plan.steps].map((name) => `  - ${name}`),
  ].join("\n");
}

/** Runs a batch of independent steps concurrently with bounded worker count, preserving original step order. */
export async function runParallelBatch(job: CiJob, steps: CiStep[], maxConcurrency: number = Math.max(1, Math.min(4, os.cpus().length))): Promise<StepResult[]> {
  const results: Array<StepResult & { bufferedOutput?: string }> = new Array(steps.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(maxConcurrency, steps.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < steps.length) {
        const index = nextIndex++;
        const step = steps[index];
        const result = await runStep(job, step, { bufferOutput: true });
        results[index] = result;
        banner(`${job.id}: ${step.name}`, true);
        if (result.bufferedOutput) process.stdout.write(result.bufferedOutput);
        banner("", false);
        console.log(`[ci] ${job.id} / ${step.name}: ${result.status}${result.note ? ` (${result.note})` : ""} in ${result.seconds.toFixed(1)}s`);
      }
    }),
  );
  return results.map((entry) => {
    const rest: StepResult = {
      job: entry.job,
      step: entry.step,
      status: entry.status,
      seconds: entry.seconds,
      ...(entry.note !== undefined ? { note: entry.note } : {}),
      ...(entry.todoNames ? { todoNames: entry.todoNames } : {}),
      ...(entry.skippedNames ? { skippedNames: entry.skippedNames } : {}),
    };
    return rest;
  });
}

/** Runs the named jobs in order and returns every step result. `bail` stops at the first failure; `shard` runs one shard of a job that can be split. */
export async function runJobs(ids: string[], options: { bail?: boolean; shard?: ShardSpec } = {}): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for (const id of ids) {
    const job = JOBS.find((j) => j.id === id);
    if (!job) throw new Error(`unknown job "${id}"; valid jobs: ${JOBS.map((j) => j.id).join(", ")}`);
    let plan: ShardPlan | null = null;
    if (options.shard) {
      if (!job.planShard) throw new Error(`job "${id}" cannot be sharded; --shard applies to the unit and journeys jobs only`);
      plan = job.planShard(options.shard);
      console.log(`[ci] ${describeShardPlan(id, plan)}`);
    }
    for (let i = 0; i < job.steps.length; i++) {
      const step = job.steps[i];
      const runnable = plan && step.forShard ? step.forShard(plan) : step;
      if (!options.bail && runnable.parallelGroup) {
        const group = runnable.parallelGroup;
        const batch: CiStep[] = [runnable];
        while (i + 1 < job.steps.length) {
          const nextStep = job.steps[i + 1];
          const nextRunnable = plan && nextStep.forShard ? nextStep.forShard(plan) : nextStep;
          if (nextRunnable.parallelGroup !== group) break;
          batch.push(nextRunnable);
          i++;
        }
        if (batch.length > 1) {
          results.push(...(await runParallelBatch(job, batch)));
          continue;
        }
      }
      banner(`${job.id}: ${step.name}`, true);
      const result = await runStep(job, runnable);
      banner("", false);
      results.push(result);
      console.log(`[ci] ${job.id} / ${step.name}: ${result.status}${result.note ? ` (${result.note})` : ""} in ${result.seconds.toFixed(1)}s`);
      if (result.status === "failed" && options.bail) return results;
    }
  }
  return results;
}

/** Splits command-line arguments into job names, flags and the value of `--shard` (either `--shard 2/3` or `--shard=2/3`). */
export function parseArgs(args: string[]): { named: string[]; bail: boolean; list: boolean; shard?: ShardSpec } {
  const named: string[] = [];
  let shardValue: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--shard") {
      shardValue = args[++i];
      if (shardValue === undefined) throw new Error('--shard needs a value such as "2/3"');
    } else if (arg.startsWith("--shard=")) shardValue = arg.slice("--shard=".length);
    else if (!arg.startsWith("--")) named.push(arg);
  }
  const shard = shardValue === undefined ? undefined : parseShardSpec(shardValue);
  if (shard && named.length === 0) throw new Error("--shard needs a job name, for example: bun run ci journeys --shard 1/3");
  return { named, bail: args.includes("--bail"), list: args.includes("--list"), shard };
}

/** Entry point: parse arguments, run, print the table, set the exit code. */
async function main(): Promise<void> {
  const { named, bail, list, shard } = parseArgs(process.argv.slice(2));
  if (list) {
    for (const job of JOBS) {
      console.log(`${job.id}: ${job.title}`);
      for (const step of job.steps) console.log(`  - ${step.name}: ${step.cmd.join(" ")}`);
    }
    return;
  }
  const results = await runJobs(named.length ? named : PR_JOBS, { bail, shard });
  const table = summaryTable(results);
  console.log(`\n${table}\n`);
  if (environment.GITHUB_STEP_SUMMARY) {
    const heading = shard ? `**${named.join(", ")} shard ${shard.index}/${shard.total}**\n\n` : "";
    fs.appendFileSync(environment.GITHUB_STEP_SUMMARY, `${heading}${table}\n`);
  }
  // Skipped tests are never a pass line: a warning annotation, a note in the job summary, exit code still 0.
  for (const text of notCoveredNotices(results)) {
    if (environment.GITHUB_ACTIONS === "true") console.log(`::warning title=NOT COVERED::${text}`);
    else console.warn(`[ci] WARNING ${text}`);
    if (environment.GITHUB_STEP_SUMMARY) fs.appendFileSync(environment.GITHUB_STEP_SUMMARY, `> **NOT COVERED** - ${text}\n`);
  }
  for (const text of knownGapNotices(results)) {
    if (environment.GITHUB_ACTIONS === "true") console.log(`::warning title=KNOWN GAPS::${text}`);
    else console.warn(`[ci] WARNING ${text}`);
    if (environment.GITHUB_STEP_SUMMARY) fs.appendFileSync(environment.GITHUB_STEP_SUMMARY, `> **${text}**\n`);
  }
  const failed = results.filter((r) => r.status === "failed");
  if (failed.length) {
    console.error(`[ci] ${failed.length} step(s) failed: ${failed.map((r) => `${r.job}/${r.step}`).join(", ")}`);
    process.exitCode = 1;
  }
}

if (typeof require !== "undefined" && require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
