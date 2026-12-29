/**
 * File Description: Tests the look-plan check on the committed plans, on broken plans, on no plan, and as the script CI runs.
 * Inputs and outputs: committed and temporary look.json files -> assertions on the problems and the exit code.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../backend/paths";
import { spawnSyncBounded } from "../backend/proc";
import { committedLookPlans, lookPlanProblems } from "./check_look_plans";

test("every plan in the fixture packages is found and parses", () => {
  const packages = path.join(REPO_ROOT, "backend/testSupport/fixtures/packages");
  const onDisk = fs.readdirSync(packages).map((name) => `backend/testSupport/fixtures/packages/${name}/design/look.json`).filter((file) => fs.existsSync(path.join(REPO_ROOT, file)));
  assert.ok(onDisk.includes("backend/testSupport/fixtures/packages/speculative-decoding-designed/design/look.json"));
  const found = committedLookPlans();
  for (const file of onDisk) assert.ok(found.includes(file), file);
  assert.deepEqual(lookPlanProblems(found), []);
});

test("a wrong treatment, broken JSON and no plan at all are problems", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-look-plans-"));
  try {
    const plan = fs.readFileSync(path.join(REPO_ROOT, "backend/testSupport/fixtures/packages/speculative-decoding-designed/design/look.json"), "utf8");
    fs.writeFileSync(path.join(root, "good.json"), plan);
    fs.writeFileSync(path.join(root, "wrong.json"), plan.replace('"treatment": "scene"', '"treatment": "sceen"'));
    fs.writeFileSync(path.join(root, "broken.json"), "{");
    assert.deepEqual(lookPlanProblems(["good.json"], root), []);
    assert.match(lookPlanProblems(["wrong.json"], root).join("\n"), /^wrong\.json: .*treatment/);
    assert.match(lookPlanProblems(["broken.json"], root).join("\n"), /^broken\.json: /);
    assert.deepEqual(lookPlanProblems([], root), ["no committed look plan was found"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("run as a script it names the plans it read", () => {
  const runner = process.versions.bun ? [] : ["--import", "tsx"];
  const result = spawnSyncBounded(process.execPath, [...runner, path.join(__dirname, "check_look_plans.ts")], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, String(result.stderr));
  assert.match(String(result.stdout), /speculative-decoding-designed\/design\/look\.json/);
});
