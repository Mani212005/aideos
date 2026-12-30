/**
 * File Description: Tests that the CI job table, package.json scripts and GitHub workflows agree, so a workflow can never call a job or script that does not exist.
 * Inputs and outputs: scripts/ci.ts JOBS, package.json, .github/workflows/*.yml -> assertions about the single source of CI commands.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import YAML from "yaml";
import { ACTIONLINT_VERSION, JOBS, PR_JOBS, RUFF_VERSION, SHELLCHECK_VERSION, TOOLCHAIN, forbiddenSkips, jobsFor, knownGapNotices, notCoveredNotices, resolveRuff, runJobs, runParallelBatch, runStep, summaryTable } from "./ci";
import { testCommand, withTapReporter } from "./toolchain";

const ROOT = path.resolve(__dirname, "..");
const scripts = (JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
const workflowDir = path.join(ROOT, ".github/workflows");
const workflows = fs.existsSync(workflowDir) ? fs.readdirSync(workflowDir).filter((f) => f.endsWith(".yml")) : [];

interface WorkflowStep {
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  "continue-on-error"?: boolean;
  "timeout-minutes"?: number;
}

interface WorkflowJob {
  name?: string;
  "runs-on"?: string;
  permissions?: unknown;
  "continue-on-error"?: boolean;
  "timeout-minutes"?: number;
  if?: string;
  needs?: string[] | string;
  outputs?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface WorkflowDocument {
  name?: string;
  on?: string[] | Record<string, unknown>;
  env?: Record<string, unknown>;
  permissions?: unknown;
  jobs?: Record<string, WorkflowJob>;
}

/** Returns whether a workflow permission map grants any write capability. */
function hasWritePermission(permissions: unknown): boolean {
  if (!permissions || typeof permissions !== "object") return permissions === "write-all";
  return Object.values(permissions).some((permission) => permission === "write");
}

/** Extracts job IDs from a step's run command string when it invokes bun scripts/ci.ts (or npx tsx scripts/ci.ts on the npm path). */
function extractCiJobIds(cmd: string): string[] {
  const ids: string[] = [];
  for (const line of cmd.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(?:bun scripts\/ci\.ts|npx tsx scripts\/ci\.ts)(?:\s+([^\n|&]+))?/);
    if (match) {
      // `--shard <i>/<n>` (the value may hold `${{ ... }}` expressions with spaces) is not a job name.
      const args = (match[1] ?? "").trim().replace(/--shard\s+(?:\$\{\{.*?\}\}|[^\s$])+/g, "").split(/\s+/).filter((a) => a && !a.startsWith("-"));
      ids.push(...args);
    }
  }
  return ids;
}

// npx tsx steps (the npm form of the bun steps) are checked for file existence too.
test("every npm script a job runs exists in package.json, and every file a bun step runs exists", () => {
  for (const job of jobsFor("bun")) {
    for (const step of job.steps) {
      if (step.cmd[0] !== "bun" || step.cmd[1] === "x") continue;
      assert.ok(fs.existsSync(path.join(ROOT, step.cmd[1])), `${job.id} / ${step.name} runs "bun ${step.cmd[1]}", which does not exist`);
    }
  }
  for (const job of jobsFor("npm")) {
    for (const step of job.steps) {
      if (step.cmd[0] === "npx" && step.cmd[1] === "tsx") {
        assert.ok(fs.existsSync(path.join(ROOT, step.cmd[2])), `${job.id} / ${step.name} runs "npx tsx ${step.cmd[2]}", which does not exist`);
        continue;
      }
      if (step.cmd[0] !== "npm") continue;
      const prefixed = step.cmd[1] === "--prefix";
      if (prefixed) continue;
      const name = step.cmd[1] === "run" ? step.cmd[2] : step.cmd[1];
      assert.ok(scripts[name], `${job.id} / ${step.name} runs "npm ${name}", which package.json does not define`);
    }
  }
});

test("the pull request set only names real jobs and nightly stays out of it", () => {
  for (const id of PR_JOBS) assert.ok(JOBS.some((j) => j.id === id), `PR_JOBS names unknown job ${id}`);
  assert.ok(!PR_JOBS.includes("nightly"));
});

// The npm form of the CI entry point is now `npx tsx scripts/ci.ts <job>`; the bun form `bun scripts/ci.ts <job>` is accepted too.
test("every workflow runs CI through `npm run ci -- <job>` with known jobs only", () => {
  assert.ok(workflows.length > 0, "expected at least one workflow under .github/workflows");
  const known = new Set(JOBS.map((j) => j.id));
  for (const file of workflows) {
    const doc = YAML.parse(fs.readFileSync(path.join(workflowDir, file), "utf8")) as WorkflowDocument;
    for (const [jobKey, job] of Object.entries(doc.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (!step.run) continue;
        for (const id of extractCiJobIds(step.run)) {
          assert.ok(known.has(id), `${file} job ${jobKey} runs unknown ci job "${id}"`);
        }
      }
    }
  }
});

test("each job is run by at least one workflow, so nothing in the table is dead", () => {
  const invoked = new Set<string>();
  for (const file of workflows) {
    const doc = YAML.parse(fs.readFileSync(path.join(workflowDir, file), "utf8")) as WorkflowDocument;
    for (const job of Object.values(doc.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (!step.run) continue;
        for (const id of extractCiJobIds(step.run)) invoked.add(id);
      }
    }
  }
  for (const job of JOBS) assert.ok(invoked.has(job.id), `no workflow runs job ${job.id}`);
});

// Only the hand-started Mac engine build needs another image: it makes the binaries for Apple silicon Macs.
const RUNNER_IMAGE: Record<string, string> = { "mac-engine.yml": "macos-26" };

test("workflows are least-privilege and pin a runner image", () => {
  for (const file of workflows) {
    const doc = YAML.parse(fs.readFileSync(path.join(workflowDir, file), "utf8")) as WorkflowDocument;
    assert.ok(doc.permissions, `${file} must declare top-level permissions`);
    const image = RUNNER_IMAGE[file] ?? "ubuntu-24.04";
    for (const [jobKey, job] of Object.entries(doc.jobs ?? {})) {
      assert.equal(job["runs-on"], image, `${file} job ${jobKey} must pin ${image}`);
      assert.ok(!job["continue-on-error"], `${file} job ${jobKey} must not set continue-on-error`);
      for (const step of job.steps ?? []) {
        assert.ok(!step["continue-on-error"], `${file} job ${jobKey} step "${step.name ?? "unnamed"}" must not set continue-on-error`);
      }
    }
  }
});

test("workflows keep write access away from PR code", () => {
  assert.equal(hasWritePermission("write-all"), true);
  assert.equal(hasWritePermission("read-all"), false);
  assert.equal(hasWritePermission({ contents: "write" }), true);

  for (const file of workflows) {
    const doc = YAML.parse(fs.readFileSync(path.join(workflowDir, file), "utf8")) as WorkflowDocument;
    const onPullRequest = Object.prototype.hasOwnProperty.call(doc.on ?? {}, "pull_request");
    for (const [jobKey, job] of Object.entries(doc.jobs ?? {})) {
      const canWrite = hasWritePermission(job.permissions ?? doc.permissions);
      if (onPullRequest) assert.ok(!canWrite, `${file} job ${jobKey} has write access on a pull_request workflow`);
      if (!canWrite) continue;
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith("actions/checkout@")) {
          const checkoutRef = String(step.with?.ref ?? "");
          assert.doesNotMatch(checkoutRef, /github\.event\.pull_request\.(?:head|head\.ref)/, `${file} job ${jobKey} checks out a PR head with write access`);
          assert.doesNotMatch(String(doc.env?.BRANCH ?? ""), /github\.event\.pull_request\.head\.ref/, `${file} job ${jobKey} resolves checkout through a PR head branch`);
        }
      }
    }
  }
});

test("ci.yml changes job is pinned by full SHA, has no if condition, and all-green requires changes", () => {
  const ci = YAML.parse(fs.readFileSync(path.join(workflowDir, "ci.yml"), "utf8")) as WorkflowDocument;
  const changes = ci.jobs?.changes;
  assert.ok(changes, "ci.yml must have a changes job");
  assert.equal(changes.if, undefined, "changes job must have no if: condition");
  assert.equal(changes["timeout-minutes"], 5, "changes job must have timeout-minutes: 5");
  assert.equal(changes["runs-on"], "ubuntu-24.04", "changes job must pin ubuntu-24.04");

  const checkoutStep = changes.steps?.find((s) => s.uses?.startsWith("actions/checkout@"));
  assert.ok(checkoutStep, "changes job must have an actions/checkout step");
  assert.match(
    checkoutStep.uses!,
    /^actions\/checkout@[0-9a-f]{40}/,
    "actions/checkout in changes job must be pinned by full commit SHA",
  );
  assert.equal(checkoutStep.with?.["fetch-depth"], 0, "changes checkout must specify fetch-depth: 0");

  const allGreen = ci.jobs?.["all-green"];
  assert.ok(allGreen, "ci.yml must have an all-green job");
  assert.equal(allGreen.if, "always()", "all-green must have if: always()");
  assert.deepEqual(
    allGreen.needs,
    ["changes", "static", "rust", "unit", "lavapipe", "journeys"],
    "all-green must need changes, static, rust, unit, lavapipe and journeys",
  );
  const requireStep = allGreen.steps?.find((s) => s.name === "Require every job to have passed");
  assert.ok(requireStep?.run, "all-green must have step to require every job");
});

test("only the four expensive jobs share the docs-only condition", () => {
  const ci = YAML.parse(fs.readFileSync(path.join(workflowDir, "ci.yml"), "utf8")) as WorkflowDocument;
  const jobs = ci.jobs!;
  assert.equal(jobs.changes.outputs?.docs_only, "${{ steps.classify.outputs.journeys == 'false' }}");
  assert.equal(jobs.static.if, undefined);
  assert.equal(jobs.static.needs, undefined);
  for (const id of ["rust", "unit", "lavapipe", "journeys"]) {
    assert.equal(jobs[id].needs, "changes", id);
    assert.equal(jobs[id].if, "${{ !cancelled() && (needs.changes.result != 'success' || needs.changes.outputs.docs_only != 'true') }}", id);
  }
});

test("all-green accepts skipped tests only for a successful docs-only classification", () => {
  const ci = YAML.parse(fs.readFileSync(path.join(workflowDir, "ci.yml"), "utf8")) as WorkflowDocument;
  const step = ci.jobs?.["all-green"]?.steps?.find((s) => s.name === "Require every job to have passed");
  assert.ok(step?.run, "all-green must have the require step");
  const exitCode = (env: Record<string, string>): number | null =>
    spawnSync("bash", ["-e", "-c", step.run!], {
      env: { PATH: process.env.PATH ?? "", ...env },
      encoding: "utf8",
    }).status;
  assert.equal(step.env?.DOCS_ONLY, "${{ needs.changes.outputs.docs_only }}");
  const green = { CHANGES: "success", STATIC: "success", RUST: "success", UNIT: "success", LAVAPIPE: "success", JOURNEYS: "success", DOCS_ONLY: "false" };
  assert.equal(exitCode(green), 0, "every job green passes");
  const docs = { ...green, DOCS_ONLY: "true", RUST: "skipped", UNIT: "skipped", LAVAPIPE: "skipped", JOURNEYS: "skipped" };
  assert.equal(exitCode(docs), 0, "all four jobs may skip together for docs");
  assert.notEqual(exitCode({ ...green, CHANGES: "failure", JOURNEYS: "skipped", DOCS_ONLY: "" }), 0, "a failed changes job fails");
  for (const job of ["CHANGES", "STATIC", "RUST", "UNIT", "LAVAPIPE", "JOURNEYS"]) {
    assert.notEqual(exitCode({ ...green, [job]: "skipped" }), 0, `${job} required for code`);
    assert.notEqual(exitCode({ ...green, [job]: "skipped", DOCS_ONLY: "" }), 0, `${job} required without a decision`);
    const required = job === "CHANGES" || job === "STATIC";
    assert.equal(exitCode({ ...green, [job]: "skipped", DOCS_ONLY: "true" }), required ? 1 : 0, `${job} docs skip rule`);
    for (const status of ["failure", "cancelled"]) {
      assert.notEqual(exitCode({ ...green, [job]: status }), 0, `${job} ${status} fails for code`);
      assert.notEqual(exitCode({ ...docs, [job]: status }), 0, `${job} ${status} fails for docs`);
    }
  }
});

test("every apt install in the workflows goes through the setup-apt action, which retries with timeouts", () => {
  const actionPath = path.join(workflowDir, "..", "actions", "setup-apt", "action.yml");
  const action = YAML.parse(fs.readFileSync(actionPath, "utf8")) as { runs?: { steps?: WorkflowStep[] } };
  const script = action.runs?.steps?.map((step) => step.run ?? "").join("\n") ?? "";
  assert.ok(script.includes("apt-get"), "the setup-apt action must run apt-get");

  // The retry recipe lives in the action alone: no workflow may call apt-get inline and drift from it.
  const aptSteps: { file: string; job: string; step: WorkflowStep }[] = [];
  for (const file of ["ci.yml", "nightly.yml"]) {
    const workflow = YAML.parse(fs.readFileSync(path.join(workflowDir, file), "utf8")) as WorkflowDocument;
    for (const [jobKey, job] of Object.entries(workflow.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        assert.ok(!step.run?.includes("apt-get"), `${file} ${jobKey} step "${step.name}" must use ./.github/actions/setup-apt, not call apt-get inline`);
        if (step.uses === "./.github/actions/setup-apt") aptSteps.push({ file, job: jobKey, step });
      }
    }
  }
  assert.ok(aptSteps.filter((s) => s.file === "ci.yml").length >= 2, "expected at least 2 setup-apt steps in ci.yml (unit, journeys)");

  for (const { file, job, step } of aptSteps) {
    assert.ok(step["timeout-minutes"], `${file} ${job} step "${step.name}" must have its own timeout-minutes`);
    assert.ok(step["timeout-minutes"] <= 10, `${file} ${job} step "${step.name}" timeout-minutes should be at most 10`);
  }

  assert.match(script, /for\s+\w+\s+in\s+1\s+2\s+3/, "the setup-apt action must have 3 retry attempts");
  assert.match(script, /Acquire::Retries=3/, "the setup-apt action must pass -o Acquire::Retries=3");
  const commandTimeouts = Array.from(script.matchAll(/\btimeout\s+(\d+)/g), (m) => Number(m[1]));
  assert.ok(commandTimeouts.length > 0, "the setup-apt action must define per-command timeouts");
  const attempts = script.match(/for\s+\w+\s+in\s+([\d\s]+)/)?.[1].trim().split(/\s+/).length ?? 3;
  const backoffMatch = script.match(/(?:attempt\s*\*\s*(\d+)|(\d+)\s*\*\s*attempt)/);
  let maxBackoffSleep = 0;
  assert.ok(backoffMatch, "the setup-apt action must back off longer after each attempt");
  const multiplier = Number(backoffMatch[1] ?? backoffMatch[2]);
  for (let attempt = 1; attempt < attempts; attempt++) {
    maxBackoffSleep += attempt * multiplier;
  }
  const sumCommandTimeouts = commandTimeouts.reduce((sum, t) => sum + t, 0);
  // The tightest step timeout among the callers is the budget the worst case has to fit in.
  const budgetSeconds = Math.min(...aptSteps.map(({ step }) => step["timeout-minutes"] ?? 0)) * 60;
  assert.ok(
    attempts * sumCommandTimeouts + maxBackoffSleep < budgetSeconds,
    "worst-case apt retry duration must fit strictly inside the timeout-minutes budget of every caller",
  );
  assert.match(script, /Acquire::http::Timeout/);
  assert.match(script, /Acquire::https::Timeout/);
});

test("main-red-alert workflow satisfies least privilege, triggers only on workflow_run, has no secrets, and uses no third-party actions", () => {
  const alertPath = path.join(workflowDir, "main-red-alert.yml");
  assert.ok(fs.existsSync(alertPath), "main-red-alert.yml must exist under .github/workflows");
  const raw = fs.readFileSync(alertPath, "utf8");
  assert.doesNotMatch(raw, /secrets\./, "main-red-alert.yml must not reference any secrets");

  const doc = YAML.parse(raw) as WorkflowDocument;
  const triggers = Object.keys(doc.on ?? {});
  assert.deepEqual(triggers, ["workflow_run"], "main-red-alert.yml must only trigger on workflow_run");

  const workflowRun = (doc.on as Record<string, unknown>).workflow_run as {
    workflows?: string[];
    branches?: string[];
    types?: string[];
  };
  assert.deepEqual(workflowRun.workflows, ["CI"], "main-red-alert.yml must monitor CI workflow");
  assert.deepEqual(workflowRun.branches, ["main"], "main-red-alert.yml must monitor main branch only");
  assert.deepEqual(workflowRun.types, ["completed"], "main-red-alert.yml must trigger on completed runs only");

  assert.deepEqual(
    doc.permissions,
    { contents: "read", issues: "write" },
    "main-red-alert.yml must declare minimal permissions (contents: read, issues: write)",
  );

  for (const [jobKey, job] of Object.entries(doc.jobs ?? {})) {
    assert.equal(job["runs-on"], "ubuntu-24.04", `${jobKey} must pin ubuntu-24.04`);
    for (const step of job.steps ?? []) {
      if (step.uses) {
        assert.match(step.uses, /^actions\//, `${jobKey} step "${step.name}" must not use third-party actions`);
      }
    }
  }
});

test("W10 main-red-alert resolve job closes the open alert issue only when the green commit is main HEAD", () => {
  const alertPath = path.join(workflowDir, "main-red-alert.yml");
  const doc = YAML.parse(fs.readFileSync(alertPath, "utf8")) as WorkflowDocument;
  const resolveStep = doc.jobs?.resolve?.steps?.find((s) => s.run?.includes("gh issue close"));
  assert.ok(resolveStep?.run, "main-red-alert.yml must define a resolve job that closes issues");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-resolve-"));
  try {
    const binDir = path.join(dir, "bin");
    fs.mkdirSync(binDir);
    const issuesFile = path.join(dir, "issues.json");
    const logFile = path.join(dir, "gh.log");
    fs.writeFileSync(
      issuesFile,
      JSON.stringify([
        { number: 143, title: "CI: main branch failure" },
        { number: 7, title: "Unrelated issue" },
      ]),
    );
    const stub = [
      "#!/bin/bash",
      'if [ "$1" = "api" ]; then echo "$STUB_MAIN_HEAD"; exit 0; fi',
      'if [ "$1" = "issue" ] && [ "$2" = "list" ]; then',
      '  while [ $# -gt 0 ]; do if [ "$1" = "--jq" ]; then FILTER="$2"; fi; shift; done',
      '  jq -r "$FILTER" "$STUB_ISSUES"; exit 0',
      "fi",
      'if [ "$1" = "issue" ] && [ "$2" = "close" ]; then echo "close $3" >> "$STUB_LOG"; exit 0; fi',
      "exit 1",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(binDir, "gh"), stub, { mode: 0o755 });

    const run = (commitSha: string, mainHead: string) => {
      fs.rmSync(logFile, { force: true });
      const result = spawnSync("bash", ["-e", "-c", resolveStep.run!], {
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
          REPO: "owner/repo",
          RUN_URL: "https://example.test/run/1",
          COMMIT_SHA: commitSha,
          STUB_MAIN_HEAD: mainHead,
          STUB_ISSUES: issuesFile,
          STUB_LOG: logFile,
        },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      return fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n") : [];
    };

    assert.deepEqual(run("abc123", "abc123"), ["close 143"]);
    assert.deepEqual(run("abc123", "def456"), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStep reports failed, passed and skipped honestly, and runJobs rejects an unknown job", async () => {
  await assert.rejects(runJobs(["no-such-job"]), /unknown job "no-such-job"/);
  const job = { id: "t", title: "t", steps: [] };
  assert.equal((await runStep(job, { name: "ok", cmd: ["node", "-e", "process.exit(0)"] })).status, "passed");
  const failed = await runStep(job, { name: "bad", cmd: ["node", "-e", "process.exit(3)"] });
  assert.equal(failed.status, "failed");
  assert.equal(failed.note, "exit 3");
  const skipped = await runStep(job, { name: "skip", cmd: ["node", "-e", "process.exit(1)"], skip: () => "not here" });
  assert.deepEqual([skipped.status, skipped.note], ["skipped", "not here"]);
  assert.match(summaryTable([{ job: "a", step: "b", status: "passed", seconds: 1.25 }]), /\| a \| b \| passed \| 1\.3s \|/);
});

test("unfinished journey TODO events fail CI and reach the summary", async () => {
  const job = { id: "journeys", title: "journeys", steps: [] };
  const dir = fs.mkdtempSync(path.join(ROOT, ".ci-todo-report-"));
  const first = path.join(dir, "first.test.cjs");
  const second = path.join(dir, "second.test.cjs");
  fs.writeFileSync(first, `const { test } = require("node:test"); const assert = require("node:assert/strict"); test("J10 bad field name", { todo: "schema" }, () => assert.fail("still a known gap"));`);
  fs.writeFileSync(second, `const { test } = require("node:test"); test("J8 duplicate cue", { todo: "ambiguity" }, () => {});`);
  const forwarded: string[] = [];
  const write = process.stdout.write;
  // Records and still passes every write through: under node --test the file reports its results to the runner over
  // stdout, and swallowing them here dropped the previous test's result from the run.
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    forwarded.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return (write as (...args: unknown[]) => boolean).call(process.stdout, chunk, ...rest);
  }) as typeof process.stdout.write;
  try {
    const result = await runStep(job, {
      name: "journey tests",
      cmd: testCommand(TOOLCHAIN, [first, second]),
      env: { NODE_TEST_CONTEXT: undefined },
      todoCases: true,
    });
    assert.equal(result.status, "failed");
    assert.match(result.note!, /2 unfinished journey cases/);
    assert.deepEqual(result.todoNames, ["J10 bad field name", "J8 duplicate cue"]);
    assert.match(summaryTable([result]), /KNOWN GAPS \(todo\): 2: J10 bad field name, J8 duplicate cue/);
    assert.match(summaryTable([result]), /J1-END-TO-END-REVIEW/);
    assert.match(knownGapNotices([result])[0], /KNOWN GAPS \(todo\): 2: J10 bad field name, J8 duplicate cue; J1-END-TO-END-REVIEW/);
    assert.match(forwarded.join(""), /J10 bad field name/);
  } finally {
    process.stdout.write = write;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveRuff picks the first launcher that answers and returns null when none does", () => {
  assert.deepEqual(resolveRuff((cmd) => cmd[0] === "python3"), ["python3", "-m", "ruff"]);
  assert.equal(resolveRuff(() => false), null);
});

test("ci.yml pins the exact ruff, shellcheck and actionlint versions declared in scripts/ci.ts", () => {
  const ci = YAML.parse(fs.readFileSync(path.join(workflowDir, "ci.yml"), "utf8")) as WorkflowDocument;
  assert.equal(ci.env?.RUFF_VERSION, RUFF_VERSION);
  assert.equal(ci.env?.SHELLCHECK_VERSION, SHELLCHECK_VERSION);
  assert.equal(ci.env?.ACTIONLINT_VERSION, ACTIONLINT_VERSION);
});

test("runParallelBatch preserves step order and reports both passing and failing steps", async () => {
  const job = { id: "t", title: "t", steps: [] };
  const results = await runParallelBatch(
    job,
    [
      { name: "first", cmd: ["node", "-e", "setTimeout(() => process.exit(0), 50)"] },
      { name: "second", cmd: ["node", "-e", "process.exit(2)"] },
      { name: "third", cmd: ["node", "-e", "process.exit(0)"] },
    ],
    3,
  );
  assert.deepEqual(
    results.map((r) => [r.step, r.status]),
    [
      ["first", "passed"],
      ["second", "failed"],
      ["third", "passed"],
    ],
  );
});

test("decision D0: ci.yml evidence uploads specify include-hidden-files: true", () => {
  const ci = YAML.parse(fs.readFileSync(path.join(workflowDir, "ci.yml"), "utf8")) as WorkflowDocument;
  const uploadSteps: WorkflowStep[] = [];
  for (const job of Object.values(ci.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      if (step.uses?.startsWith("actions/upload-artifact@")) {
        uploadSteps.push(step);
      }
    }
  }
  assert.ok(uploadSteps.length >= 1, "expected the journeys evidence upload-artifact step in ci.yml");
  for (const step of uploadSteps) {
    assert.equal(step.with?.["include-hidden-files"], true, `${step.name} must specify include-hidden-files: true`);
  }
});

test("decision D0: skipped tests report as NOT COVERED in notCoveredNotices and summaryTable", () => {
  const stepResult = {
    job: "unit",
    step: "unit and feature tests",
    status: "passed" as const,
    seconds: 12.3,
    skippedNames: ["ocr: monospace counter", "review: burned-in captions"],
  };
  const table = summaryTable([stepResult]);
  assert.match(table, /NOT COVERED \(skipped\): 2: ocr: monospace counter, review: burned-in captions/);
  const notices = notCoveredNotices([stepResult]);
  assert.ok(notices.some((n) => n.includes("has 2 test(s) NOT COVERED: ocr: monospace counter, review: burned-in captions")));
});

test("a skipped test fails in CI unless it is listed with a reason, and never fails on a laptop", () => {
  const names = ["ocr: monospace counter", "live voice"];
  assert.deepEqual(forbiddenSkips(names, false), []);
  assert.deepEqual(forbiddenSkips(names, true), names);
  assert.deepEqual(forbiddenSkips(names, true, { "live voice": "needs a real voice" }), ["ocr: monospace counter"]);
  assert.deepEqual(forbiddenSkips(names, true, { "live voice": " " }), names, "an empty reason does not count");
});

// Owner decision: `npm run test:journeys` keeps printing TAP, as it did before the runner moved into scripts/runTests.ts.
test("the TAP flag of test:journeys puts --test-reporter=tap before the files on the npm path and leaves the bun path alone", () => {
  const files = ["backend/journeys/**/*.journey.ts"];
  const npmCmd = withTapReporter(testCommand("npm", files));
  assert.ok(npmCmd.includes("--test-reporter=tap"));
  assert.deepEqual(npmCmd.slice(-files.length), files);
  assert.ok(npmCmd.indexOf("--test-reporter=tap") < npmCmd.indexOf(files[0]));
  assert.deepEqual(withTapReporter(testCommand("bun", files)), testCommand("bun", files));
});
