/**
 * File Description: Pure helpers for Studio Test Swim: untrusted agent text sanitization (stripping markup, secrets and home paths), honest remaining-time estimation, sleep-gap detection, and mapping real measured ReviewReport and export-gate findings into plain filmmaker problems.
 * Inputs and outputs: raw agent lines, timing history, review reports and gate findings -> safe plain text, time estimates and TestSwimProblem items.
 * Used by: backend/filmCheck/testSwimRunner.ts, backend/filmCheck/studioCheck.ts, backend/filmCheck/testSwim.test.ts.
 */

import type { Job } from "../agentRun/connectionTypes";
import type { CriterionResult, ReviewReport } from "../review/types";
import type {
  CheckStepKey,
  TestSwimAgentNote,
  TestSwimEstimate,
  TestSwimProblem,
  TestSwimStepItem,
} from "./testSwimTypes";

/** Wall-clock jump (ms) treated as laptop sleep during a running swim. */
const SLEEP_GAP_MS = 15_000;

/** Stored timing calibration on this Mac. */
export interface SwimTimingRecord {
  schema: "aideos.test-swim-timing/1";
  samples: number;
  secPerFilmSec: number;
  updatedAt: string;
}

const MAX_AGENT_LINE_CHARS = 280;

// Patterns that could carry credentials, tokens, or local user home paths in untrusted agent output.
const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]{6,}/gi,
];

const HOME_PATH_PATTERNS: ReadonlyArray<RegExp> = [
  /\/Users\/[^/\s"'`]+/g,
  /\/home\/[^/\s"'`]+/g,
  /[A-Za-z]:\\Users\\[^\\\s"'`]+/g,
];

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if ((code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      out += " ";
    } else {
      out += input[i];
    }
  }
  return out;
}

/** Turns untrusted agent output into safe plain text: no HTML tags, no control chars, no secrets or keys, no local home paths. */
export function sanitizeAgentText(raw: string): string {
  let text = stripControlChars(raw.replace(/<[^>]*>/g, "")).replace(/[\u2014\u2013]/g, "-");
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, "[redacted]");
  for (const pattern of HOME_PATH_PATTERNS) text = text.replace(pattern, "~");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > MAX_AGENT_LINE_CHARS) return `${text.slice(0, MAX_AGENT_LINE_CHARS - 3).trimEnd()}...`;
  return text;
}

/** True when the system wall clock jumped far enough to indicate laptop sleep. */
export function detectSleepGap(lastWallMs: number, nowWallMs: number): boolean {
  return Number.isFinite(lastWallMs) && Number.isFinite(nowWallMs) && nowWallMs - lastWallMs >= SLEEP_GAP_MS;
}

/** Updates the exponential moving average of wall seconds per film second from one finished run. */
export function nextTimingRecord(
  previous: SwimTimingRecord | null,
  filmDurationSec: number,
  elapsedSec: number,
  nowIso: string,
): SwimTimingRecord {
  const safeDur = Math.max(5, filmDurationSec);
  const measuredRate = Math.max(0.1, Math.min(8, elapsedSec / safeDur));
  if (!previous || previous.samples <= 0) {
    return { schema: "aideos.test-swim-timing/1", samples: 1, secPerFilmSec: Number(measuredRate.toFixed(3)), updatedAt: nowIso };
  }
  const weight = Math.min(0.4, 1 / (previous.samples + 1));
  const blended = previous.secPerFilmSec * (1 - weight) + measuredRate * weight;
  return {
    schema: "aideos.test-swim-timing/1",
    samples: previous.samples + 1,
    secPerFilmSec: Number(blended.toFixed(3)),
    updatedAt: nowIso,
  };
}

/** Computes an honest remaining-time estimate from real film length, saved Mac timing, and current run progress. Never invents a guess when no saved timing or measured pace exists yet. */
export function estimateRemainingSec(input: {
  durationSec: number;
  percent: number;
  elapsedSec: number;
  timing: SwimTimingRecord | null;
}): TestSwimEstimate {
  const safeDur = Math.max(10, input.durationSec || 60);
  const pct = Math.max(0, Math.min(100, input.percent));
  if (pct >= 100) {
    return { seconds: 0, approximate: false };
  }

  const hasSavedTiming = Boolean(input.timing && input.timing.samples >= 1);
  if (!hasSavedTiming) {
    if (pct < 12 || input.elapsedSec < 4) {
      return { seconds: null, approximate: true };
    }
    const frac = pct / 100;
    const liveRemaining = Math.max(1, Math.round(input.elapsedSec * ((1 - frac) / frac)));
    return { seconds: liveRemaining, approximate: frac < 0.35 };
  }

  const baselineTotal = Math.max(12, Math.round(safeDur * input.timing!.secPerFilmSec));
  if (pct <= 0 || input.elapsedSec < 3) {
    return { seconds: baselineTotal, approximate: false };
  }
  const frac = pct / 100;
  const liveRemaining = input.elapsedSec * ((1 - frac) / frac);
  const priorRemaining = baselineTotal * (1 - frac);
  // Early in the run, lean more on prior rate; as real progress accumulates, trust live rate.
  const liveWeight = Math.min(0.85, Math.max(0, (frac - 0.06) / 0.35));
  const seconds = Math.max(1, Math.round(liveRemaining * liveWeight + priorRemaining * (1 - liveWeight)));
  return { seconds, approximate: false };
}

/** Plain-English step labels for the compact "See the checks" rail. */
const STEP_LABELS: ReadonlyArray<{ key: CheckStepKey; label: string }> = [
  { key: "render", label: "Preview" },
  { key: "layout", label: "Background" },
  { key: "camera", label: "Camera" },
  { key: "captions", label: "Captions" },
  { key: "overlaps", label: "Overlaps" },
  { key: "voice", label: "Voice" },
  { key: "gate", label: "Pace & sound" },
  { key: "stills", label: "Stills" },
  { key: "agent", label: "Picture look" },
];

/** Builds the initial step rail before a run starts. */
export function initialSteps(): TestSwimStepItem[] {
  return STEP_LABELS.map(({ key, label }) => ({ key, label, state: "pending" }));
}

const JOB_LABEL: Record<Job, string> = {
  orchestrator: "Let Lead fix it",
  script: "Let Words fix it",
  pictures: "Let Pictures fix it",
  flow: "Let Movement fix it",
  review: "Let Check look",
};

// Maps a rubric criterion key to the right team role and plain-English heading.
function criterionMeta(key: string): { title: string; fixJob: Job } {
  switch (key) {
    case "persistent-stage":
      return { title: "The background clears unexpectedly", fixJob: "pictures" };
    case "camera":
      return { title: "Camera movement feels jerky or too fast", fixJob: "flow" };
    case "captions":
      return { title: "Captions are missing or outside the safe area", fixJob: "pictures" };
    case "readability":
      return { title: "On-screen text is too small or faint to read", fixJob: "pictures" };
    case "overlap":
      return { title: "Text overlaps other text on screen", fixJob: "pictures" };
    case "audio-sync":
      return { title: "Voice and captions drift out of sync", fixJob: "flow" };
    case "pacing":
      return { title: "The picture holds still for too long", fixJob: "flow" };
    case "loudness":
      return { title: "Sound level needs balancing", fixJob: "flow" };
    case "narration-flow":
    case "narration-script":
      return { title: "Check the narration pacing", fixJob: "script" };
    case "reel-length":
      return { title: "This tall cut runs longer than the short limit", fixJob: "script" };
    case "hook":
      return { title: "The opening needs a stronger start", fixJob: "flow" };
    default:
      return { title: "Something needs a look before export", fixJob: "orchestrator" };
  }
}

// Formats seconds into m:ss for plain problem headings.
function formatSec(sec: number): string {
  const whole = Math.max(0, Math.round(sec));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

// Extracts the first timestamp in seconds mentioned in an export-gate sentence (for example "at 14.2s" or "at 0:14").
function extractMomentFromSentence(sentence: string): number | null {
  const mmss = /\b(\d+):([0-5]\d)\b/.exec(sentence);
  if (mmss) return Number(mmss[1]) * 60 + Number(mmss[2]);
  const secs = /\b(?:at|around|from)\s+(\d+(?:\.\d+)?)\s*s\b/i.exec(sentence);
  if (secs) return Number(secs[1]);
  return null;
}

/** Parses one untrusted agent observation line using ONLY the strict OK / PROBLEM / NOTE prefix; anything else is a plain note, never a problem. */
export function parseAgentObservation(raw: string, id: string): TestSwimAgentNote | null {
  const clean = sanitizeAgentText(raw);
  if (!clean) return null;
  const structured = /^(OK|PROBLEM|NOTE)\s+(?:(\d{1,2}):([0-5]\d)|-)\s+(.+)$/i.exec(clean);
  if (structured) {
    const tag = structured[1].toUpperCase();
    const momentSec = structured[2] !== undefined ? Number(structured[2]) * 60 + Number(structured[3]) : null;
    const text = structured[4].trim();
    if (!text) return null;
    return { id, momentSec, text, kind: tag === "PROBLEM" ? "flag" : tag === "OK" ? "ok" : "note" };
  }
  const colonForm = /^(OK|PROBLEM|NOTE)\s*[:|-]\s*(.+)$/i.exec(clean);
  if (colonForm) {
    const tag = colonForm[1].toUpperCase();
    const body = colonForm[2].trim();
    if (!body) return null;
    const ts = /\b(\d{1,2}):([0-5]\d)\b/.exec(body);
    const momentSec = ts ? Number(ts[1]) * 60 + Number(ts[2]) : null;
    return { id, momentSec, text: body, kind: tag === "PROBLEM" ? "flag" : tag === "OK" ? "ok" : "note" };
  }
  const ts = /\b(\d{1,2}):([0-5]\d)\b/.exec(clean);
  const momentSec = ts ? Number(ts[1]) * 60 + Number(ts[2]) : null;
  return { id, momentSec, text: clean, kind: "note" };
}

/** Collects fallback final output lines through the exact same parser/sanitizer as streamed lines without duplicating already-streamed text. */
export function appendFallbackAgentOutput(
  existing: readonly TestSwimAgentNote[],
  finalOutput: string,
  maxMessages: number,
  onAdded?: (note: TestSwimAgentNote) => void,
): TestSwimAgentNote[] {
  if (existing.length > 0 || !finalOutput.trim()) return [...existing];
  const out = [...existing];
  const seen = new Set(existing.map((m) => m.text.toLowerCase()));
  let seq = existing.length;
  for (const rawLine of finalOutput.split("\n")) {
    if (out.length >= maxMessages) break;
    const note = parseAgentObservation(rawLine, `agent-${++seq}`);
    if (!note) continue;
    const key = note.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(note);
    onAdded?.(note);
  }
  return out;
}

/** One summarized step from a finished measured ReviewReport; skipped stays skipped, never done. */
export interface StepSummary {
  state: "done" | "failed" | "skipped";
  detail: string;
}

function summarizeSingleCriterion(
  criterion: CriterionResult | undefined,
  passDetail: string,
  missingDetail: string,
): StepSummary {
  if (!criterion) return { state: "skipped", detail: missingDetail };
  if (criterion.status === "fail") return { state: "failed", detail: criterion.summary };
  if (criterion.status === "skipped") return { state: "skipped", detail: criterion.summary || missingDetail };
  return { state: "done", detail: passDetail };
}

/** Builds plain-English measured summary pills from a finished ReviewReport (honest counts and statuses; skipped is never ticked as done). */
export function summarizeMeasuredReport(report: ReviewReport | null, gateFinished: boolean | null): Partial<Record<CheckStepKey, StepSummary>> {
  const out: Partial<Record<CheckStepKey, StepSummary>> = {};
  if (report) {
    const byKey = new Map<string, CriterionResult>(report.criteria.map((c) => [c.key, c]));
    out.layout = summarizeSingleCriterion(byKey.get("persistent-stage"), "Steady background", "Background check skipped");
    out.camera = summarizeSingleCriterion(byKey.get("camera"), "Smooth moves", "Camera check skipped");

    const cap = byKey.get("captions");
    const read = byKey.get("readability");
    const capFailed = cap?.status === "fail";
    const readFailed = read?.status === "fail";
    const capPassed = cap?.status === "pass";
    const readPassed = read?.status === "pass";
    const frameCount = typeof cap?.metrics?.samples === "number"
      ? cap.metrics.samples
      : typeof read?.metrics?.samples === "number"
        ? read.metrics.samples
        : 0;
    if (capFailed || readFailed) {
      out.captions = {
        state: "failed",
        detail: (capFailed ? cap?.summary : read?.summary) ?? "Caption issue",
      };
    } else if (!capPassed && !readPassed) {
      out.captions = {
        state: "skipped",
        detail: cap?.summary || read?.summary || "Text reading did not run on this Mac",
      };
    } else if (capPassed && !readPassed) {
      out.captions = {
        state: "done",
        detail: frameCount > 0 ? `${frameCount} frames checked; text size skipped` : "Captions checked; text size skipped",
      };
    } else if (!capPassed && readPassed) {
      out.captions = {
        state: "done",
        detail: frameCount > 0 ? `${frameCount} frames checked for text clarity` : "Text clarity checked",
      };
    } else {
      out.captions = {
        state: "done",
        detail: frameCount > 0 ? `${frameCount} frames checked, captions clear` : "Captions clear",
      };
    }

    out.overlaps = summarizeSingleCriterion(byKey.get("overlap"), "No overlaps", "Overlap check skipped");
    out.voice = summarizeSingleCriterion(byKey.get("audio-sync"), "Voice in sync", "Voice sync check skipped");
  }
  if (gateFinished !== null) {
    out.gate = { state: gateFinished ? "done" : "failed", detail: gateFinished ? "Pace & sound clear" : "Needs attention" };
  }
  return out;
}

function faultAlreadyCovered(fault: string, existing: readonly TestSwimProblem[]): boolean {
  const norm = fault.toLowerCase().replace(/^export gate:\s*/i, "").trim();
  if (!norm) return true;
  return existing.some((p) => {
    const hay = `${p.criterion} ${p.title} ${p.detail}`.toLowerCase();
    return hay.includes(norm) || norm.includes(p.criterion.toLowerCase()) || norm.includes(p.detail.toLowerCase());
  });
}

/** Turns real ReviewReport failures, export-gate problems, and any unmatched outcome.faults into plain-English TestSwimProblems. */
export function buildProblemsFromResults(input: {
  report: ReviewReport | null;
  exportGateProblems: readonly string[];
  faults?: readonly string[];
  stillUrlFor: (evidenceFrame: string) => string | undefined;
}): TestSwimProblem[] {
  const list: TestSwimProblem[] = [];

  if (input.report) {
    for (const criterion of input.report.criteria) {
      if (criterion.status !== "fail") continue;
      const meta = criterionMeta(criterion.key);
      const firstEv = criterion.evidence[0];
      const momentSec = firstEv ? Number(firstEv.t.toFixed(1)) : null;
      const atSuffix = momentSec !== null ? ` at ${formatSec(momentSec)}` : "";
      const stillUrl = firstEv?.frame ? input.stillUrlFor(firstEv.frame) : undefined;
      list.push({
        id: `review-${criterion.key}`,
        criterion: criterion.key,
        blocks: criterion.gate,
        momentSec,
        title: `${meta.title}${atSuffix}`,
        detail: criterion.fix || firstEv?.note || criterion.summary,
        fixJob: meta.fixJob,
        fixLabel: JOB_LABEL[meta.fixJob],
        ...(stillUrl ? { stillUrl } : {}),
      });
    }
  }

  input.exportGateProblems.forEach((sentence, idx) => {
    const clean = sentence.replace(/^export gate:\s*/i, "").trim();
    if (!clean) return;
    const momentSec = extractMomentFromSentence(clean);
    const lower = clean.toLowerCase();
    const fixJob: Job = /call to action|cta|spoken|word/.test(lower)
      ? "script"
      : /sound|music|effect|mix|loud|dB/.test(lower)
        ? "flow"
        : /pace|cut|3 second|visual/.test(lower)
          ? "flow"
          : "orchestrator";
    list.push({
      id: `gate-${idx + 1}`,
      criterion: "export-gate",
      blocks: true,
      momentSec,
      title: clean.length > 92 ? `${clean.slice(0, 89).trimEnd()}...` : clean,
      detail: clean,
      fixJob,
      fixLabel: JOB_LABEL[fixJob],
    });
  });

  // Never allow a silent false green: every unmatched fault in outcome.faults becomes a blocking problem.
  let faultIndex = 0;
  for (const rawFault of input.faults ?? []) {
    const clean = sanitizeAgentText(rawFault);
    if (!clean || faultAlreadyCovered(clean, list)) continue;
    faultIndex += 1;
    const momentSec = extractMomentFromSentence(clean);
    list.push({
      id: `fault-${faultIndex}`,
      criterion: "check-fault",
      blocks: true,
      momentSec,
      title: clean.length > 92 ? `${clean.slice(0, 89).trimEnd()}...` : clean,
      detail: clean,
      fixJob: "orchestrator",
      fixLabel: JOB_LABEL.orchestrator,
    });
  }

  // Put blocking problems before advice so the fish always shows what stops export first.
  return list.sort((a, b) => Number(b.blocks) - Number(a.blocks));
}
