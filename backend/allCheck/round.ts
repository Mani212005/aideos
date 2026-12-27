/**
 * File Description: One measured round of an all-check run, for one format or both. It backs up
 * film.json, renders the film natively, runs the deterministic `aideos review`, the export gate,
 * extracts stills every few seconds for the agent's own frame check, and writes a record the
 * agent reads (with an explicit advisory `judge: { status: "not-judged", advisory: true }` slot).
 * Every step is injectable so the logic runs in tests without rendering.
 * Inputs and outputs: film slug, format, and round index -> executed review round facts and checks.
 * Used by: backend/allCheck/index.ts, backend/filmCheck/worker.ts, backend/filmCheck/studioCheck.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { resolvePackageDir } from "../videoPackageLoader";
import { renderVideoForSlug, assertSlugDeliverable } from "./render";
import { gateProblems, runExportGate, type GateReport } from "../exportGate";
import { extractStill } from "../review/media";
import { probeVideo } from "../media/probe";
import { findSlugVideo, reviewVideo as measuredReview } from "../review/review";
import { formatInputs, reelForRender } from "../reelCut/store";
import { applyEvents, hashBytes, hashFileOrNull, readRecord } from "../filmAcceptance/store";
import type { AcceptanceEvent } from "../filmAcceptance/machine";
import type { ReviewReport } from "../review/types";
import {
  allCheckDir,
  AllCheckError,
  recordPath,
  roundDir,
  type AllCheckConfig,
  type CheckFormat,
  type FormatRoundRecord,
} from "./types";

/** The tools a round uses; the defaults are the real ones. */
export interface RoundDeps {
  render: (slug: string, format: CheckFormat) => Promise<string>;
  measure: (req: { target: string; film: string; words?: string; outDir: string }) => Promise<ReviewReport>;
  /** The export gate on one format of the film; the real round always has it. */
  gate?: (slug: string, format: CheckFormat) => Promise<GateReport>;
  durationOf: (video: string) => number;
  still: (video: string, t: number, out: string) => string | null;
  onProgress: (message: string) => void;
}

export function realRoundDeps(onProgress: (message: string) => void): RoundDeps {
  return {
    render: (slug, format) => {
      // The final videos come from this render, so refuse before it starts when music, sound effects or the end card is missing.
      assertSlugDeliverable(slug, format);
      return renderVideoForSlug(slug, format, onProgress);
    },
    measure: (req) => measuredReview({ target: req.target, film: req.film, words: req.words, outDir: req.outDir, onProgress }),
    gate: async (slug, format) => (await runExportGate({ target: slug, format, onProgress }))[0],
    durationOf: (video) => probeVideo(video).durationSec,
    still: extractStill,
    onProgress,
  };
}

// Feeds a saved round record to the acceptance machine as the render and measured events it stands for.
export function recordRoundAcceptance(slug: string, rec: FormatRoundRecord): void {
  const mp4Hash = hashFileOrNull(rec.videoPath);
  if (mp4Hash === null) return;
  const events: AcceptanceEvent[] = [{ type: "rendered", filmHash: rec.filmHash, mp4Hash, at: rec.createdAt }];
  if (!rec.measured.error && rec.measured.passed !== null) {
    events.push({ type: "measured", mp4Hash, passed: rec.measured.passed, gateFailures: rec.measured.gateFailures, at: rec.createdAt });
  }
  applyEvents(resolvePackageDir(slug), rec.format, events);
}

// Moves the acceptance record to match a round record whose checks all passed (accepted) or no longer do (revoked).
function settleRoundAcceptance(slug: string, rec: FormatRoundRecord): void {
  const mp4Hash = hashFileOrNull(rec.videoPath);
  if (mp4Hash === null) return;
  const pkg = resolvePackageDir(slug);
  // A run begun before the machine existed has no evidence yet: seed it once from the saved round, never from an older round over a newer one.
  if (readRecord(pkg, rec.format).state === "unreviewed") recordRoundAcceptance(slug, rec);
  const current = readRecord(pkg, rec.format);
  if (current.mp4Hash !== mp4Hash) return;
  // Records automated all-check acceptance only; owner watch approval lives strictly in videos/<slug>/owner-verdict.json and is never set here.
  if (rec.passed && current.measured?.passed && !current.approved) {
    applyEvents(pkg, rec.format, [{ type: "approved", mp4Hash, at: rec.createdAt }]);
  } else if (!rec.passed && current.state === "accepted") {
    applyEvents(pkg, rec.format, [{ type: "revoked", mp4Hash, at: new Date().toISOString() }]);
  }
}

// Reads the saved config of a run, or explains that all-check was not started for this video.
export function readConfig(slug: string): AllCheckConfig {
  const file = path.join(allCheckDir(slug), "config.json");
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as AllCheckConfig;
  } catch {
    throw new AllCheckError(`no all-check run is set up for "${slug}" (missing ${file}). Start one with: aideos all-check ${slug}`);
  }
}

// The highest round number that has a folder, or 0.
function latestRound(slug: string): number {
  const dir = allCheckDir(slug);
  if (!fs.existsSync(dir)) return 0;
  return fs
    .readdirSync(dir)
    .map((name) => /^round-(\d+)$/.exec(name)?.[1])
    .filter((n): n is string => Boolean(n))
    .reduce((max, n) => Math.max(max, Number(n)), 0);
}

// Reads every saved record of a run, ordered by round then format.
export function readRecords(slug: string): FormatRoundRecord[] {
  const out: FormatRoundRecord[] = [];
  for (let round = 1; round <= latestRound(slug); round++) {
    for (const format of ["long", "reel"] as const) {
      const file = recordPath(slug, round, format);
      if (fs.existsSync(file)) out.push(JSON.parse(fs.readFileSync(file, "utf8")) as FormatRoundRecord);
    }
  }
  return out;
}

// Decides whether a record passes and lists, in actionable words, everything that still fails.
export function evaluateRecord(
  rec: Omit<FormatRoundRecord, "passed" | "failing">,
): { passed: boolean; failing: string[] } {
  const failing: string[] = [];
  if (rec.measured.error) {
    failing.push(`the measured review could not run: ${rec.measured.error}`);
  } else if (rec.measured.passed !== true) {
    failing.push(`measured gates failed: ${rec.measured.gateFailures.join(", ") || "see the measured report"}`);
  }
  if (rec.exportGate?.error) failing.push(`the export gate could not run: ${rec.exportGate.error}`);
  else if (rec.exportGate && !rec.exportGate.finished) failing.push(...rec.exportGate.problems.map((problem) => `export gate: ${problem}`));
  if (rec.frameCheck.status === "pending") {
    failing.push(`frame check not recorded: look at the stills in ${rec.frameCheck.stillsDir}, then run aideos all-check frames`);
  } else if (rec.frameCheck.status === "issues") {
    for (const issue of rec.frameCheck.issues) failing.push(`frame check: ${issue}`);
  }
  return { passed: failing.length === 0, failing };
}

// Renders a record as the markdown the agent and the report read.
function recordMarkdown(rec: FormatRoundRecord): string {
  const lines = [
    `# Round ${rec.round} - ${rec.format} - ${rec.passed ? "PASSED" : "NOT PASSED"}`,
    ``,
    `- Measured checks: ${rec.measured.error ? `error: ${rec.measured.error}` : rec.measured.passed ? "pass" : `FAIL (${rec.measured.gateFailures.join(", ")})`}${rec.measured.softFailures.length ? `; soft failures: ${rec.measured.softFailures.join(", ")}` : ""}`,
  ];
  if (rec.exportGate) lines.push(`- Export gate: ${rec.exportGate.error ? `error: ${rec.exportGate.error}` : rec.exportGate.finished ? "finished" : "NOT FINISHED"}`);
  lines.push(`- Judge: ${rec.judge?.status ?? "not-judged"} (advisory only)`);
  lines.push(`- Frame check: ${rec.frameCheck.status}${rec.frameCheck.issues.length ? ` (${rec.frameCheck.issues.join("; ")})` : ""}`);
  lines.push(`- Video: ${rec.videoPath}`, `- Stills: ${rec.frameCheck.stillsDir} (${rec.frameCheck.stills.length})`, ``);
  if (rec.failing.length) lines.push(`## Still failing`, ...rec.failing.map((f) => `- ${f}`), ``);
  if (rec.measured.recommendations.length) lines.push(`## Measured recommendations`, ...rec.measured.recommendations.map((r) => `- ${r}`), ``);
  return lines.join("\n");
}

// Saves a record's JSON and markdown side by side.
function writeRecord(slug: string, rec: FormatRoundRecord): void {
  fs.mkdirSync(roundDir(slug, rec.round), { recursive: true });
  fs.writeFileSync(recordPath(slug, rec.round, rec.format), JSON.stringify(rec, null, 2) + "\n");
  fs.writeFileSync(recordPath(slug, rec.round, rec.format).replace(/\.json$/, ".md"), recordMarkdown(rec));
}

// Extracts stills every few seconds for the agent's frame check.
function extractStills(video: string, framesDir: string, everySec: number, deps: Pick<RoundDeps, "durationOf" | "still">): string[] {
  const duration = deps.durationOf(video);
  const names: string[] = [];
  for (let t = everySec / 2; t < duration; t += everySec) {
    const name = `frame-${String(Math.round(t)).padStart(4, "0")}s.jpg`;
    if (deps.still(video, Math.min(t, Math.max(0, duration - 0.1)), path.join(framesDir, name))) names.push(name);
  }
  return names;
}

/** Options of one measured round. */
export interface RoundRequest {
  slug: string;
  format: CheckFormat;
  /** Round number; a new round when omitted. */
  round?: number;
  /** Seconds between frame-check stills. */
  stillEverySec?: number;
  /** Measure the video already rendered instead of rendering again. */
  skipRender?: boolean;
}

/** Judges one drawn video of a film: the measured review, the export gate and the stills for the frame check. Every check of a film goes through here, so all of them judge the same. */
export async function measureVideo(
  { slug, format, round, dir, videoPath, filmHash, stillEverySec }: { slug: string; format: CheckFormat; round: number; dir: string; videoPath: string; filmHash: string; stillEverySec?: number },
  deps: Omit<RoundDeps, "render">,
): Promise<FormatRoundRecord> {
  const inputs = formatInputs(slug, format), filmFile = inputs.film;
  const wordsFile = inputs.words;
  const measuredDir = path.join(dir, `${format}-measured`);
  const measured: FormatRoundRecord["measured"] = { passed: null, gateFailures: [], softFailures: [], recommendations: [], reportPath: null };
  deps.onProgress(`[round ${round} ${format}] measured review`);
  try {
    const report = await deps.measure({ target: videoPath, film: filmFile, words: fs.existsSync(wordsFile) ? wordsFile : undefined, outDir: measuredDir });
    measured.passed = report.passed;
    measured.gateFailures = report.gateFailures;
    measured.softFailures = report.softFailures;
    measured.recommendations = report.recommendations;
    measured.reportPath = path.join(measuredDir, report.format === "reel" ? "review.reel.json" : "review.json");
  } catch (err) {
    measured.error = err instanceof Error ? err.message : String(err);
  }

  let exportGate: FormatRoundRecord["exportGate"];
  if (deps.gate) {
    deps.onProgress(`[round ${round} ${format}] export gate`);
    try {
      const report = await deps.gate(slug, format);
      exportGate = { finished: report.finished, problems: gateProblems(report) };
    } catch (err) {
      exportGate = { finished: false, problems: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  const framesDir = path.join(dir, `${format}-frames`);
  fs.rmSync(framesDir, { recursive: true, force: true });
  const stills = extractStills(videoPath, framesDir, Math.max(2, stillEverySec ?? 4), deps);

  const base: Omit<FormatRoundRecord, "passed" | "failing"> = {
    schema: "aideos.all-check.round/1",
    round,
    format,
    videoPath,
    filmHash,
    createdAt: new Date().toISOString(),
    judge: { status: "not-judged", advisory: true },
    measured,
    ...(exportGate ? { exportGate } : {}),
    frameCheck: { status: "pending", issues: [], stillsDir: framesDir, stills },
  };
  return { ...base, ...evaluateRecord(base) };
}

// Measures one format in one round and saves the record.
export async function runFormatRound(req: RoundRequest, round: number, _config: AllCheckConfig, deps: RoundDeps): Promise<FormatRoundRecord> {
  const { slug, format } = req;
  if (format === "reel" && req.skipRender) reelForRender(slug);
  const pkg = resolvePackageDir(slug);
  const inputs = formatInputs(slug, format);
  const filmFile = inputs.film;
  const dir = roundDir(slug, round);
  fs.mkdirSync(dir, { recursive: true });

  const backup = path.join(allCheckDir(slug), "backups", `film.round-${round}.json`);
  if (!fs.existsSync(backup)) {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(path.join(pkg, "film.json"), backup);
    const reelDir = path.join(pkg, "reel");
    if (fs.existsSync(reelDir)) fs.cpSync(reelDir, path.join(path.dirname(backup), `reel.round-${round}`), { recursive: true });
  }

  deps.onProgress(`[round ${round} ${format}] rendering ${slug}`);
  let rendered: string;
  if (req.skipRender) {
    const found = findSlugVideo(slug, format);
    if (!found) {
      throw new AllCheckError(`no rendered video for "${slug}": checked the title library, ${path.join(pkg, "renders")} and fallback out/`);
    }
    rendered = found;
  } else {
    rendered = await deps.render(slug, format);
  }
  if (!fs.existsSync(rendered)) throw new AllCheckError(`no rendered video at ${rendered}`);
  const videoPath = path.join(dir, `${format}.mp4`);
  fs.copyFileSync(rendered, videoPath);
  const renderSidecar = `${rendered}.render.json`;
  if (fs.existsSync(renderSidecar)) fs.copyFileSync(renderSidecar, `${videoPath}.render.json`);
  else fs.rmSync(`${videoPath}.render.json`, { force: true });

  const record = await measureVideo({ slug, format, round, dir, videoPath, filmHash: hashBytes(fs.readFileSync(filmFile)), stillEverySec: req.stillEverySec }, deps);
  writeRecord(slug, record);
  recordRoundAcceptance(slug, record);
  return record;
}

// Runs a measured round for one format or both, enforcing the round budget.
export async function runRound(
  req: { slug: string; format: CheckFormat | "both"; round?: number; stillEverySec?: number; skipRender?: boolean },
  deps: RoundDeps,
): Promise<FormatRoundRecord[]> {
  const config = readConfig(req.slug);
  const round = req.round ?? latestRound(req.slug) + 1;
  if (!Number.isInteger(round) || round < 1) throw new AllCheckError(`--round must be a positive whole number (got ${req.round})`);
  if (round > config.rounds) {
    throw new AllCheckError(`the round budget is spent (${config.rounds} rounds). Stop measuring and run: aideos all-check finish ${req.slug}`);
  }
  if (round === latestRound(req.slug) + 1 && round > 1) {
    const unchecked = readRecords(req.slug).filter((r) => r.round === round - 1 && r.frameCheck.status === "pending");
    if (unchecked.length) {
      throw new AllCheckError(
        `round ${round - 1} has no frame check yet. Open the stills (${unchecked.map((r) => r.frameCheck.stillsDir).join(", ")}) and record what you saw first: ` +
          `aideos all-check frames ${req.slug} --round ${round - 1} --format ${unchecked[0].format} --clean | --issue "<time>: <problem>"`,
      );
    }
  }
  const selected: CheckFormat[] = config.formats ?? ["long", "reel"];
  if (req.format !== "both" && !selected.includes(req.format)) {
    throw new AllCheckError(`${req.format} is outside the selected all-check formats (${selected.join(", ")})`);
  }
  const formats = req.format === "both" ? selected : [req.format];
  const records: FormatRoundRecord[] = [];
  for (const format of formats) {
    records.push(await runFormatRound({ ...req, format }, round, config, deps));
  }
  return records;
}

// Records the agent's frame check of one format in one round and re-evaluates the record.
export function recordFrameCheck(req: { slug: string; round: number; format: CheckFormat; issues: string[] }): FormatRoundRecord {
  readConfig(req.slug);
  const file = recordPath(req.slug, req.round, req.format);
  if (!fs.existsSync(file)) throw new AllCheckError(`no ${req.format} record for round ${req.round}: run aideos all-check round first`);
  const rec = JSON.parse(fs.readFileSync(file, "utf8")) as FormatRoundRecord;
  const issues = req.issues.map((i) => i.trim()).filter(Boolean);
  rec.frameCheck = { ...rec.frameCheck, status: issues.length ? "issues" : "clean", issues, recordedAt: new Date().toISOString() };
  const evaluated = evaluateRecord(rec);
  const updated: FormatRoundRecord = { ...rec, ...evaluated };
  writeRecord(req.slug, updated);
  settleRoundAcceptance(req.slug, updated);
  return updated;
}
