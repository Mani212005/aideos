/**
 * File Description: Runs knip across the root and editor workspaces and compares findings against the committed baseline
 * in scripts/knip-baseline.json. Fails CI only when NEW unused files, exports or dependencies appear; resolved baseline
 * items pass so open cleanup PRs can delete unused code without breaking CI. The baseline stores only the entries; totals
 * are counted from them on each run, so two clean-up PRs never conflict over a stored number.
 * Inputs and outputs: config/knip.json, scripts/knip-baseline.json, optional --update-baseline or --dump-json flag -> exit code 0 when no new findings exist, 1 otherwise.
 * Used by: scripts/ci.ts (static job), scripts/check_knip.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../backend/paths";
import { spawnSyncBounded } from "../backend/proc";

/** Path of the committed shrink-only knip baseline file. */
export const BASELINE_PATH = path.join(REPO_ROOT, "scripts", "knip-baseline.json");

/** One named symbol inside a knip issue record; `namespace` is the enum, class or namespace that owns a member. */
export interface KnipIssueSymbol {
  name: string;
  namespace?: string;
}

/** One per-file issue record of `knip --reporter json`: the file, and one list for each kind of issue. */
export type KnipFileIssue = { file: string } & { [kind: string]: string | KnipIssueSymbol[] | KnipIssueSymbol[][] };

/** Top-level JSON report of the pinned knip 6. Unused files are in `issues` too, as a `files` list. */
export interface KnipJsonReport {
  issues: KnipFileIssue[];
}

/** Each kind of issue knip can report -> its prefix in a finding key. A kind that is not listed stops the check, so none is ever dropped in silence. */
const FINDING_PREFIX: Record<string, string> = {
  files: "file",
  dependencies: "dependency",
  devDependencies: "devDependency",
  optionalPeerDependencies: "optionalPeerDependency",
  unlisted: "unlisted",
  unresolved: "unresolved",
  exports: "export",
  nsExports: "nsExport",
  types: "type",
  nsTypes: "nsType",
  enumMembers: "enumMember",
  namespaceMembers: "namespaceMember",
  duplicates: "duplicate",
  catalog: "catalog",
  catalogReferences: "catalogReference",
  cycles: "cycle",
  subpaths: "subpath",
};

/** Shape stored in scripts/knip-baseline.json: the entries only, no totals. */
export interface KnipBaseline {
  schema: "aideos.knip-baseline/1";
  note: string;
  findings: string[];
}

/** Diff between current knip findings and the recorded baseline. */
export interface KnipDiff {
  added: string[];
  resolved: string[];
  unchanged: string[];
}

/** Normalizes paths to forward slashes relative to the repo root. */
function normPath(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Flattens a knip JSON report into deterministic, sorted finding keys. */
export function collectKnipFindings(report: KnipJsonReport): string[] {
  if (!Array.isArray(report.issues)) throw new Error("knip JSON report has no issues list; its format changed");
  const out = new Set<string>();
  for (const issue of report.issues) {
    const file = normPath(issue.file);
    for (const [kind, list] of Object.entries(issue)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      const prefix = FINDING_PREFIX[kind];
      if (!prefix) throw new Error(`knip reported "${kind}" for ${file}, which scripts/check_knip.ts does not know`);
      for (const item of list) {
        if (Array.isArray(item)) out.add(`${prefix}:${file}:${item.map((part) => part.name).sort().join("+")}`);
        else if (kind === "files") out.add(`${prefix}:${file}`);
        else out.add(`${prefix}:${file}:${item.namespace ? `${item.namespace}.` : ""}${item.name}`);
      }
    }
  }
  return [...out].sort();
}

/** Counts findings by their leading category prefix (`file`, `export`, `dependency`, ...). */
export function countByCategory(findings: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of findings) {
    const colon = entry.indexOf(":");
    const category = colon > 0 ? entry.slice(0, colon) : "other";
    counts[category] = (counts[category] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

/** Compares current findings against the baseline set. */
export function diffKnipFindings(current: readonly string[], baseline: readonly string[]): KnipDiff {
  const baselineSet = new Set(baseline);
  const currentSet = new Set(current);
  const added = current.filter((item) => !baselineSet.has(item));
  const resolved = baseline.filter((item) => !currentSet.has(item));
  const unchanged = current.filter((item) => baselineSet.has(item));
  return { added, resolved, unchanged };
}

/** Reads the committed baseline file from disk. */
export function readBaseline(filePath: string = BASELINE_PATH): KnipBaseline {
  if (!fs.existsSync(filePath)) {
    throw new Error(`knip baseline file not found: ${filePath}`);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<KnipBaseline>;
  if (raw.schema !== "aideos.knip-baseline/1" || !Array.isArray(raw.findings)) {
    throw new Error(`invalid knip baseline schema in ${filePath}`);
  }
  return {
    schema: "aideos.knip-baseline/1",
    note: typeof raw.note === "string" ? raw.note : "",
    findings: [...new Set(raw.findings)].sort(),
  };
}

/** Builds a baseline object from a list of findings. */
export function buildBaseline(findings: readonly string[]): KnipBaseline {
  const sorted = [...new Set(findings)].sort();
  return {
    schema: "aideos.knip-baseline/1",
    note: "Recorded existing knip findings so CI fails only on NEW unused files, exports or dependencies. Shrink with: bun scripts/check_knip.ts --update-baseline",
    findings: sorted,
  };
}

/** Runs the pinned local knip binary and parses its JSON report. */
export function runKnip(root: string = REPO_ROOT): KnipJsonReport {
  const bin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "knip.cmd" : "knip");
  if (!fs.existsSync(bin)) {
    throw new Error(`knip binary not found at ${bin}; install dependencies first (bun install or npm ci)`);
  }
  const result = spawnSyncBounded(bin, ["--config", "config/knip.json", "--reporter", "json", "--no-progress"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (result.error) {
    throw new Error(`failed to run knip: ${result.error.message}`);
  }
  // knip exits 0 (no findings) or 1 (findings reported); any other status is a config or runtime error.
  if (result.status !== 0 && result.status !== 1) {
    const details = (result.stderr || result.stdout || "").trim();
    throw new Error(`knip exited with status ${result.status ?? "null"}${details ? `:\n${details}` : ""}`);
  }
  const raw = (result.stdout || "").trim();
  if (!raw) {
    const details = (result.stderr || "").trim();
    throw new Error(`knip produced empty JSON output${details ? `:\n${details}` : ""}`);
  }
  try {
    return JSON.parse(raw) as KnipJsonReport;
  } catch (err) {
    throw new Error(`could not parse knip JSON output: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/** Formats a concise human-readable report of the diff. */
export function formatKnipReport(current: readonly string[], diff: KnipDiff): string {
  const counts = countByCategory(current);
  const breakdown = Object.entries(counts)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  const lines: string[] = [
    `[knip] total=${current.length} (${breakdown || "none"}), baseline-matched=${diff.unchanged.length}, new=${diff.added.length}, resolved=${diff.resolved.length}`,
  ];
  if (diff.added.length > 0) {
    lines.push(`[knip] FAIL: ${diff.added.length} new unused finding(s) not in scripts/knip-baseline.json:`);
    for (const item of diff.added) lines.push(`  + ${item}`);
    lines.push("[knip] Remove the unused code/dependency, or add a real entry point to config/knip.json if it is loaded dynamically.");
  } else if (diff.resolved.length > 0) {
    lines.push(`[knip] PASS (${diff.resolved.length} baseline item(s) resolved; run \`bun scripts/check_knip.ts --update-baseline\` to shrink the baseline).`);
  } else {
    lines.push("[knip] PASS: no new unused files, exports or dependencies.");
  }
  return lines.join("\n");
}

/** Entry point: run knip, update or compare against baseline, set exit code. */
function main(): void {
  const args = process.argv.slice(2);
  const update = args.includes("--update-baseline");
  const dump = args.includes("--dump-json");
  const report = runKnip();
  const current = collectKnipFindings(report);

  if (dump) {
    process.stdout.write(`${JSON.stringify(buildBaseline(current), null, 2)}\n`);
    return;
  }

  if (update) {
    const baseline = buildBaseline(current);
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
    const counts = Object.entries(countByCategory(baseline.findings))
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    console.log(`[knip] Updated scripts/knip-baseline.json: ${baseline.findings.length} finding(s) (${counts || "none"}).`);
    return;
  }

  const baseline = readBaseline();
  const diff = diffKnipFindings(current, baseline.findings);
  const summary = formatKnipReport(current, diff);
  if (diff.added.length > 0) {
    console.error(summary);
    process.exitCode = 1;
  } else {
    console.log(summary);
  }
}

if (typeof require !== "undefined" && require.main === module) {
  main();
}
