/**
 * File Description: Fails when a committed look plan (design/look.json) does not match the look-plan schema, or when no plan is found at all. It scores nothing: labelled treatment choices belong to backend/eval/lookEval.ts.
 * Inputs and outputs: every git-tracked design/look.json -> the list of plans read and exit code 0, or 1 with each problem.
 * Used by: npm run ci (unit job), scripts/check_look_plans.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { safeParseLookPlan } from "../backend/lookPlan/schema";
import { REPO_ROOT } from "../backend/paths";
import { execFileSyncBounded } from "../backend/proc";

/** Lists every committed look plan, relative to the repo root. */
export function committedLookPlans(root: string = REPO_ROOT): string[] {
  return execFileSyncBounded("git", ["ls-files", "--", "*/design/look.json"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
}

/** Reads each plan and returns one line per problem; no plan at all is a problem too. */
export function lookPlanProblems(files: string[], root: string = REPO_ROOT): string[] {
  if (files.length === 0) return ["no committed look plan was found"];
  return files.flatMap((file) => {
    try {
      const parsed = safeParseLookPlan(JSON.parse(fs.readFileSync(path.join(root, file), "utf8")));
      return parsed.success ? [] : parsed.error.issues.map((issue) => `${file}: ${issue.path.join(".")}: ${issue.message}`);
    } catch (error) {
      return [`${file}: ${error instanceof Error ? error.message : String(error)}`];
    }
  });
}

/** Entry point: read every committed plan and report. */
function main(): void {
  const files = committedLookPlans();
  const problems = lookPlanProblems(files);
  if (problems.length) {
    console.error(`[look-plans] ${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`[look-plans] ${files.length} committed look plan(s) parse:\n  ${files.join("\n  ")}`);
}

if (typeof require !== "undefined" && require.main === module) main();
