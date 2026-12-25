/**
 * File Description: Runs knip across the root and editor workspaces and compares findings against the committed baseline
 * in scripts/knip-baseline.json. Fails CI only when NEW unused files, exports or dependencies appear; resolved baseline
 * items pass so open cleanup PRs can delete unused code without breaking CI.
 * Inputs and outputs: knip.json, scripts/knip-baseline.json, optional --update-baseline or --dump-json flag -> exit code 0 when no new findings exist, 1 otherwise.
 * Used by: scripts/ci.ts (static job), scripts/check_knip.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../backend/paths";
import { spawnSyncBounded } from "../backend/proc";

/** Path of the committed shrink-only knip baseline file. */
export const BASELINE_PATH = path.join(REPO_ROOT, "scripts", "knip-baseline.json");

/** One named symbol entry inside a knip JSON issue record. */
export interface KnipIssueSymbol {
  name: string;
  parentSymbol?: string;
}

/** One per-file issue record emitted by `knip --reporter json`. */
export interface KnipFileIssue {
  file: string;
  dependencies?: KnipIssueSymbol[];
  devDependencies?: KnipIssueSymbol[];
  optionalPeerDependencies?: KnipIssueSymbol[];
  unlisted?: KnipIssueSymbol[];
  unresolved?: KnipIssueSymbol[];
  exports?: KnipIssueSymbol[];
  types?: KnipIssueSymbol[];
  enumMembers?: Record<string, KnipIssueSymbol[]> | KnipIssueSymbol[];
  classMembers?: Record<string, KnipIssueSymbol[]> | KnipIssueSymbol[];
  duplicates?: KnipIssueSymbol[][];
}

/** Top-level JSON report emitted by `knip --reporter json`. */
export interface KnipJsonReport {
  files?: string[];
  issues?: KnipFileIssue[];
}

/** Shape stored in scripts/knip-baseline.json. */
export interface KnipBaseline {
  schema: "aideos.knip-baseline/1";
  note: string;
  counts: Record<string, number>;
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

/** Extracts member findings from either a record-by-parent or flat array representation. */
function collectMemberFindings(
  category: "enumMember" | "classMember",
  file: string,
  members: Record<string, KnipIssueSymbol[]> | KnipIssueSymbol[] | undefined,
  out: Set<string>,
): void {
  if (!members) return;
  if (Array.isArray(members)) {
    for (const item of members) {
      const label = item.parentSymbol ? `${item.parentSymbol}.${item.name}` : item.name;
      out.add(`${category}:${file}:${label}`);
    }
    return;
  }
  for (const [parent, list] of Object.entries(members)) {
    for (const item of list ?? []) {
      out.add(`${category}:${file}:${parent}.${item.name}`);
    }
  }
}

/** Flattens a knip JSON report into deterministic, sorted finding keys. */
export function collectKnipFindings(report: KnipJsonReport): string[] {
  const out = new Set<string>();
  for (const file of report.files ?? []) {
    out.add(`file:${normPath(file)}`);
  }
  for (const issue of report.issues ?? []) {
    const file = normPath(issue.file);
    const simpleLists: Array<[string, KnipIssueSymbol[] | undefined]> = [
      ["dependency", issue.dependencies],
      ["devDependency", issue.devDependencies],
      ["optionalPeerDependency", issue.optionalPeerDependencies],
      ["unlisted", issue.unlisted],
      ["unresolved", issue.unresolved],
      ["export", issue.exports],
      ["type", issue.types],
    ];
    for (const [category, list] of simpleLists) {
      for (const item of list ?? []) {
        out.add(`${category}:${file}:${item.name}`);
      }
    }
    collectMemberFindings("enumMember", file, issue.enumMembers, out);
    collectMemberFindings("classMember", file, issue.classMembers, out);
    for (const group of issue.duplicates ?? []) {
      const names = group.map((item) => item.name).sort().join("+");
      if (names) out.add(`duplicate:${file}:${names}`);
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
    counts: raw.counts && typeof raw.counts === "object" ? raw.counts : countByCategory(raw.findings),
    findings: [...new Set(raw.findings)].sort(),
  };
}

/** Builds a baseline object from a list of findings. */
export function buildBaseline(findings: readonly string[]): KnipBaseline {
  const sorted = [...new Set(findings)].sort();
  return {
    schema: "aideos.knip-baseline/1",
    note: "Recorded existing knip findings so CI fails only on NEW unused files, exports or dependencies. Shrink with: bun scripts/check_knip.ts --update-baseline",
    counts: countByCategory(sorted),
    findings: sorted,
  };
}

/** Runs the pinned local knip binary and parses its JSON report. */
export function runKnip(root: string = REPO_ROOT): KnipJsonReport {
  const bin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "knip.cmd" : "knip");
  if (!fs.existsSync(bin)) {
    throw new Error(`knip binary not found at ${bin}; install dependencies first (bun install or npm ci)`);
  }
  const result = spawnSyncBounded(bin, ["--reporter", "json", "--no-progress"], {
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
    throw new Error(`could not parse knip JSON output: ${err instanceof Error ? err.message : String(err)}`);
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
    lines.push("[knip] Remove the unused code/dependency, or add a real entry point to knip.json if it is loaded dynamically.");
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
    const counts = Object.entries(baseline.counts)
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
