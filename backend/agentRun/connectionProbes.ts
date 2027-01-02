/**
 * File Description: Passive official probes for the four Studio coding agents (Claude, Codex, Antigravity, OpenCode). Each
 * probe checks whether the maker's program is installed, signed in, what models and thinking levels it offers, and (where the
 * maker exposes an official passive interface, such as Codex `account/rateLimits/read` and Antigravity `agy usage --json`) its
 * reported allowance percent and reset time. No probe sends a model prompt, starts an MCP server, opens a login page, leaves
 * probe sessions behind, or reads any credential file or keychain.
 * Inputs and outputs: AgentId, process environment, optional cached Claude models -> one ProbeResult.
 * Used by: backend/agentRun/connections.ts, backend/agentRun/codexChatDriver.ts, backend/agentRun/connections.test.ts.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AUTHENTICATE_WITHOUT_BROWSER, flattenSelectOptions, isSignInError, withoutBrowserEnv } from "./acpSignIn";
import { agentEnvironment, installedAgents } from "./agents";
import {
  claudeDocumentedDefaultEffort,
  CONNECTION_LABEL,
  EFFORT_ORDER,
  isNonChatModel,
  isOpencodeFreeModel,
  isTextOnlyModel,
  MAKERS_OWN,
  orderOpencodeModels,
  withNewMakerNote,
  type AgentId,
  type AllowanceWindow,
  type ClaudeAuthMode,
  type ConnectionAllowance,
  type ConnectionModel,
  type ConnectionState,
} from "./connectionTypes";
import { writeLaunchConfig } from "./launchConfig";
import { acpLaunchFor, isOlderThan } from "./launchTable";
import { signalTree, tail } from "./processGroup";

/** Default timeout for each passive probe (20 s so cold CLI startups do not show false red errors). */
export const PROBE_TIMEOUT_MS = 20_000;
const STDERR_KEEP = 2048;
const KILL_GRACE_MS = 1000;
/** How long OpenCode may take to tell the thinking levels of its models; the rest of a very long list goes without. */
const LEVELS_WAIT_MS = 3000;
/** How long OpenCode may take to delete its temporary probe session before the process exits. */
const DELETE_WAIT_MS = 1500;
/** How long `agy usage --json` may take alongside the Antigravity ACP probe. */
const AGY_USAGE_WAIT_MS = 15_000;

/** Outcome of probing one maker (before caching and sign-in flag merge). */
export interface ProbeResult {
  state: ConnectionState;
  message?: string;
  refillsAt?: string;
  allowance?: ConnectionAllowance;
  authMode?: ClaudeAuthMode;
  models: ConnectionModel[];
  /** Detected CLI version, used to know when cached Claude models must be refreshed. */
  version?: string;
}

export interface ProbeOptions {
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** For Claude: open choice between plan login (default) and API key billing. */
  claudeAuthMode?: ClaudeAuthMode;
  /** Cached Claude models from an earlier initialize handshake, reused when version matches. */
  cachedClaude?: { version: string; models: ConnectionModel[] };
  /** When true, refreshes Claude models even if the version matches the cache. */
  forceClaudeModels?: boolean;
}

/** Strips emails and obvious secret strings from any error or status text shown in the Studio. */
export function redactProbeText(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b(?:sk|pk|rk|key|tok|ghp|gho|xox[a-z])[-_][A-Za-z0-9_-]{12,}\b/gi, "[secret]");
}

// Formats a Unix-second reset timestamp as an ISO string when valid.
function isoFromUnixSeconds(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return new Date(value * 1000).toISOString();
}

/** Formats a refill timestamp as "HH:MM" today or "<Weekday> HH:MM" on another day (local time). */
export function formatRefillTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return clock;
  const day = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(date);
  return `${day} ${clock}`;
}

// Runs a short official CLI command with a hard timeout.
function execCommand(
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      [...args],
      { env, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, killSignal: "SIGKILL", windowsHide: true },
      (error, stdout, stderr) => {
        const timedOut = Boolean((error as { killed?: boolean } | null)?.killed);
        const code = error && typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : error ? null : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), timedOut });
      },
    );
  });
}

// Reads one line-delimited JSON-RPC session from a short-lived child process, then terminates the group cleanly.
async function runJsonRpcProbe<T>(
  label: string,
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs: number,
  drive: (send: (msg: Record<string, unknown>) => void, waitFor: (match: (msg: Record<string, unknown>) => boolean) => Promise<Record<string, unknown>>) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let stderr = "";
    let buf = "";
    const waiters: Array<{ match: (msg: Record<string, unknown>) => boolean; resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }> = [];

    const child = spawn(cmd, [...args], {
      cwd,
      env,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stopChild = () => {
      signalTree(child, "SIGTERM");
      const killTimer = setTimeout(() => signalTree(child, "SIGKILL"), KILL_GRACE_MS);
      killTimer.unref?.();
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopChild();
      for (const w of waiters.splice(0)) w.reject(err);
      reject(err);
    };

    const timer = setTimeout(() => fail(new Error(`${label} did not answer in time.`)), timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          continue;
        }
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].match(msg)) {
            const [w] = waiters.splice(i, 1);
            w.resolve(msg);
          }
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = tail(stderr + chunk.toString("utf8"), STDERR_KEEP);
    });
    child.once("error", (err) => fail(err));
    child.once("close", (code) => {
      if (!settled) fail(new Error(redactProbeText(stderr.trim() || `${label} exited with code ${code ?? "unknown"}.`)));
    });

    const send = (msg: Record<string, unknown>) => {
      if (settled || !child.stdin?.writable) return;
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    };
    const waitFor = (match: (msg: Record<string, unknown>) => boolean) =>
      new Promise<Record<string, unknown>>((res, rej) => {
        if (settled) {
          rej(new Error(`${label} stopped before answering.`));
          return;
        }
        waiters.push({ match, resolve: res, reject: rej });
      });

    void drive(send, waitFor)
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stopChild();
        resolve(value);
      })
      .catch((err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

// Runs a callback with an empty temp working directory that is removed afterwards.
async function withScratchDir<T>(prefix: string, body: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The levels of a model out of a list with one entry per model and level, such as "gemini-4-neon-high", "Gemini Neon (High)". A bracket that belongs to the name, such as "Orchestrator (Neon)", is no level.
function effortsInList(model: { value: string; name: string }, availableModels: unknown[]): string[] {
  const levels = availableModels.flatMap((entry) => {
    const { modelId, name } = entry as { modelId?: unknown; name?: unknown };
    if (typeof modelId !== "string" || typeof name !== "string" || !modelId.startsWith(`${model.value}-`)) return [];
    const level = modelId.slice(model.value.length + 1);
    return name.toLowerCase() === `${model.name} (${level})`.toLowerCase() ? [level] : [];
  });
  return levels.sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
}

/**
 * Extracts separate models and thinking levels from the `configOptions` of an ACP session. The levels there are those of the session's
 * current model only; those of the others come from the agent's `availableModels`, or stay empty when it sends none.
 * When `thought_level.currentValue` names a real level (not "default"), it is recorded as `defaultEffort` on the current model.
 */
export function parseAcpConfigOptions(configOptions: unknown, availableModels?: unknown): { models: ConnectionModel[]; efforts: string[]; currentEffort?: string } {
  const entries = Array.isArray(configOptions) ? configOptions : [];
  const modelOpt = entries.find((entry) => (entry as { category?: unknown; type?: unknown })?.category === "model" && (entry as { type?: unknown })?.type === "select") as { options?: unknown; currentValue?: unknown } | undefined;
  const effortOpt = entries.find((entry) => (entry as { category?: unknown; type?: unknown })?.category === "thought_level" && (entry as { type?: unknown })?.type === "select") as { options?: unknown; currentValue?: unknown } | undefined;
  const efforts = effortOpt ? flattenSelectOptions(effortOpt.options).map((o) => o.value).filter((level) => level !== MAKERS_OWN) : [];
  const rawCurrentEffort = typeof effortOpt?.currentValue === "string" && effortOpt.currentValue !== MAKERS_OWN ? effortOpt.currentValue : undefined;
  const currentEffort = rawCurrentEffort && efforts.includes(rawCurrentEffort) ? rawCurrentEffort : undefined;
  const current = modelOpt?.currentValue;
  const models = modelOpt
    ? flattenSelectOptions(modelOpt.options).map((o) => {
        const modelEfforts = Array.isArray(availableModels) ? effortsInList(o, availableModels) : current === undefined || current === o.value ? [...efforts] : [];
        const defaultEffort = current === o.value && currentEffort && modelEfforts.includes(currentEffort) ? currentEffort : undefined;
        return {
          id: o.value,
          name: o.name,
          efforts: modelEfforts,
          ...(defaultEffort ? { defaultEffort } : {}),
          ...(current === o.value ? { usual: true as const } : {}),
        };
      })
    : [];
  return { models, efforts, ...(currentEffort ? { currentEffort } : {}) };
}

/** Parses `claude auth status --json` output into a connection state and plain message. */
export function parseClaudeAuthStatus(
  stdout: string,
  authMode: ClaudeAuthMode,
): { loggedIn: boolean; state: ConnectionState; message: string } {
  let parsed: { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown; planTier?: unknown; apiProvider?: unknown };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    return { loggedIn: false, state: "problem", message: "Could not read Claude Code's sign-in status." };
  }
  const authMethod = typeof parsed.authMethod === "string" ? parsed.authMethod : "";
  const reportsKey = authMethod === "api_key" || authMethod === "console";
  if (parsed.loggedIn !== true) {
    return {
      loggedIn: false,
      state: "sign_in_needed",
      message: authMode === "key" ? "API key mode is selected, but Claude reports no key sign-in." : "Sign in to Claude to continue.",
    };
  }
  if (authMode === "key") {
    return reportsKey
      ? { loggedIn: true, state: "connected", message: "Signed in with API key (paid per use)." }
      : { loggedIn: true, state: "problem", message: "API key mode is selected, but Claude reports a plan sign-in." };
  }
  if (reportsKey) {
    return { loggedIn: true, state: "connected", message: "Signed in with API key (paid per use)." };
  }
  const plan = typeof parsed.subscriptionType === "string" && parsed.subscriptionType ? ` (${parsed.subscriptionType})` : "";
  return { loggedIn: true, state: "connected", message: `Signed in${plan}.` };
}

// The model's name with the version it stands for: Claude Code says "Opus 5.6" in one place and only "Opus" in another, and always names the full model beside it.
function claudeModelName(name: string, resolvedModel: unknown): string {
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(typeof resolvedModel === "string" ? resolvedModel : "") ?? [];
  const version = minor ? `${major}.${minor}` : major;
  if (!version || name.includes(version)) return name;
  return name.replace(new RegExp(`\\b${family}\\b`, "i"), (word) => `${word} ${version}`);
}

/** Parses the `models` array from Claude Code's streaming-input `initialize` control response. */
export function parseClaudeInitModels(models: unknown): ConnectionModel[] {
  if (!Array.isArray(models)) return [];
  const out: ConnectionModel[] = [];
  for (const entry of models) {
    const item = entry as { value?: unknown; displayName?: unknown; resolvedModel?: unknown; supportedEffortLevels?: unknown; overflow?: unknown };
    if (typeof item.value !== "string" || !item.value) continue;
    const efforts = Array.isArray(item.supportedEffortLevels) ? item.supportedEffortLevels.filter((e): e is string => typeof e === "string") : [];
    const name = claudeModelName(typeof item.displayName === "string" && item.displayName ? item.displayName : item.value, item.resolvedModel);
    const defaultEffort = claudeDocumentedDefaultEffort(typeof item.resolvedModel === "string" ? item.resolvedModel : name, efforts);
    out.push({ id: item.value, name, efforts, ...(defaultEffort ? { defaultEffort } : {}), ...(item.overflow === true ? { older: true } : {}) });
  }
  return out;
}

/** Parses Codex `rateLimits` (`primary` and `secondary` windows) into official allowance windows and empty/refill status. */
export function parseCodexRateLimits(
  rateLimits: unknown,
  ordinaryUsageAllowed?: unknown,
): { allowance?: ConnectionAllowance; empty: boolean; refillsAt?: string } {
  const rl = rateLimits as {
    primary?: { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown };
    secondary?: { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown };
    rateLimitReachedType?: unknown;
  } | undefined;
  type RateWindow = { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown };
  const windowKind = (w: RateWindow): "hours" | "week" =>
    typeof w.windowDurationMins === "number" && w.windowDurationMins >= 1440 ? "week" : "hours";
  const rawWindows = [rl?.primary, rl?.secondary].filter((w): w is RateWindow => Boolean(w));
  const parsedWindows: AllowanceWindow[] = rawWindows
    .filter((w): w is RateWindow & { usedPercent: number } => typeof w.usedPercent === "number" && Number.isFinite(w.usedPercent))
    .map((w) => {
      const usedPercent = Math.max(0, Math.min(100, Math.round(w.usedPercent)));
      const resetsAt = isoFromUnixSeconds(w.resetsAt);
      return {
        usedPercent,
        leftPercent: 100 - usedPercent,
        window: windowKind(w),
        ...(resetsAt ? { resetsAt } : {}),
      };
    });
  const emptyWindows = parsedWindows.filter((w) => w.usedPercent >= 100);
  const empty =
    ordinaryUsageAllowed === false ||
    emptyWindows.length > 0 ||
    rl?.rateLimitReachedType === "rate_limit_reached";
  if (empty) {
    const emptyWithReset = emptyWindows.filter((w): w is AllowanceWindow & { resetsAt: string } => typeof w.resetsAt === "string");
    const chosen =
      emptyWithReset.length > 0
        ? emptyWithReset.reduce((best, cur) => (Date.parse(cur.resetsAt) > Date.parse(best.resetsAt) ? cur : best))
        : (emptyWindows[0] ?? parsedWindows[0]);
    const fallbackReset = isoFromUnixSeconds(rl?.primary?.resetsAt);
    const refillsAt = chosen?.resetsAt ?? fallbackReset;
    const allowance: ConnectionAllowance | undefined = chosen
      ? {
          usedPercent: 100,
          leftPercent: 0,
          window: chosen.window,
          ...(refillsAt ? { resetsAt: refillsAt } : {}),
          ...(parsedWindows.length > 0 ? { windows: parsedWindows } : {}),
        }
      : rl?.primary
        ? { usedPercent: 100, leftPercent: 0, window: windowKind(rl.primary), ...(refillsAt ? { resetsAt: refillsAt } : {}) }
        : undefined;
    return { ...(allowance ? { allowance } : {}), empty: true, ...(refillsAt ? { refillsAt } : {}) };
  }
  const tightest =
    parsedWindows.length > 0
      ? parsedWindows.reduce((worst, cur) => (cur.usedPercent > worst.usedPercent ? cur : worst))
      : undefined;
  const allowance: ConnectionAllowance | undefined = tightest
    ? {
        usedPercent: tightest.usedPercent,
        leftPercent: tightest.leftPercent,
        window: tightest.window,
        ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}),
        windows: parsedWindows,
      }
    : undefined;
  return { ...(allowance ? { allowance } : {}), empty: false };
}

/** Parses official `agy usage --json` output into Gemini allowance windows and empty/refill status, or null when absent/invalid. */
export function parseAgyUsage(stdout: string): { allowance?: ConnectionAllowance; empty: boolean; refillsAt?: string } | null {
  let parsed: { command?: { data?: { groups?: unknown } } };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    return null;
  }
  const groups = Array.isArray(parsed?.command?.data?.groups) ? parsed.command!.data!.groups : [];
  if (groups.length === 0) return null;
  type AgyGroup = { name?: unknown; buckets?: unknown };
  const group =
    (groups.find((g) => typeof (g as AgyGroup)?.name === "string" && /gemini/i.test((g as AgyGroup).name as string)) as AgyGroup | undefined) ??
    (groups[0] as AgyGroup | undefined);
  const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
  const windows: AllowanceWindow[] = [];
  for (const entry of buckets) {
    const b = entry as { id?: unknown; name?: unknown; window?: unknown; remaining_fraction?: unknown; reset_time?: unknown };
    if (typeof b.remaining_fraction !== "number" || !Number.isFinite(b.remaining_fraction)) continue;
    const leftPercent = Math.max(0, Math.min(100, Math.round(b.remaining_fraction * 100)));
    const usedPercent = 100 - leftPercent;
    const isWeek =
      b.window === "weekly" ||
      b.window === "week" ||
      (typeof b.id === "string" && /week/i.test(b.id)) ||
      (typeof b.name === "string" && /week/i.test(b.name));
    const resetMs = typeof b.reset_time === "string" && b.reset_time.trim() ? Date.parse(b.reset_time) : NaN;
    const resetsAt = Number.isFinite(resetMs) ? new Date(resetMs).toISOString() : undefined;
    windows.push({ usedPercent, leftPercent, window: isWeek ? "week" : "hours", ...(resetsAt ? { resetsAt } : {}) });
  }
  if (windows.length === 0) return null;
  // Order 5-hour window before weekly window for consistent calm display.
  windows.sort((a, b) => (a.window === b.window ? 0 : a.window === "hours" ? -1 : 1));
  const emptyWindows = windows.filter((w) => w.usedPercent >= 100);
  if (emptyWindows.length > 0) {
    const withReset = emptyWindows.filter((w): w is AllowanceWindow & { resetsAt: string } => typeof w.resetsAt === "string");
    const chosen =
      withReset.length > 0
        ? withReset.reduce((best, cur) => (Date.parse(cur.resetsAt) > Date.parse(best.resetsAt) ? cur : best))
        : emptyWindows[0];
    return {
      empty: true,
      ...(chosen.resetsAt ? { refillsAt: chosen.resetsAt } : {}),
      allowance: {
        usedPercent: 100,
        leftPercent: 0,
        window: chosen.window,
        ...(chosen.resetsAt ? { resetsAt: chosen.resetsAt } : {}),
        windows,
      },
    };
  }
  const tightest = windows.reduce((worst, cur) => (cur.usedPercent > worst.usedPercent ? cur : worst));
  return {
    empty: false,
    allowance: {
      usedPercent: tightest.usedPercent,
      leftPercent: tightest.leftPercent,
      window: tightest.window,
      ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}),
      windows,
    },
  };
}

/** Parses Codex `account/read`, `model/list`, and `account/rateLimits/read` replies. */
export function parseCodexProbe(
  accountReply: Record<string, unknown>,
  modelsReply: Record<string, unknown> | null,
  rateLimitsReply: Record<string, unknown> | null,
): ProbeResult {
  const accountResult = accountReply.result as { account?: { type?: unknown; planType?: unknown } | null } | undefined;
  const account = accountResult?.account;
  if (!account) {
    return { state: "sign_in_needed", message: "Sign in to ChatGPT to continue.", models: [] };
  }
  const rawModels = (modelsReply?.result as { data?: unknown } | undefined)?.data;
  const models: ConnectionModel[] = [];
  for (const entry of Array.isArray(rawModels) ? rawModels : []) {
    const m = entry as { id?: unknown; model?: unknown; displayName?: unknown; supportedReasoningEfforts?: unknown; defaultReasoningEffort?: unknown; isDefault?: unknown; inputModalities?: unknown };
    const id = typeof m.id === "string" ? m.id : typeof m.model === "string" ? m.model : "";
    if (!id) continue;
    const efforts = Array.isArray(m.supportedReasoningEfforts)
      ? m.supportedReasoningEfforts
          .map((e) => (e as { reasoningEffort?: unknown })?.reasoningEffort)
          .filter((e): e is string => typeof e === "string")
      : [];
    const defaultEffort = typeof m.defaultReasoningEffort === "string" && efforts.includes(m.defaultReasoningEffort) ? m.defaultReasoningEffort : undefined;
    const name = typeof m.displayName === "string" && m.displayName ? m.displayName : id;
    const lacksImageInput = Array.isArray(m.inputModalities) && !m.inputModalities.includes("image");
    const noVision = lacksImageInput || isTextOnlyModel("codex", id, name);
    models.push({ id, name, efforts, ...(defaultEffort ? { defaultEffort } : {}), ...(m.isDefault === true ? { usual: true } : {}), ...(noVision ? { noVision: true as const } : {}) });
  }
  const rlErr = rateLimitsReply?.error as { code?: unknown } | undefined;
  if (rlErr?.code === -32600) {
    return { state: "sign_in_needed", message: "Sign in to ChatGPT to continue.", models: [] };
  }
  const rlResult = rateLimitsReply?.result as {
    ordinaryUsageAllowed?: unknown;
    rateLimits?: unknown;
  } | undefined;
  const parsedLimits = parseCodexRateLimits(rlResult?.rateLimits, rlResult?.ordinaryUsageAllowed);
  if (parsedLimits.empty) {
    return {
      state: "allowance_empty",
      ...(parsedLimits.refillsAt ? { refillsAt: parsedLimits.refillsAt } : {}),
      ...(parsedLimits.allowance ? { allowance: parsedLimits.allowance } : {}),
      message: parsedLimits.refillsAt ? `Allowance empty, back at ${formatRefillTime(parsedLimits.refillsAt)}.` : "Allowance empty.",
      models,
    };
  }
  const plan = typeof account.planType === "string" && account.planType ? ` (ChatGPT ${account.planType})` : "";
  return { state: "connected", ...(parsedLimits.allowance ? { allowance: parsedLimits.allowance } : {}), message: `Signed in${plan}.`, models };
}

/** Parses `opencode auth list` output into plain provider labels (never any key value). */
export function parseOpencodeAuthList(stdout: string): string[] {
  const labels: string[] = [];
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line || /no credentials|none stored/i.test(line)) continue;
    const match = /^(\S.*?)\s{2,}(API key|OAuth|token|stored)/i.exec(line);
    if (match) {
      const kind = /api key/i.test(match[2]) ? "key" : /oauth/i.test(match[2]) ? "account" : "login";
      labels.push(`${match[1].trim()} ${kind}`);
    }
  }
  return labels;
}

export { isNonChatModel, isOpencodeFreeModel };

// Probes Claude using `claude auth status --json` and (only when missing or version changed) a zero-prompt `initialize` control request.
async function probeClaude(options: ProbeOptions): Promise<ProbeResult> {
  const authMode: ClaudeAuthMode = options.claudeAuthMode ?? "plan";
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const env = withoutBrowserEnv(agentEnvironment("claude", options.env, { claudeAuthMode: authMode }));
  const statusRes = await execCommand("claude", ["auth", "status", "--json"], env, timeoutMs);
  if (statusRes.timedOut) {
    return { state: "problem", authMode, message: "Claude did not answer in time.", models: [] };
  }
  const parsed = parseClaudeAuthStatus(statusRes.stdout, authMode);
  if (!parsed.loggedIn) {
    return { state: parsed.state, authMode, message: parsed.message, models: [] };
  }
  const versionRes = await execCommand("claude", ["--version"], env, Math.min(timeoutMs, 3000));
  const version = /\d+(?:\.\d+)+/.exec(versionRes.stdout)?.[0] ?? "";
  if (
    !options.forceClaudeModels &&
    options.cachedClaude &&
    version &&
    options.cachedClaude.version === version &&
    options.cachedClaude.models.length > 0
  ) {
    return { state: parsed.state, authMode, message: parsed.message, models: options.cachedClaude.models, version };
  }
  try {
    const models = await withScratchDir("aideos-claude-probe-", (cwd) =>
      runJsonRpcProbe(
        CONNECTION_LABEL.claude,
        "claude",
        ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--setting-sources", "", "--tools", ""],
        env,
        cwd,
        timeoutMs,
        async (send, waitFor) => {
          send({ type: "control_request", request_id: "probe-1", request: { subtype: "initialize", hooks: null } });
          const reply = await waitFor((msg) => msg.type === "control_response" && (msg.response as { request_id?: unknown } | undefined)?.request_id === "probe-1");
          const inner = (reply.response as { response?: { models?: unknown } } | undefined)?.response;
          return parseClaudeInitModels(inner?.models);
        },
      ),
    );
    return { state: parsed.state, authMode, message: parsed.message, models, ...(version ? { version } : {}) };
  } catch {
    return { state: parsed.state, authMode, message: parsed.message, models: options.cachedClaude?.models ?? [], ...(version ? { version } : {}) };
  }
}

// Probes Codex through `codex app-server` (account/read, model/list, account/rateLimits/read).
async function probeCodex(options: ProbeOptions): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const env = withoutBrowserEnv(agentEnvironment("codex", options.env));
  try {
    return await withScratchDir("aideos-codex-probe-", (cwd) =>
      runJsonRpcProbe(CONNECTION_LABEL.codex, "codex", ["app-server", "-c", "thread_unload_delay_secs=0"], env, cwd, timeoutMs, async (send, waitFor) => {
        send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "aideos", version: "0.1.0" } } });
        await waitFor((m) => m.id === 1);
        send({ jsonrpc: "2.0", method: "initialized", params: {} });
        send({ jsonrpc: "2.0", id: 2, method: "account/read", params: { refreshToken: false } });
        const accountReply = await waitFor((m) => m.id === 2);
        const account = (accountReply.result as { account?: unknown } | undefined)?.account;
        if (!account) return parseCodexProbe(accountReply, null, null);
        send({ jsonrpc: "2.0", id: 3, method: "model/list", params: { includeHidden: false } });
        send({ jsonrpc: "2.0", id: 4, method: "account/rateLimits/read", params: {} });
        const [modelsReply, rateLimitsReply] = await Promise.all([waitFor((m) => m.id === 3), waitFor((m) => m.id === 4)]);
        return parseCodexProbe(accountReply, modelsReply, rateLimitsReply);
      }),
    );
  } catch (err) {
    return { state: "problem", message: redactProbeText(err instanceof Error ? err.message : String(err)), models: [] };
  }
}

// Probes Antigravity via `agy --version` and an ACP `session/new` (no prompt, no MCP server, no browser env).
// Skips `agy login --status` because it adds ~2.5s of latency while `session/new` (and `authenticate` on Linux) reports sign-in errors directly.
async function probeAgy(options: ProbeOptions): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const env = withoutBrowserEnv(agentEnvironment("agy", options.env));
  const launch = acpLaunchFor("agy");
  const versionPromise = execCommand("agy", ["--version"], env, Math.min(timeoutMs, 3000)).then(
    (res) => /\d+(?:\.\d+)+/.exec(res.stdout)?.[0] ?? "",
  );
  const usagePromise = execCommand("agy", ["usage", "--json"], env, Math.min(timeoutMs, AGY_USAGE_WAIT_MS))
    .then((res) => (res.code === 0 ? parseAgyUsage(res.stdout) : null))
    .catch(() => null);
  const acpPromise = withScratchDir("aideos-agy-probe-", (cwd) =>
    // Pass --gemini-dir <scratch> so Antigravity never launches the owner's global MCP servers during a passive probe.
    runJsonRpcProbe(CONNECTION_LABEL.agy, "agy", ["acp", "--sandbox", "--gemini-dir", cwd], env, cwd, timeoutMs, async (send, waitFor) => {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "aideos", version: "0.1.0" } } });
      const init = await waitFor((m) => m.id === 1);
      const methods = ((init.result as { authMethods?: Array<{ id?: string }> } | undefined)?.authMethods ?? []).map((m) => m.id);
      if (AUTHENTICATE_WITHOUT_BROWSER && methods.includes("oauth-personal")) {
        send({ jsonrpc: "2.0", id: 2, method: "authenticate", params: { methodId: "oauth-personal" } });
        const authReply = await waitFor((m) => m.id === 2);
        if (isSignInError((authReply as { error?: unknown }).error)) return { state: "sign_in_needed" as const, message: "Sign in to Gemini to continue.", models: [] };
      }
      send({ jsonrpc: "2.0", id: 3, method: "session/new", params: { cwd, mcpServers: [] } });
      const sess = await waitFor((m) => m.id === 3);
      if (isSignInError((sess as { error?: unknown }).error)) return { state: "sign_in_needed" as const, message: "Sign in to Gemini to continue.", models: [] };
      const result = sess.result as { sessionId?: unknown; configOptions?: unknown; models?: { availableModels?: unknown } } | undefined;
      const { models } = parseAcpConfigOptions(result?.configOptions, result?.models?.availableModels);
      // Read the real default thinking level of each non-current model that offers levels, without sending a prompt.
      if (typeof result?.sessionId === "string") {
        const late = new Promise<null>((resolve) => { setTimeout(() => resolve(null), LEVELS_WAIT_MS).unref(); });
        let reqId = 10;
        for (const model of models) {
          if (model.defaultEffort || model.efforts.length === 0) continue;
          const id = reqId++;
          send({ jsonrpc: "2.0", id, method: "session/set_config_option", params: { sessionId: result.sessionId, configId: "model", value: model.id } });
          const answer = await Promise.race([waitFor((m) => m.id === id).catch(() => null), late]);
          if (!answer) break;
          const { configOptions } = (answer.result ?? {}) as { configOptions?: unknown };
          const { currentEffort } = parseAcpConfigOptions(configOptions);
          if (currentEffort && model.efforts.includes(currentEffort)) model.defaultEffort = currentEffort;
        }
      }
      return { state: "connected" as const, message: "Signed in (Google OAuth).", models };
    }),
  ).catch((err): ProbeResult => ({
    state: "problem",
    message: redactProbeText(err instanceof Error ? err.message : String(err)),
    models: [],
  }));

  const [version, acpResult, usageInfo] = await Promise.all([versionPromise, acpPromise, usagePromise]);
  if (launch && version && isOlderThan(version, launch.minVersion)) {
    return { state: "problem", message: `Gemini is too old (${version}); update it to ${launch.minVersion} or newer.`, models: [], version };
  }
  if (acpResult.state === "connected" && usageInfo?.allowance) {
    if (usageInfo.empty) {
      return {
        ...acpResult,
        state: "allowance_empty",
        allowance: usageInfo.allowance,
        ...(usageInfo.refillsAt ? { refillsAt: usageInfo.refillsAt } : {}),
        message: usageInfo.refillsAt ? `Allowance empty, back at ${formatRefillTime(usageInfo.refillsAt)}.` : "Allowance empty.",
        ...(version ? { version } : {}),
      };
    }
    return { ...acpResult, allowance: usageInfo.allowance, ...(version ? { version } : {}) };
  }
  return { ...acpResult, ...(version ? { version } : {}) };
}

// Probes OpenCode via `opencode auth list --standalone` and `opencode acp` `session/new` under the permission file a run gets, keeping all chat models (free models marked and placed first) while excluding non-chat models.
async function probeOpencode(options: ProbeOptions): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const env = withoutBrowserEnv(agentEnvironment("opencode", options.env));
  const launch = acpLaunchFor("opencode");
  // `--standalone` avoids waiting on another local OpenCode daemon; a slow auth-list never blocks the ACP probe itself.
  const authRes = await execCommand("opencode", ["auth", "list", "--standalone"], env, Math.min(timeoutMs, 3_000));
  const storedLabels = !authRes.timedOut && authRes.code === 0 ? parseOpencodeAuthList(authRes.stdout) : [];
  try {
    return await withScratchDir("aideos-opencode-probe-", (cwd) => {
      const ruled = { ...env, ...(launch ? writeLaunchConfig(launch, cwd) : {}) };
      return runJsonRpcProbe(CONNECTION_LABEL.opencode, "opencode", ["acp"], ruled, cwd, timeoutMs, async (send, waitFor) => {
        send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "aideos", version: "0.1.0" } } });
        const init = await waitFor((m) => m.id === 1);
        const version = (init.result as { agentInfo?: { version?: unknown } } | undefined)?.agentInfo?.version;
        const canDelete = Boolean(
          (init.result as { agentCapabilities?: { sessionCapabilities?: { delete?: unknown } } } | undefined)?.agentCapabilities?.sessionCapabilities?.delete,
        );
        if (launch && typeof version === "string" && isOlderThan(version, launch.minVersion)) {
          return { state: "problem" as const, message: `OpenCode is too old (${version}); update it to ${launch.minVersion} or newer.`, models: [], version };
        }
        send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd, mcpServers: [] } });
        const sess = await waitFor((m) => m.id === 2);
        if (isSignInError((sess as { error?: unknown }).error)) {
          return { state: "sign_in_needed" as const, message: "Sign in to OpenCode to continue.", models: [] };
        }
        const result = sess.result as { sessionId?: unknown; configOptions?: unknown } | undefined;
        const sessionId = typeof result?.sessionId === "string" ? result.sessionId : undefined;
        try {
          const { models: allModels } = parseAcpConfigOptions(result?.configOptions);
          const initialCurrentId = allModels.find((m) => m.usual)?.id;
          const chatModels = allModels.filter((m) => !isNonChatModel(m.id, m.name));
          if (chatModels.length === 0) {
            return {
              state: "sign_in_needed" as const,
              message: storedLabels.length > 0 ? `${storedLabels.join(", ")} found, but no chat models were returned.` : "Sign in to OpenCode to continue.",
              models: [],
            };
          }
          if (sessionId) {
            // The session tells the levels of its current model only, so each other model is made current in turn (no prompt is sent).
            // A model whose answer is missing stands there without levels; the maker is connected all the same.
            const levelsBudgetMs = Math.min(LEVELS_WAIT_MS, Math.max(200, Math.floor(timeoutMs / 2)));
            const late = new Promise<null>((resolve) => { setTimeout(() => resolve(null), levelsBudgetMs).unref(); });
            let reqId = 10;
            for (const model of chatModels) {
              if (model.id === initialCurrentId) continue;
              const id = reqId++;
              send({ jsonrpc: "2.0", id, method: "session/set_config_option", params: { sessionId, configId: "model", value: model.id } });
              const answer = await Promise.race([waitFor((m) => m.id === id).catch(() => null), late]);
              if (!answer) break;
              const { configOptions } = (answer.result ?? {}) as { configOptions?: unknown };
              const parsed = parseAcpConfigOptions(configOptions).models.find((one) => one.id === model.id);
              model.efforts = parsed?.efforts ?? [];
              if (parsed?.defaultEffort) model.defaultEffort = parsed.defaultEffort;
            }
          }
          const ordered = orderOpencodeModels(chatModels);
          const hasFree = ordered.some((m) => m.free);
          const baseLabel =
            storedLabels.length > 0
              ? `Connected: ${storedLabels.join(", ")}.`
              : hasFree
                ? "Connected (free models)."
                : "Connected.";
          const label = withNewMakerNote("opencode", baseLabel);
          return { state: "connected" as const, message: label, models: ordered, ...(typeof version === "string" ? { version } : {}) };
        } finally {
          // Delete the temporary probe session so 5-minute probes leave no aideos-opencode-probe trail in OpenCode's session list.
          if (canDelete && sessionId) {
            const delId = 9999;
            send({ jsonrpc: "2.0", id: delId, method: "session/delete", params: { sessionId } });
            const giveUp = new Promise<null>((resolve) => { setTimeout(() => resolve(null), Math.min(DELETE_WAIT_MS, timeoutMs)).unref(); });
            await Promise.race([waitFor((m) => m.id === delId).catch(() => null), giveUp]);
          }
        }
      });
    });
  } catch (err) {
    return { state: "problem", message: redactProbeText(err instanceof Error ? err.message : String(err)), models: [] };
  }
}

/** Runs the passive official probe for one maker. Never throws. */
export async function probeAgent(id: AgentId, options: ProbeOptions): Promise<ProbeResult> {
  if (!installedAgents(options.env.PATH).includes(id)) {
    return {
      state: "not_installed",
      message: `${CONNECTION_LABEL[id]} is not on this Mac.`,
      ...(id === "claude" ? { authMode: options.claudeAuthMode ?? "plan" } : {}),
      models: [],
    };
  }
  switch (id) {
    case "claude":
      return probeClaude(options);
    case "codex":
      return probeCodex(options);
    case "agy":
      return probeAgy(options);
    case "opencode":
      return probeOpencode(options);
  }
}
