/**
 * File Description: Lasting per-film JSONL run log writer, reader, and timing summarizer. Every agent run appends structured events (start, model, effort, tool calls with start/end/result, silence gaps, retries, limits, tokens when reported, and end/reason) directly to videos/<film>/runs/run-log.jsonl via single-line append without taking the film lock, rotating at 5 MB while keeping one older file.
 * Inputs and outputs: film id and run lifecycle events -> videos/<film>/runs/run-log.jsonl (+ optional run-log.prev.jsonl); JSONL entries -> structured timing summaries and plain terminal output.
 * Used by: backend/team/studioTeam.ts, backend/agentRun/runner.ts, backend/agentBridge/runLogCli.ts, backend/agentBridge/runLog.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { AgentId, Job, RunStop } from "../agentRun/connectionTypes";
import type { RunEvent, RunOutcome, RunTokens } from "../agentRun/driver";
import { isToolResultError } from "../agentRun/toolResultError";
import { FILM_ID, packageDir } from "../pipeline/filmStore";
import { redactRecord, redactText } from "./redact";

/** Schema tag written on every JSONL line. */
export const RUN_LOG_SCHEMA = "aideos.runlog/1";

/** Gap between events (ms) after which a silence entry is recorded in the run log. */
const RUN_LOG_SILENCE_MS = 45_000;

/** Max size of run-log.jsonl before rotating to run-log.prev.jsonl (keeps one older file). */
const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;

type RunLimitKind = "timeout" | "idle_timeout" | "allowance" | "max_tokens" | "disk" | "other";

interface RunLogBase {
  schema: typeof RUN_LOG_SCHEMA;
  at: string;
  film: string;
  runId: string;
  wishId?: string;
  job?: Job;
}

export type RunLogEntry =
  | (RunLogBase & {
      type: "run_start";
      source: "team" | "chat" | "task";
      agent: AgentId;
      model?: string;
      effort?: string;
      timeoutMs?: number;
      idleTimeoutMs?: number;
      attempt?: number;
    })
  | (RunLogBase & {
      type: "step_start";
      stepId: string;
      name: string;
      args?: Record<string, unknown>;
    })
  | (RunLogBase & {
      type: "tool_call";
      toolId: string;
      tool: string;
      status: "done" | "failed" | "blocked";
      startedAt: string;
      endedAt: string;
      durationMs: number;
      args?: Record<string, unknown>;
      result?: string;
      error?: string;
    })
  | (RunLogBase & {
      type: "silence";
      silenceSec: number;
      note: string;
    })
  | (RunLogBase & {
      type: "retry";
      attempt: number;
      reason: string;
    })
  | (RunLogBase & {
      type: "limit";
      kind: RunLimitKind;
      detail: string;
    })
  | (RunLogBase & {
      type: "tokens";
      tokens: RunTokens;
    })
  | (RunLogBase & {
      type: "run_end";
      ok: boolean;
      stop: RunStop;
      reason: string;
      durationMs: number;
      exitCode: number | null;
      tokens?: RunTokens;
    });

/** Resolves the private lasting JSONL log file inside a film package, or null if the film id is invalid. */
export function runLogPath(film: string): string | null {
  if (!FILM_ID.test(film)) return null;
  return path.join(packageDir(film), "runs", "run-log.jsonl");
}

// Companion older log file kept across one rotation so disk usage stays bounded.
function prevRunLogPath(file: string): string {
  return path.join(path.dirname(file), "run-log.prev.jsonl");
}

// Appends one JSONL line directly without holding the film lock, rotating to one older file once maxBytes is reached.
function appendRunLogEntry(film: string, entry: RunLogEntry, maxBytes = DEFAULT_MAX_LOG_BYTES): boolean {
  const file = runLogPath(film);
  if (!file) return false;
  const pkgDir = packageDir(film);
  if (!fs.existsSync(pkgDir)) return false;
  const line = `${JSON.stringify(entry)}\n`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      const stat = fs.statSync(file);
      if (stat.size >= maxBytes) {
        fs.renameSync(file, prevRunLogPath(file));
      }
    } catch {
      // File does not exist yet or was just rotated by another writer; append creates it cleanly.
    }
    fs.appendFileSync(file, line, "utf8");
    return true;
  } catch (error) {
    console.error(`[runLog] could not write run log for ${film}`, error);
    return false;
  }
}

// Parses valid JSONL entries from one log file, skipping blank or broken lines safely.
function parseLogFile(file: string, out: RunLogEntry[]): void {
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, "utf8");
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<RunLogEntry>;
      if (parsed && parsed.schema === RUN_LOG_SCHEMA && typeof parsed.type === "string" && typeof parsed.runId === "string") {
        out.push(parsed as RunLogEntry);
      }
    } catch {
      // Skip any malformed or interrupted line without failing the rest of the log.
    }
  }
}

/** Reads every valid JSONL entry from a film's lasting run log (previous rotated file first, then current). */
export function readRunLog(film: string): RunLogEntry[] {
  const file = runLogPath(film);
  if (!file) return [];
  const entries: RunLogEntry[] = [];
  parseLogFile(prevRunLogPath(file), entries);
  parseLogFile(file, entries);
  return entries;
}

export interface OpenRunLogInput {
  film: string;
  runId: string;
  wishId?: string;
  job?: Job;
  source: "team" | "chat" | "task";
  agent: AgentId;
  model?: string;
  effort?: string;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  attempt?: number;
  silenceMs?: number;
  maxBytes?: number;
  now?: () => string;
}

export interface RunLogSession {
  onEvent: (event: RunEvent) => void;
  recordRetry: (reason: string, attempt?: number) => void;
  recordLimit: (kind: RunLimitKind, detail: string) => void;
  finish: (outcome: Pick<RunOutcome, "ok" | "stop" | "exitCode" | "output" | "errorText" | "hint" | "tokens"> & { cancelled?: boolean }) => void;
}

interface OpenTool {
  id: string;
  name: string;
  startedAt: string;
  args?: Record<string, unknown>;
}

// Classifies a failed outcome into a structured limit entry when a run hit a time, quota, token, or disk limit.
function detectLimit(
  outcome: Pick<RunOutcome, "ok" | "stop" | "output" | "errorText" | "hint">,
): { kind: RunLimitKind; detail: string } | null {
  if (outcome.ok) return null;
  const text = `${outcome.hint ?? ""} ${outcome.errorText ?? ""} ${outcome.output ?? ""}`;
  if (outcome.stop === "timeout") {
    const silent = /went silent|idle/i.test(text);
    return {
      kind: silent ? "idle_timeout" : "timeout",
      detail: redactText(outcome.hint || outcome.errorText || "The run stopped at its time or silence limit.", 300),
    };
  }
  if (outcome.stop === "max_tokens") {
    return { kind: "max_tokens", detail: "The model hit its maximum token limit." };
  }
  if (/usage limit|allowance|quota|rate limit|free-limit|\b429\b/i.test(text)) {
    return {
      kind: "allowance",
      detail: redactText(outcome.hint || outcome.errorText || "The maker's usage limit was reached.", 300),
    };
  }
  if (/disk full|no room|enospc/i.test(text)) {
    return { kind: "disk", detail: "Disk space ran out." };
  }
  return null;
}

/** Starts a structured JSONL log session for one model run and records every tool call, silence gap, retry, limit, and token total. */
export function openRunLogSession(input: OpenRunLogInput): RunLogSession {
  const clock = input.now ?? (() => new Date().toISOString());
  const silenceThresholdMs = input.silenceMs ?? RUN_LOG_SILENCE_MS;
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
  const startedAt = clock();
  let lastEventMs = Date.parse(startedAt);
  let retryCount = input.attempt ?? 1;
  let lastTokens: RunTokens | undefined;
  let ended = false;
  const openTools = new Map<string, OpenTool>();
  let blockedSeq = 0;

  const base = (at = clock()): RunLogBase => ({
    schema: RUN_LOG_SCHEMA,
    at,
    film: input.film,
    runId: input.runId,
    ...(input.wishId ? { wishId: input.wishId } : {}),
    ...(input.job ? { job: input.job } : {}),
  });

  const write = (entry: RunLogEntry): void => {
    appendRunLogEntry(input.film, entry, maxBytes);
  };

  const noteActivity = (at: string): void => {
    const nowMs = Date.parse(at);
    if (Number.isFinite(nowMs) && Number.isFinite(lastEventMs)) {
      const gapMs = nowMs - lastEventMs;
      if (gapMs >= silenceThresholdMs) {
        write({
          ...base(at),
          type: "silence",
          silenceSec: Math.round(gapMs / 1000),
          note: `No events from the model for ${Math.round(gapMs / 1000)}s.`,
        });
      }
      lastEventMs = nowMs;
    }
  };

  write({
    ...base(startedAt),
    type: "run_start",
    source: input.source,
    agent: input.agent,
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {}),
    ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
  });

  return {
    onEvent(event) {
      if (ended) return;
      const at = clock();
      noteActivity(at);

      if (event.type === "tokens") {
        lastTokens = { ...lastTokens, ...event.tokens };
        write({
          ...base(at),
          type: "tokens",
          tokens: event.tokens,
        });
        return;
      }

      if (event.type === "tool") {
        const existing = openTools.get(event.id);
        if (event.status === "pending" || event.status === "in_progress") {
          if (!existing) {
            const args = redactRecord(event.input);
            openTools.set(event.id, { id: event.id, name: event.title, startedAt: at, args });
            write({
              ...base(at),
              type: "step_start",
              stepId: event.id,
              name: event.title,
              ...(args ? { args } : {}),
            });
          } else if (event.input && !existing.args) {
            existing.args = redactRecord(event.input);
          }
          return;
        }
        const toolStart = existing?.startedAt ?? at;
        const durationMs = Math.max(0, Date.parse(at) - Date.parse(toolStart));
        const status: "done" | "failed" =
          event.status === "failed" || (event.status === "completed" && isToolResultError(event.output))
            ? "failed"
            : "done";
        const resultText = event.output ? redactText(event.output) : undefined;
        const args = existing?.args ?? redactRecord(event.input);
        openTools.delete(event.id);
        write({
          ...base(at),
          type: "tool_call",
          toolId: event.id,
          tool: event.title || existing?.name || "tool",
          status,
          startedAt: toolStart,
          endedAt: at,
          durationMs,
          ...(args ? { args } : {}),
          ...(resultText ? (status === "failed" ? { error: resultText } : { result: resultText }) : {}),
        });
        return;
      }

      if (event.type === "blocked") {
        const toolId = `blocked-${++blockedSeq}`;
        write({
          ...base(at),
          type: "tool_call",
          toolId,
          tool: event.title,
          status: "blocked",
          startedAt: at,
          endedAt: at,
          durationMs: 0,
          error: "Blocked outside this film's allowed tools.",
        });
      }
    },

    recordRetry(reason, attempt) {
      if (ended) return;
      retryCount = attempt ?? retryCount + 1;
      write({
        ...base(),
        type: "retry",
        attempt: retryCount,
        reason: redactText(reason, 300),
      });
    },

    recordLimit(kind, detail) {
      if (ended) return;
      write({
        ...base(),
        type: "limit",
        kind,
        detail: redactText(detail, 300),
      });
    },

    finish(outcome) {
      if (ended) return;
      ended = true;
      const at = clock();
      noteActivity(at);

      // Close any tool calls still open when a run aborts or times out.
      for (const tool of openTools.values()) {
        const durationMs = Math.max(0, Date.parse(at) - Date.parse(tool.startedAt));
        write({
          ...base(at),
          type: "tool_call",
          toolId: tool.id,
          tool: tool.name,
          status: "failed",
          startedAt: tool.startedAt,
          endedAt: at,
          durationMs,
          ...(tool.args ? { args: tool.args } : {}),
          error: "Ended before tool finished.",
        });
      }
      openTools.clear();

      const tokens = outcome.tokens ?? lastTokens;
      if (outcome.tokens) {
        write({
          ...base(at),
          type: "tokens",
          tokens: outcome.tokens,
        });
      }

      const limit = detectLimit(outcome);
      if (limit) {
        write({
          ...base(at),
          type: "limit",
          kind: limit.kind,
          detail: limit.detail,
        });
      }

      const durationMs = Math.max(0, Date.parse(at) - Date.parse(startedAt));
      const reason = outcome.cancelled
        ? "cancelled"
        : outcome.ok
          ? "completed"
          : redactText(outcome.hint || outcome.errorText || outcome.stop || "failed", 300);

      write({
        ...base(at),
        type: "run_end",
        ok: outcome.ok && !outcome.cancelled,
        stop: outcome.cancelled ? "cancelled" : outcome.stop,
        reason,
        durationMs,
        exitCode: outcome.exitCode,
        ...(tokens ? { tokens } : {}),
      });
    },
  };
}

interface ToolTimingSummary {
  tool: string;
  count: number;
  failed: number;
  blocked: number;
  totalMs: number;
}

export interface RunTimingSummary {
  runId: string;
  wishId?: string;
  job?: Job;
  source?: "team" | "chat" | "task";
  agent?: AgentId;
  model?: string;
  effort?: string;
  startedAt: string;
  endedAt?: string;
  durationMs: number;
  toolTimeMs: number;
  thinkingAndWaitMs: number;
  silenceCount: number;
  silenceTotalSec: number;
  longestSilenceSec: number;
  retries: number;
  limits: Array<{ kind: RunLimitKind; detail: string }>;
  ok?: boolean;
  stop?: RunStop;
  reason?: string;
  tokens?: RunTokens;
  tools: ToolTimingSummary[];
}

/** Summarizes where the time of each recorded run went (oldest to newest). */
export function summarizeRunLog(entries: readonly RunLogEntry[], filterRunId?: string): RunTimingSummary[] {
  const grouped = new Map<string, RunLogEntry[]>();
  for (const entry of entries) {
    if (filterRunId && entry.runId !== filterRunId) continue;
    const list = grouped.get(entry.runId) ?? [];
    list.push(entry);
    grouped.set(entry.runId, list);
  }

  const summaries: RunTimingSummary[] = [];
  for (const [runId, list] of grouped) {
    const first = list[0];
    const start = list.find((e): e is Extract<RunLogEntry, { type: "run_start" }> => e.type === "run_start");
    const end = [...list].reverse().find((e): e is Extract<RunLogEntry, { type: "run_end" }> => e.type === "run_end");
    const startedAt = start?.at ?? first.at;
    const endedAt = end?.at ?? list[list.length - 1]?.at;
    const durationMs = end?.durationMs ?? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt));

    const toolMap = new Map<string, ToolTimingSummary>();
    let toolTimeMs = 0;
    let silenceCount = 0;
    let silenceTotalSec = 0;
    let longestSilenceSec = 0;
    let retries = 0;
    const limits: Array<{ kind: RunLimitKind; detail: string }> = [];
    let tokens: RunTokens | undefined = end?.tokens;

    for (const entry of list) {
      if (entry.type === "tool_call") {
        toolTimeMs += entry.durationMs;
        const agg = toolMap.get(entry.tool) ?? { tool: entry.tool, count: 0, failed: 0, blocked: 0, totalMs: 0 };
        agg.count += 1;
        agg.totalMs += entry.durationMs;
        if (entry.status === "failed") agg.failed += 1;
        if (entry.status === "blocked") agg.blocked += 1;
        toolMap.set(entry.tool, agg);
      } else if (entry.type === "silence") {
        silenceCount += 1;
        silenceTotalSec += entry.silenceSec;
        if (entry.silenceSec > longestSilenceSec) longestSilenceSec = entry.silenceSec;
      } else if (entry.type === "retry") {
        retries += 1;
      } else if (entry.type === "limit") {
        limits.push({ kind: entry.kind, detail: entry.detail });
      } else if (entry.type === "tokens") {
        tokens = { ...tokens, ...entry.tokens };
      }
    }

    const tools = [...toolMap.values()].sort((a, b) => b.totalMs - a.totalMs);
    summaries.push({
      runId,
      ...(first.wishId ? { wishId: first.wishId } : {}),
      ...(first.job ? { job: first.job } : {}),
      ...(start?.source ? { source: start.source } : {}),
      ...(start?.agent ? { agent: start.agent } : {}),
      ...(start?.model ? { model: start.model } : {}),
      ...(start?.effort ? { effort: start.effort } : {}),
      startedAt,
      ...(endedAt ? { endedAt } : {}),
      durationMs,
      toolTimeMs,
      thinkingAndWaitMs: Math.max(0, durationMs - toolTimeMs),
      silenceCount,
      silenceTotalSec,
      longestSilenceSec,
      retries,
      limits,
      ...(end ? { ok: end.ok, stop: end.stop, reason: end.reason } : {}),
      ...(tokens ? { tokens } : {}),
      tools,
    });
  }
  return summaries;
}

// Formats milliseconds cleanly as e.g. "0s", "14s", "2m 18s", "1h 04m".
function formatMs(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${String(remMins).padStart(2, "0")}m`;
}

// Formats token totals when the maker reported any.
function formatTokens(tokens: RunTokens | undefined): string | null {
  if (!tokens) return null;
  const parts: string[] = [];
  if (tokens.inputTokens !== undefined) parts.push(`in ${tokens.inputTokens.toLocaleString("en-US")}`);
  if (tokens.outputTokens !== undefined) parts.push(`out ${tokens.outputTokens.toLocaleString("en-US")}`);
  if (tokens.thinkingTokens !== undefined) parts.push(`thinking ${tokens.thinkingTokens.toLocaleString("en-US")}`);
  if (tokens.cachedTokens !== undefined) parts.push(`cached ${tokens.cachedTokens.toLocaleString("en-US")}`);
  if (parts.length === 0 && tokens.totalTokens !== undefined) parts.push(`total ${tokens.totalTokens.toLocaleString("en-US")}`);
  return parts.length > 0 ? parts.join(", ") : null;
}

/** Prints a clear plain-English breakdown of where the time of one film's runs went. */
export function formatRunLogSummary(film: string, summaries: readonly RunTimingSummary[]): string {
  if (summaries.length === 0) {
    return `No runs logged yet for "${film}".`;
  }
  const totalMs = summaries.reduce((sum, run) => sum + run.durationMs, 0);
  const totalToolMs = summaries.reduce((sum, run) => sum + run.toolTimeMs, 0);
  const totalThinkMs = summaries.reduce((sum, run) => sum + run.thinkingAndWaitMs, 0);
  const lines: string[] = [
    `Run time summary for "${film}" (${summaries.length} ${summaries.length === 1 ? "run" : "runs"}, total ${formatMs(totalMs)})`,
    `  Thinking and waiting: ${formatMs(totalThinkMs)} | Tools: ${formatMs(totalToolMs)}`,
  ];

  for (const run of summaries) {
    const label = [run.job ?? run.source ?? "run", run.agent, run.model, run.effort].filter(Boolean).join(" / ");
    const outcome = run.ok === true ? "done" : run.stop ?? "running";
    lines.push("");
    lines.push(`- ${run.runId} (${label}) - ${formatMs(run.durationMs)} - ${outcome}${run.reason && run.reason !== "completed" ? `: ${run.reason}` : ""}`);
    lines.push(`    Thinking & waiting: ${formatMs(run.thinkingAndWaitMs)} | Tools: ${formatMs(run.toolTimeMs)}`);
    const tok = formatTokens(run.tokens);
    if (tok) lines.push(`    Tokens: ${tok}`);
    if (run.silenceCount > 0) {
      lines.push(`    Silence gaps: ${run.silenceCount} (total ${run.silenceTotalSec}s, longest ${run.longestSilenceSec}s)`);
    }
    if (run.retries > 0) lines.push(`    Retries: ${run.retries}`);
    for (const lim of run.limits) lines.push(`    Limit (${lim.kind}): ${lim.detail}`);
    for (const tool of run.tools.slice(0, 6)) {
      const notes = [
        tool.failed > 0 ? `${tool.failed} failed` : "",
        tool.blocked > 0 ? `${tool.blocked} blocked` : "",
      ].filter(Boolean).join(", ");
      lines.push(`    Tool ${tool.tool}: ${tool.count}x, ${formatMs(tool.totalMs)}${notes ? ` (${notes})` : ""}`);
    }
  }
  return lines.join("\n");
}
