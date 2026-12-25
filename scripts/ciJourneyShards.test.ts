/**
 * File Description: Tests that the CI shards of the journeys and unit jobs cover every test file and every other step exactly once, stay balanced, are deterministic, still assign a file that has no weight, and that the workflow matrices, the evidence names and the single all-green check agree with the shard plan.
 * Inputs and outputs: the real test files, scripts/ci.ts JOBS and .github/workflows/ci.yml -> assertions about the shard partition.
 * Used by: npm test (captain decision: CI is sharded, every test file runs in exactly one shard).
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import {
  JOURNEY_WEIGHTS_SECONDS,
  SMOKE_ITEM,
  UNIT_TESTS,
  UNIT_WEIGHTS_SECONDS,
  groupSeconds,
  listJourneyFiles,
  listUnitFiles,
  parseShardSpec,
  partitionItems,
  planJourneyShard,
  planUnitShard,
  type ShardPlan,
  type ShardSpec,
} from "./ciJourneyShards";
import { expandPatterns } from "./bunTest";
import { JOBS, TOOLCHAIN, parseArgs } from "./ci";
import { testCommand } from "./toolchain";

const ROOT = path.resolve(__dirname, "..");
const UNIT_CHECKS = JOBS.find((j) => j.id === "unit")!.steps.filter((step) => step.forShard && step.name !== UNIT_TESTS).map((step) => step.name);

/** How each sharded job is planned: its shard count in ci.yml, everything it must run, and its planner. */
const SHARDED = {
  journeys: { shards: 4, files: listJourneyFiles(ROOT), steps: [SMOKE_ITEM], plan: (shard: ShardSpec, files?: string[]) => planJourneyShard(shard, ROOT, files) },
  unit: { shards: 2, files: listUnitFiles(ROOT), steps: UNIT_CHECKS, plan: (shard: ShardSpec, files?: string[]) => planUnitShard(shard, ROOT, UNIT_CHECKS, files) },
};

/** Plans every shard of `total` of one job over its files on disk (or the given list). */
function planAll(job: keyof typeof SHARDED, total: number = SHARDED[job].shards, files?: string[]): ShardPlan[] {
  return Array.from({ length: total }, (_, i) => SHARDED[job].plan({ index: i + 1, total }, files));
}

for (const job of ["journeys", "unit"] as const) {
  const { files, steps } = SHARDED[job];

  test(`${job}: every test file and every other step runs in exactly one shard, for 1 to 8 shards`, () => {
    assert.ok(files.length >= 50, `expected the real list, found ${files.length}`);
    for (let total = 1; total <= 8; total++) {
      const plans = planAll(job, total);
      assert.deepEqual(plans.flatMap((p) => p.files).sort(), [...files].sort(), `${total} shards must run every file once and only once`);
      assert.deepEqual(plans.flatMap((p) => p.steps).sort(), [...steps].sort(), `${total} shards must run every other step once and only once`);
    }
  });

  test(`${job}: a file added without a weight is still assigned to one shard`, () => {
    const added = [...files, "backend/journeys/j99_brand_new.journey.ts"];
    assert.deepEqual(planAll(job, undefined, added).flatMap((p) => p.files).sort(), added.sort());
  });

  test(`${job}: the planned shards finish within 10 percent of each other`, () => {
    const seconds = planAll(job).map((p) => p.plannedSeconds);
    const spread = (Math.max(...seconds) - Math.min(...seconds)) / Math.max(...seconds);
    assert.ok(spread <= 0.1, `shards planned ${seconds.map(Math.round).join(", ")} s: spread ${(spread * 100).toFixed(1)}%`);
  });

  test(`${job}: the plan is the same whatever the order of the input`, () => {
    assert.deepEqual(planAll(job, undefined, [...files].reverse()), planAll(job));
  });
}

test("the unit file list is the same set the unit step's globs select", () => {
  const step = JOBS.find((j) => j.id === "unit")!.steps.find((s) => s.name === UNIT_TESTS)!;
  const globs = step.cmd.filter((arg) => arg.includes("**"));
  assert.deepEqual(listUnitFiles(ROOT), expandPatterns(globs, ROOT).map((f) => path.relative(ROOT, f).split(path.sep).join("/")).sort());
  assert.equal(globs.length, 2);
});

test("every committed unit weight names a unit test file or a step of the unit job", () => {
  const known = new Set([...SHARDED.unit.files, ...UNIT_CHECKS]);
  for (const key of Object.keys(UNIT_WEIGHTS_SECONDS)) assert.ok(known.has(key), `weight for a file or step that does not exist: ${key}`);
  for (const step of UNIT_CHECKS) assert.ok(step in UNIT_WEIGHTS_SECONDS, `step without a weight: ${step}`);
});

test("every step of a sharded job is a set-up step or belongs to the shard plan", () => {
  const everyShard = JOBS.filter((j) => j.planShard).flatMap((j) => j.steps.filter((s) => !s.forShard).map((s) => s.name));
  assert.deepEqual([...new Set(everyShard)], ["warm the system Chrome (first launch on a fresh runner)"]);
});

test("a group takes its lone files one by one and its parallel files side by side", () => {
  assert.equal(groupSeconds([{ id: "a", weight: 10 }, { id: "b", weight: 5 }]), 15);
  assert.equal(groupSeconds([{ id: "a", weight: 10 }, { id: "b", weight: 30, parallel: true }, { id: "c", weight: 30, parallel: true }]), 49);
  assert.equal(groupSeconds(Array.from({ length: 5 }, (_, i) => ({ id: String(i), weight: 30, parallel: true }))), 50);
  assert.equal(groupSeconds([{ id: "a", weight: 30, parallel: true }]), 30);
});

test("the journey file list is the same set the journey glob selects", () => {
  const onDisk = fs
    .readdirSync(path.join(ROOT, "backend/journeys"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".journey.ts"))
    .map((e) => path.relative(ROOT, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
    .sort();
  assert.deepEqual(listJourneyFiles(ROOT), onDisk);
});

test("every committed weight names a journey file or the smoke step, and every journey file has a weight", () => {
  const files = listJourneyFiles(ROOT).map((f) => f.replace("backend/journeys/", ""));
  for (const key of Object.keys(JOURNEY_WEIGHTS_SECONDS)) {
    assert.ok(key === SMOKE_ITEM || files.includes(key), `weight for a journey that does not exist: ${key}`);
  }
  for (const file of files) assert.ok(file in JOURNEY_WEIGHTS_SECONDS, `journey without a measured weight: ${file}`);
});

test("partitionItems places longest first, ties to the lowest shard, and refuses more shards than items", () => {
  const groups = partitionItems(
    [
      { id: "a", weight: 5 },
      { id: "b", weight: 4 },
      { id: "c", weight: 3 },
      { id: "d", weight: 3 },
    ],
    2,
  );
  assert.deepEqual(groups.map((g) => g.map((i) => i.id)), [["a", "d"], ["b", "c"]]);
  assert.throws(() => partitionItems([{ id: "a", weight: 1 }], 2), /would run nothing/);
  assert.throws(() => partitionItems([{ id: "a", weight: 1 }], 0), /positive integer/);
  assert.throws(
    () => partitionItems([{ id: "a", weight: 1 }, { id: "a", weight: 2 }], 1),
    /unique/,
  );
});

test("--shard accepts only index/total with 1 <= index <= total, and only on a named job", () => {
  assert.deepEqual(parseShardSpec("2/3"), { index: 2, total: 3 });
  for (const bad of ["", "2", "0/3", "4/3", "1/0", "a/b", "1/3/5", "-1/3", "1.5/3"]) {
    assert.throws(() => parseShardSpec(bad), /invalid --shard/, bad);
  }
  assert.deepEqual(parseArgs(["journeys", "--shard", "2/3"]).shard, { index: 2, total: 3 });
  assert.deepEqual(parseArgs(["journeys", "--shard=3/3"]).named, ["journeys"]);
  assert.throws(() => parseArgs(["--shard", "1/3"]), /needs a job name/);
  assert.throws(() => parseArgs(["journeys", "--shard"]), /needs a value/);
  assert.equal(parseArgs(["journeys"]).shard, undefined);
});

test("a shard runs only its files and its steps; an empty shard is skipped, never widened to every test", () => {
  for (const [id, testStep] of [["journeys", "journey tests"], ["unit", UNIT_TESTS]] as const) {
    const job = JOBS.find((j) => j.id === id)!;
    const tests = job.steps.find((s) => s.name === testStep)!;
    const plans = Array.from({ length: SHARDED[id].shards }, (_, i) => job.planShard!({ index: i + 1, total: SHARDED[id].shards }));
    for (const plan of plans) {
      const sharded = tests.forShard!(plan);
      assert.deepEqual(sharded.cmd, testCommand(TOOLCHAIN, plan.files), "a shard runs exactly its own files with the active toolchain's test command");
      assert.equal(sharded.todoCases, true, "unfinished cases must still fail a shard");
      assert.equal(sharded.skip?.() ?? null, null);
    }
    for (const name of SHARDED[id].steps) {
      const step = job.steps.find((s) => s.name === name)!;
      const skipped = plans.filter((p) => /runs in another shard/.test(step.forShard!(p).skip?.() ?? ""));
      assert.equal(skipped.length, plans.length - 1, `${name} runs in exactly one shard`);
    }
    assert.match(tests.forShard!({ ...plans[0], files: [] }).skip!() ?? "", /no test files are planned/);
    assert.ok(tests.cmd.some((arg) => arg.includes("**")), "an unsharded run still selects every file by glob");
  }
});

interface WorkflowJob {
  name?: string;
  strategy?: { "fail-fast"?: boolean; matrix?: { shard?: number[] } };
  "timeout-minutes"?: number;
  needs?: string[];
  steps?: { name?: string; run?: string; with?: { name?: string } }[];
}

test("ci.yml runs each sharded job as matrix shards 1..N derived from the matrix, with per-shard evidence, no retries and the unchanged timeouts", () => {
  const ci = YAML.parse(fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, WorkflowJob> };
  for (const [id, stepName, timeout] of [["journeys", "Journeys", 30], ["unit", "Unit and feature tests", 20]] as const) {
    const job = ci.jobs[id];
    assert.deepEqual(job.strategy?.matrix?.shard, Array.from({ length: SHARDED[id].shards }, (_, i) => i + 1), `the ${id} matrix must be exactly 1..${SHARDED[id].shards}, the count the balance is tested at`);
    assert.equal(job.strategy?.["fail-fast"], false, "a failing shard must not cancel the others");
    assert.equal(job["timeout-minutes"], timeout, `the ${id} timeout is unchanged`);
    assert.match(job.name ?? "", /\$\{\{ matrix\.shard \}\}/, "each leg shows its shard in the job name");
    const lines = (job.steps?.find((s) => s.name === stepName)?.run ?? "").split("\n").map((line) => line.trim());
    // Both toolchain forms (scripts/toolchain.ts) must take the shard index and total from the matrix itself.
    for (const form of [`bun scripts/ci.ts ${id}`, `npx tsx scripts/ci.ts ${id}`]) {
      assert.ok(lines.includes(`${form} --shard \${{ matrix.shard }}/\${{ strategy.job-total }}`), `${form} must take the shard total from the matrix itself`);
    }
  }
  const journeys = ci.jobs.journeys;
  const upload = journeys.steps?.find((s) => s.name === "Keep failing frames and reports");
  assert.equal(upload?.with?.name, "journeys-evidence-${{ matrix.shard }}", "each shard uploads under its own artifact name");
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8"), /nick-fields\/retry|attempt_limit/, "no retry action");
});

test("all-green is still the one required check and fails unless the aggregate journeys result is success", () => {
  const ci = YAML.parse(fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, WorkflowJob & { if?: string }> };
  const allGreen = ci.jobs["all-green"];
  assert.deepEqual(allGreen.needs, ["changes", "static", "rust", "unit", "lavapipe", "journeys"]);
  assert.equal(allGreen.if, "always()");
  const text = JSON.stringify(allGreen);
  assert.match(text, /needs\.journeys\.result/);
  // The exact pass and skip rules of the all-green script are run in scripts/ci.test.ts.
  assert.ok(!Object.keys(ci.jobs).some((k) => /^journeys-/.test(k)), "no second journeys job name that branch protection would have to learn");
});
