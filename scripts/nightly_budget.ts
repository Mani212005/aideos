/**
 * File Description: Nightly heavier render of the scene fixture film (the whole narrated film, wide and reel, through the native renderer) with a budget on render wall time, peak memory of the render process tree, peak temp disk and the size of each rendered mp4. A regression in any of them (a leak, a texture that doubles memory, an encode that bloats the file) fails the run with the number that broke.
 * Inputs and outputs: none -> a JSON report in .ci-artifacts/nightly/budget.json, a markdown table in the GitHub step summary, exit code 1 when any budget is exceeded.
 * Used by: npm run ci -- nightly, .github/workflows/nightly.yml.
 */

import { environment } from "../backend/env";

import "../backend/testSupport/fixtureVideosDir";
import { execFileSyncBounded } from "../backend/proc";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { produceSceneFilm } from "../backend/journeys/sceneFilm";
import { ARTIFACT_DIR, assertDiskHeadroom, holdActiveFilm, sizeOf, tempEntries } from "../backend/journeys/harness";

const MB = 1024 * 1024;

/**
 * Budgets. First measured on an Apple Silicon Mac when Remotion rendered the film with software GL (the whole 20 s
 * film, both formats): 313 s, 2.2 GB peak RSS, 0.5 GB peak temp frames, 1.8 MB per mp4; the native renderer stays well inside them. A 4-core CI runner
 * is slower, so time has the most headroom; each other limit is about 2.5x the Mac figure. Tighten
 * them to about 1.5x the typical nightly value once a few runs on the runner are recorded.
 */
export const BUDGETS = {
  /** Wall seconds for the whole production: narration, design, both renders, verification. */
  totalSeconds: 1500,
  /** Peak resident memory summed over the render process tree (Node and the native renderer). */
  peakRssMB: 6000,
  /** Peak size of the render temp folders while rendering. */
  peakTempMB: 1500,
  /** Size of each rendered mp4. */
  outputMB: 20,
};

/** Resident memory in MB of this process and every descendant, from one `ps` listing. */
function treeRssMB(): number {
  const rows = execFileSyncBounded("ps", ["-A", "-o", "pid=,ppid=,rss="]).toString().trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of rows) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const rss = new Map(rows.map(([pid, , kb]) => [pid, kb]));
  let total = 0;
  const walk = (pid: number) => {
    total += rss.get(pid) ?? 0;
    for (const child of children.get(pid) ?? []) walk(child);
  };
  walk(process.pid);
  return total / 1024;
}

/** Bytes currently held by aideos render temp folders across standard temporary directories. */
function tempBytes(): number {
  const prefixes = ["aideos-render-"];
  const dirs = [os.tmpdir(), "/tmp"].filter((d, i, arr) => arr.indexOf(d) === i && fs.existsSync(d));
  let total = 0;
  for (const dir of dirs) {
    total += tempEntries(prefixes, dir).reduce((sum, name) => sum + sizeOf(path.join(dir, name)), 0);
  }
  return total;
}

/** Entry point: produce, sample, compare to the budgets, report. */
async function main(): Promise<void> {
  assertDiskHeadroom();
  const restore = holdActiveFilm();
  let peakRss = 0;
  let peakTemp = 0;
  let warnedAboutSample = false;
  const sampler = setInterval(() => {
    try {
      peakRss = Math.max(peakRss, treeRssMB());
      peakTemp = Math.max(peakTemp, tempBytes());
    } catch (error) {
      if (!warnedAboutSample) console.warn("Could not sample nightly resource usage", error);
      warnedAboutSample = true;
    }
  }, 500);
  const started = Date.now();
  try {
    const run = await produceSceneFilm("nightly-scene", { request: { formats: ["long", "reel"] } });
    const totalSeconds = (Date.now() - started) / 1000;
    const outputs = run.result.outputs.map((o) => ({ format: o.format, mb: o.sizeBytes / MB, seconds: o.durationSec }));
    const measured = { totalSeconds, peakRssMB: peakRss, peakTempMB: peakTemp / MB, outputMB: Math.max(...outputs.map((o) => o.mb)) };
    const rows = (Object.keys(BUDGETS) as Array<keyof typeof BUDGETS>).map((k) => ({ metric: k, measured: Number(measured[k].toFixed(1)), budget: BUDGETS[k], ok: measured[k] <= BUDGETS[k] }));
    const table = ["| metric | measured | budget | |", "| --- | --- | --- | --- |", ...rows.map((r) => `| ${r.metric} | ${r.measured} | ${r.budget} | ${r.ok ? "ok" : "OVER"} |`)].join("\n");
    console.log(`\n${table}\n`);
    fs.mkdirSync(path.join(ARTIFACT_DIR, "nightly"), { recursive: true });
    fs.writeFileSync(path.join(ARTIFACT_DIR, "nightly/budget.json"), JSON.stringify({ measured, budgets: BUDGETS, outputs, platform: `${process.platform}-${process.arch}`, node: process.version }, null, 2));
    if (environment.GITHUB_STEP_SUMMARY) fs.appendFileSync(environment.GITHUB_STEP_SUMMARY, `### Nightly render budget\n\n${table}\n`);
    const over = rows.filter((r) => !r.ok);
    if (over.length) throw new Error(`over budget: ${over.map((r) => `${r.metric} ${r.measured} > ${r.budget}`).join(", ")}`);
  } finally {
    clearInterval(sampler);
    restore();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
