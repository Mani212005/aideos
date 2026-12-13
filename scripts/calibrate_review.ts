/**
 * File Description: Local calibration of `aideos review` against the reference videos.
 * Reads the paths from environment variables (the videos are the captain's and are never committed).
 * Explainer section: AIDEOS_CALIBRATION_A (the preferred explainer), AIDEOS_CALIBRATION_B (the selected comparison
 * explainer) and AIDEOS_CALIBRATION_RAG (the RAG film), plus optional AIDEOS_CALIBRATION_A_WORDS,
 * AIDEOS_CALIBRATION_B_FILM and AIDEOS_CALIBRATION_B_WORDS. It fails unless the tool still reproduces A > B > RAG on
 * stage persistence, A above both on captions, A passing every gate it can be measured on, and B and RAG failing their
 * documented comparison gates.
 * Kinetic launch section (optional, independent of the explainer section; each check runs when its variable is set):
 * AIDEOS_CALIBRATION_LAUNCH_ACCEPTED (the accepted Bolo Reimagined round 2 cut: fails the default persistent-stage
 * window, passes kinetic-launch) with optional AIDEOS_CALIBRATION_LAUNCH_ACCEPTED_FILM (its film data),
 * AIDEOS_CALIBRATION_LAUNCH_ROUND1 (round 1, one object on one stage: passes both windows) and
 * AIDEOS_CALIBRATION_LAUNCH_REJECTED (comma-separated cut-between-panels drafts: each fails kinetic-launch).
 * Each launch video is measured once and criterion 1 is scored under both windows.
 * With no launch variable set, missing explainer references exit 2 as before.
 * Re-run it after changing any threshold in backend/review/thresholds.ts.
 * Inputs and outputs: environment variable video paths -> prints calibration metrics and exit code.
 * Used by: npm run calibrate:review.
 */

import { environment } from "../backend/env";

import { evaluateCriteria } from "../backend/review/criteria";
import { measureReview, reviewVideo } from "../backend/review/review";
import type { StageProfileName } from "../backend/review/thresholds";
import type { CriterionKey, CriterionResult, ReviewReport } from "../backend/review/types";

interface Reference {
  name: "A" | "B" | "RAG";
  video: string | undefined;
  film?: string;
  words?: string;
}

/** One kinetic launch reference and the criterion 1 status it must reach under each window it is checked on. */
interface LaunchReference {
  name: string;
  video: string;
  film?: string;
  expect: Partial<Record<StageProfileName, "pass" | "fail">>;
}

const refs: Reference[] = [
  { name: "A", video: environment.AIDEOS_CALIBRATION_A, words: environment.AIDEOS_CALIBRATION_A_WORDS },
  { name: "B", video: environment.AIDEOS_CALIBRATION_B, film: environment.AIDEOS_CALIBRATION_B_FILM, words: environment.AIDEOS_CALIBRATION_B_WORDS },
  { name: "RAG", video: environment.AIDEOS_CALIBRATION_RAG },
];

// Reads one named metric of a criterion from a report.
function metric(r: ReviewReport, key: CriterionKey, name: string): number {
  const v = r.criteria.find((c) => c.key === key)?.metrics[name];
  return typeof v === "number" ? v : NaN;
}

// Builds the kinetic launch references from the environment; an empty list means the launch section does not run.
function launchRefs(): LaunchReference[] {
  const accepted = environment.AIDEOS_CALIBRATION_LAUNCH_ACCEPTED;
  const acceptedFilm = environment.AIDEOS_CALIBRATION_LAUNCH_ACCEPTED_FILM;
  const round1 = environment.AIDEOS_CALIBRATION_LAUNCH_ROUND1;
  const rejected = (environment.AIDEOS_CALIBRATION_LAUNCH_REJECTED ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (acceptedFilm && !accepted) throw new Error("AIDEOS_CALIBRATION_LAUNCH_ACCEPTED_FILM needs AIDEOS_CALIBRATION_LAUNCH_ACCEPTED");
  return [
    ...(accepted ? [{ name: "launch accepted", video: accepted, film: acceptedFilm, expect: { default: "fail", "kinetic-launch": "pass" } as const }] : []),
    ...(round1 ? [{ name: "launch round 1", video: round1, expect: { default: "pass", "kinetic-launch": "pass" } as const }] : []),
    ...rejected.map((video, i) => ({ name: `launch rejected ${i + 1}`, video, expect: { "kinetic-launch": "fail" } as const })),
  ];
}

// Runs the explainer references, prints their table and returns the ordering checks.
async function explainerChecks(): Promise<Array<[string, boolean]>> {
  const reports = new Map<string, ReviewReport>();
  for (const ref of refs) {
    reports.set(ref.name, await reviewVideo({ target: ref.video!, film: ref.film, words: ref.words, noWrite: true }));
  }
  const rows = refs.map((ref) => {
    const r = reports.get(ref.name)!;
    return {
      video: ref.name,
      "layout corr": metric(r, "persistent-stage", "layoutCorrelationMedian"),
      "clears/30s": metric(r, "persistent-stage", "stageClearsPer30s"),
      "caption cover": metric(r, "captions", "coverage"),
      "small text": metric(r, "readability", "smallShare"),
      "hard cuts": metric(r, "pacing", "hardCuts"),
      gates: r.gateFailures.length ? `FAIL ${r.gateFailures.join(",")}` : "pass",
      mean: r.meanScore,
    };
  });
  console.table(rows);

  const [a, b, rag] = ["A", "B", "RAG"].map((n) => reports.get(n)!);
  return [
    ["layout persistence A > B > RAG", metric(a, "persistent-stage", "layoutCorrelationMedian") > metric(b, "persistent-stage", "layoutCorrelationMedian") && metric(b, "persistent-stage", "layoutCorrelationMedian") > metric(rag, "persistent-stage", "layoutCorrelationMedian")],
    ["stage clears per 30 s A < B < RAG", metric(a, "persistent-stage", "stageClearsPer30s") < metric(b, "persistent-stage", "stageClearsPer30s") && metric(b, "persistent-stage", "stageClearsPer30s") < metric(rag, "persistent-stage", "stageClearsPer30s")],
    ["caption coverage A above B and RAG", metric(a, "captions", "coverage") > Math.max(metric(b, "captions", "coverage"), metric(rag, "captions", "coverage"))],
    ["A passes every measurable gate", a.passed],
    ["B fails the captions and readability gates", b.gateFailures.includes("captions") && b.gateFailures.includes("readability")],
    ["RAG fails the persistence and captions gates", rag.gateFailures.includes("persistent-stage") && rag.gateFailures.includes("captions")],
  ];
}

// Measures each launch reference once, scores criterion 1 under both windows, prints the table and returns the checks.
async function launchChecks(launch: LaunchReference[]): Promise<Array<[string, boolean]>> {
  const checks: Array<[string, boolean]> = [];
  const rows: Array<Record<string, string | number | null>> = [];
  for (const ref of launch) {
    const { inputs } = await measureReview({ target: ref.video, film: ref.film, noWrite: true });
    const stage = (profile: StageProfileName): CriterionResult => evaluateCriteria({ ...inputs, stageProfile: profile }).find((c) => c.key === "persistent-stage")!;
    const results = { default: stage("default"), "kinetic-launch": stage("kinetic-launch") };
    const m = results.default.metrics;
    rows.push({
      video: ref.name,
      "layout corr": m.layoutCorrelationMedian as number | null,
      "clears/30s": m.stageClearsPer30s as number | null,
      "boundary carry": m.boundaryKeptShare as number | null,
      "declared profile": inputs.stageProfile ?? "none",
      default: results.default.status,
      "kinetic-launch": results["kinetic-launch"].status,
    });
    for (const [profile, want] of Object.entries(ref.expect) as Array<[StageProfileName, "pass" | "fail"]>) {
      checks.push([`${ref.name} ${want === "pass" ? "passes" : "fails"} the ${profile} persistent-stage window`, results[profile].status === want]);
    }
  }
  console.table(rows);
  return checks;
}

// Runs every section whose references are set, prints the checks and exits non-zero on a failed check.
async function main(): Promise<void> {
  const launch = launchRefs();
  const missing = refs.filter((r) => !r.video);
  if (missing.length && !launch.length) {
    console.error(`set ${missing.map((r) => `AIDEOS_CALIBRATION_${r.name}`).join(", ")} to the reference mp4 paths`);
    process.exit(2);
  }
  const checks: Array<[string, boolean]> = [];
  if (missing.length) console.log(`explainer section not run: ${missing.map((r) => `AIDEOS_CALIBRATION_${r.name}`).join(", ")} unset`);
  else checks.push(...(await explainerChecks()));
  if (launch.length) checks.push(...(await launchChecks(launch)));
  else console.log("kinetic launch section not run: no AIDEOS_CALIBRATION_LAUNCH_* reference set");
  for (const [name, ok] of checks) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (checks.some(([, ok]) => !ok)) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2);
});
