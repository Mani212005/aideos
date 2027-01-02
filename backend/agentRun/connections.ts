/**
 * File Description: Manages the four Studio agent connections (Claude, Codex, Antigravity, OpenCode): runs bounded passive probes
 * in parallel, caches results and Claude's model list by program version, persists only Claude's open authMode choice ("plan" or
 * "key", never any key or email), drives the maker's own sign-in command with clean stop/re-check, and updates connection state
 * when a real run fails for sign-in or allowance reasons or later succeeds.
 * Inputs and outputs: AgentId, authMode choice, run outcomes -> Connection objects (JSON-ready for the Studio routes).
 * Used by: backend/agentRun/connectionRoutes.ts, backend/agentRun/runner.ts, backend/server/routes/agent.ts, backend/agentRun/connections.test.ts.
 */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { environment } from "../env";
import { agentEnvironment, installedAgents, openCodeLimitHint, RUN_AGENTS } from "./agents";
import { formatRefillTime, PROBE_TIMEOUT_MS, probeAgent, redactProbeText, type ProbeOptions, type ProbeResult } from "./connectionProbes";
import {
  AGENT_JOBS,
  AGENT_PAINTS,
  CONNECTION_LABEL,
  effortsFor,
  INSTALL_URLS,
  isOpencodeFreeModel,
  isRetiredOpencodeModel,
  orderOpencodeModels,
  preferredOpencodeFreeModel,
  SIGN_IN_COMMANDS,
  withNewMakerNote,
  type AgentAlternative,
  type AgentDecision,
  type AgentId,
  type ClaudeAuthMode,
  type Connection,
  type ConnectionAllowance,
  type ConnectionModel,
} from "./connectionTypes";
import { acpLaunchFor } from "./launchTable";
import type { RunStop } from "./connectionTypes";
import { signalTree, trackAgentStop } from "./processGroup";

const CACHE_TTL_MS = 5 * 60 * 1000;
const BLOCK_STALE_MS = 30 * 1000;
const GONE_MODEL_TTL_MS = 24 * 60 * 60 * 1000;
const SIGN_IN_KILL_GRACE_MS = 1000;
const PROBE_HARD_MARGIN_MS = 500;
const SIGN_IN_ERROR_PATTERN = /unauthorized|invalid api key|authentication|not logged in|please run .*login/i;
const BALANCE_ERROR_PATTERN = /insufficient (?:balance|funds|credits?)/i;
const ALLOWANCE_ERROR_PATTERN = /free\s+usage\s+limit|usage limit|rate ?limit|too many requests|quota|allowance|resets at|\b429\b/i;
const NO_TOOLS_ERROR_PATTERN = /does not support tool|tools? (?:are |is )?not supported|function calling (?:is )?not supported|tool[_ ]?(?:use|calling) (?:is )?not supported/i;
const NO_VISION_ERROR_PATTERN = /does not support (?:image|vision|multimodal)|image inputs? (?:are |is )?not supported|cannot (?:see|read|process|accept) images?|vision (?:is )?not supported|multimodal (?:is )?not supported/i;
const REGION_ERROR_PATTERN = /not available in (?:your|this) (?:region|country|location)|unsupported (?:region|country|location)|country not supported|geo[- ]?block|restricted in (?:your|this) (?:region|country)/i;
const MODEL_GONE_ERROR_PATTERN = /model not found|no such model|unknown model|\bmodel\b[^.\n]{0,40}\bdoes not exist|no longer available(?:\s+on\s+opencode)?|\bmodel\b[^.\n]{0,40}\b(?:deprecated|retired)|not offered by this agent|providermodelnotfound/i;
const BUSY_ERROR_PATTERN = /overloaded|at capacity|too busy|temporarily unavailable|service unavailable|server is busy|\b503\b|\b529\b/i;
const RESETS_IN_PATTERN = /resets? in\s+((?:\d+\s*[dhms]\s*)+)/i;
const ISO_TIMESTAMP_PATTERN = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/;

/** Extra details passed when recording a real run failure. */
export interface RunFailureContext {
  model?: string;
  models?: readonly ConnectionModel[];
  errorName?: string;
}

/** Model-level recovery guidance returned when one model failed while the maker itself can still work. */
export interface RunFailureAdvice {
  message: string;
  alternatives: AgentAlternative[];
}

// Plain label for an OpenCode model id, stripping the leading "OpenCode / " vendor prefix.
function opencodeModelLabel(models: readonly ConnectionModel[], id: string): string {
  const raw = models.find((m) => m.id === id)?.name ?? id.split("/").pop() ?? id;
  return raw.replace(/^OpenCode\s*\/\s*/i, "").trim() || raw;
}

// Short button label for trying another free OpenCode model.
function tryFreeButtonLabel(model: ConnectionModel): string {
  const label = opencodeModelLabel([model], model.id);
  return /\bfree\b/i.test(label) ? `Try ${label}` : `Try ${label} (Free)`;
}

/** Persisted non-secret settings for connections. Never holds any API key, token, or email. */
interface ConnectionsConfig {
  claudeAuthMode?: ClaudeAuthMode;
  /** Owner's saved ticks. Omitted until the owner saves a tick for the first time (`first: true`). */
  enabled?: Partial<Record<AgentId, boolean>>;
  /** Models observed to be gone/retired by the maker, mapped from "<agent>:<model>" to ISO time recorded; forgotten after a day or on explicit refresh. */
  goneModels?: Record<string, string>;
}

/** Injectable dependencies for ConnectionManager tests. */
export interface ConnectionManagerDeps {
  configFile?: string;
  env?: NodeJS.ProcessEnv;
  probe?: (id: AgentId, options: ProbeOptions) => Promise<ProbeResult>;
  timeoutMs?: number;
  spawn?: typeof spawn;
  now?: () => string;
  nowMs?: () => number;
  /** Saved choice from an existing .aideos/agent.json so it counts as ticked on first start. */
  defaultTickHint?: () => AgentId | null;
}

interface ActiveSignIn {
  child: ChildProcess;
  untrack: () => void;
  killTimer?: ReturnType<typeof setTimeout>;
  stopped: boolean;
}

// True for a valid Claude auth mode choice.
function isClaudeAuthMode(value: unknown): value is ClaudeAuthMode {
  return value === "plan" || value === "key";
}

// The time a run's limit message says the allowance is back, or undefined when it says none: an ISO timestamp, or "Resets in 8m57s" / "resets in 1h 5m" / "resets in 45s" counted from now.
function extractRefillsAt(output: string, nowMs: number): string | undefined {
  const match = ISO_TIMESTAMP_PATTERN.exec(output);
  if (match) {
    const ms = Date.parse(match[0]);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }
  const span = RESETS_IN_PATTERN.exec(output)?.[1];
  if (!span) return undefined;
  const unitMs = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
  let total = 0;
  for (const part of span.matchAll(/(\d+)\s*([dhms])/gi)) total += Number(part[1]) * unitMs[part[2].toLowerCase() as keyof typeof unitMs];
  return total > 0 ? new Date(nowMs + total).toISOString() : undefined;
}

/** Holds cached probe state, Claude auth mode choice, and active sign-in processes for all four makers. */
export class ConnectionManager {
  private readonly configFile: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly probeFn: (id: AgentId, options: ProbeOptions) => Promise<ProbeResult>;
  private readonly timeoutMs: number;
  private readonly spawnFn: typeof spawn;
  private readonly now: () => string;
  private readonly nowMs: () => number;
  private defaultTickHint: (() => AgentId | null) | undefined;

  private config: ConnectionsConfig;
  private cache = new Map<AgentId, Connection>();
  private inFlight = new Map<AgentId, Promise<Connection>>();
  private lastProbeAt = new Map<AgentId, number>();
  private refilledCheckedFor = new Map<AgentId, string>();
  private claudeModelsCache: { version: string; models: ConnectionModel[] } | undefined;
  private noToolsModels = new Set<string>();
  private noVisionModels = new Set<string>();
  private goneModels = new Map<string, number>();
  private signIns = new Map<AgentId, ActiveSignIn>();
  private startingSignIns = new Set<AgentId>();
  private recheckingAfterSignIn = new Set<AgentId>();

  constructor(deps: ConnectionManagerDeps = {}) {
    this.env = deps.env ?? { ...environment };
    const stateDir = this.env.AIDEOS_STATE_DIR || path.join(os.homedir(), ".aideos");
    this.configFile = deps.configFile ?? path.join(stateDir, "connections.json");
    this.probeFn = deps.probe ?? probeAgent;
    this.timeoutMs = deps.timeoutMs ?? PROBE_TIMEOUT_MS;
    this.spawnFn = deps.spawn ?? spawn;
    this.now = deps.now ?? (() => new Date().toISOString());
    this.nowMs = deps.nowMs ?? (() => Date.parse(this.now()));
    this.defaultTickHint = deps.defaultTickHint;
    this.config = this.loadConfig();
    for (const [key, at] of Object.entries(this.config.goneModels ?? {})) {
      const ms = Date.parse(at);
      this.goneModels.set(key, Number.isFinite(ms) ? ms : this.nowMs());
    }
  }

  /** Wires the saved .aideos/agent.json reader without introducing an import cycle. */
  setDefaultTickHint(hint: () => AgentId | null): void {
    this.defaultTickHint = hint;
  }

  // Reads the non-secret config file; missing or malformed files fall back to defaults.
  private loadConfig(): ConnectionsConfig {
    try {
      const raw = JSON.parse(fs.readFileSync(this.configFile, "utf8")) as {
        claudeAuthMode?: unknown;
        enabled?: Record<string, unknown>;
        goneModels?: unknown;
      };
      const out: ConnectionsConfig = {};
      if (isClaudeAuthMode(raw?.claudeAuthMode)) {
        out.claudeAuthMode = raw.claudeAuthMode;
      }
      if (raw?.enabled && typeof raw.enabled === "object" && !Array.isArray(raw.enabled)) {
        const enabled: Partial<Record<AgentId, boolean>> = {};
        for (const id of RUN_AGENTS) {
          if (typeof raw.enabled[id] === "boolean") enabled[id] = raw.enabled[id];
        }
        out.enabled = enabled;
      }
      if (Array.isArray(raw?.goneModels)) {
        const gone: Record<string, string> = {};
        const fallbackAt = this.now();
        for (const item of raw.goneModels) {
          if (typeof item === "string" && item.includes(":")) gone[item] = fallbackAt;
        }
        if (Object.keys(gone).length > 0) out.goneModels = gone;
      } else if (raw?.goneModels && typeof raw.goneModels === "object") {
        const gone: Record<string, string> = {};
        for (const [key, value] of Object.entries(raw.goneModels as Record<string, unknown>)) {
          if (key.includes(":") && typeof value === "string" && Number.isFinite(Date.parse(value))) {
            gone[key] = value;
          }
        }
        if (Object.keys(gone).length > 0) out.goneModels = gone;
      }
      return out;
    } catch {
      return {};
    }
  }

  // Saves only the open authMode choice, saved ticks, and gone-model exclusions (never any key, token, or email).
  private saveConfig(): void {
    fs.mkdirSync(path.dirname(this.configFile), { recursive: true });
    const goneModels: Record<string, string> = {};
    for (const [key, ms] of [...this.goneModels.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      goneModels[key] = new Date(ms).toISOString();
    }
    const payload: ConnectionsConfig = {
      claudeAuthMode: this.claudeAuthMode(),
      ...(this.config.enabled !== undefined ? { enabled: this.config.enabled } : {}),
      ...(Object.keys(goneModels).length > 0 ? { goneModels } : {}),
    };
    fs.writeFileSync(this.configFile, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
  }

  // True while a model is still within its 24-hour gone-model window; forgets expired entries so live lists can offer it again.
  private isModelGone(id: AgentId, modelId: string): boolean {
    const key = `${id}:${modelId}`;
    const recordedAt = this.goneModels.get(key);
    if (recordedAt === undefined) return false;
    if (this.nowMs() - recordedAt >= GONE_MODEL_TTL_MS) {
      this.goneModels.delete(key);
      this.saveConfig();
      return false;
    }
    return true;
  }

  /** True until the owner has saved any tick. */
  isFirstStart(): boolean {
    return this.config.enabled === undefined;
  }

  // Returns the maker ticked by default on first start: the saved .aideos/agent.json choice if any, else the first connected maker.
  private firstTickId(list?: Connection[]): AgentId | undefined {
    const hint = this.defaultTickHint?.();
    if (hint) return hint;
    const items = list ?? RUN_AGENTS.map((id) => this.cache.get(id)).filter((c): c is Connection => Boolean(c));
    return items.find((c) => !c.checking && c.state === "connected")?.id;
  }

  // Applies effective `enabled` (saved ticks, or the saved-choice hint / first connected maker on first start).
  private withEnabled(list: Connection[]): Connection[] {
    if (this.config.enabled !== undefined) {
      return list.map((c) => ({ ...c, enabled: Boolean(this.config.enabled![c.id]) }));
    }
    const allCached = RUN_AGENTS.map((id) => list.find((c) => c.id === id) ?? this.cache.get(id)).filter((c): c is Connection => Boolean(c));
    const defaultId = this.firstTickId(allCached);
    return list.map((c) => ({ ...c, enabled: c.id === defaultId }));
  }

  // The one rule for who does a task: the owner's ticked choice, else the ticked maker of this conversation, else the first ticked
  // one that is connected. When none is, the first ticked one stands there with the reason why it cannot work.
  private pick(list: Connection[], savedChoice: AgentId | null, pinnedAgent?: AgentId | null): Connection | undefined {
    const ticked = list.filter((c) => c.enabled);
    const find = (id: AgentId | null | undefined) => ticked.find((c) => c.id === id);
    return find(savedChoice) ?? find(pinnedAgent) ?? ticked.find((c) => c.state === "connected") ?? ticked[0];
  }

  /** Who does the next task, as far as is known now; begins to look at the makers when nobody did yet. decideAgent() follows the same rule. */
  whoWorks(savedChoice: AgentId | null, pinnedAgent?: AgentId | null): Connection | null {
    return this.pick(this.snapshot(), savedChoice, pinnedAgent) ?? null;
  }

  // Why a maker cannot take a task, with who could instead; undefined when it can. A look that timed out ("problem") stops nobody.
  private blockOf(entry: Connection, all: Connection[]): AgentDecision["blocked"] {
    const { id, state } = entry;
    if (state === "connected" || state === "problem") return undefined;
    const message =
      state === "allowance_empty"
        ? entry.message || `${CONNECTION_LABEL[id]} is out of allowance.`
        : state === "sign_in_needed"
          ? `Sign in to ${CONNECTION_LABEL[id]} to continue.`
          : `${CONNECTION_LABEL[id]} is not on this Mac.`;
    return { agent: id, state, message, alternatives: this.alternativesFrom(all, id) };
  }

  /** Why a maker whose run just failed cannot take the next one either, and who could; undefined when it still can. */
  blockedNow(id: AgentId): AgentDecision["blocked"] {
    const all = this.withEnabled(RUN_AGENTS.map((agent) => this.cache.get(agent)).filter((c): c is Connection => Boolean(c)));
    const entry = all.find((c) => c.id === id);
    return entry && this.blockOf(entry, all);
  }

  // Effective ticked & connected makers as plain alternative descriptors.
  private alternativesFrom(list: Connection[], exclude?: AgentId): AgentAlternative[] {
    return list
      .filter((c) => c.id !== exclude && c.enabled && c.state === "connected")
      .map((c) => ({ id: c.id, name: CONNECTION_LABEL[c.id] }));
  }

  /**
   * Decides which maker runs a task (waiting for bounded probes on cold start).
   * Who it is says pick().
   * Before blocking on an empty, signed-out, or missing state older than 30s (or past refillsAt), probes that one maker freshly.
   * A probe timeout ("problem") never blocks an explicit or pinned choice.
   */
  async decideAgent(savedChoice: AgentId | null, pinnedAgent?: AgentId | null): Promise<AgentDecision> {
    const all = await this.list();
    const entry = this.pick(all, savedChoice, pinnedAgent);
    if (!entry) return {};
    let blocked = this.blockOf(entry, all);
    if (blocked) {
      const now = this.nowMs();
      const checkedMs = Date.parse(entry.checkedAt);
      const refillMs = entry.refillsAt ? Date.parse(entry.refillsAt) : NaN;
      const stale =
        !Number.isFinite(checkedMs) ||
        now - checkedMs > BLOCK_STALE_MS ||
        (Number.isFinite(refillMs) && refillMs <= now);
      if (stale) {
        const fresh = await this.check(entry.id);
        blocked = this.blockOf(fresh, all.map((c) => (c.id === entry.id ? fresh : c)));
      }
    }
    return blocked ? { blocked } : { agent: entry.id };
  }

  /**
   * Checks a requested model and thinking level against what the probe found.
   * Unknown typed model ids (such as full model ids not listed in short aliases) pass through so the maker itself decides.
   * Only refuses a thinking level that a known model (or, when no model is given, any probed model) does not offer.
   */
  async validateChoice(agent: AgentId, model?: string, effort?: string): Promise<string | null> {
    if (!model && !effort) return null;
    // Any other name may exist though the maker's list does not carry it, so its program decides.
    if (model && !/^[^\s-]\S*$/.test(model)) return "The name of a model has no spaces and does not begin with a dash.";
    if (model && (this.isModelGone(agent, model) || (agent === "opencode" && isRetiredOpencodeModel(model)))) {
      return `${model} is no longer available on ${CONNECTION_LABEL[agent]}.`;
    }
    const entry = this.cache.get(agent) ?? (await this.check(agent));
    if (entry.models.length === 0) return null;
    if (model) {
      const found = entry.models.find((m) => m.id === model);
      if (!found) return null;
      if (effort && !found.efforts.includes(effort)) {
        return `${CONNECTION_LABEL[agent]} does not offer thinking level "${effort}" for ${found.name}.`;
      }
      return null;
    }
    if (effort) {
      if (!effortsFor(entry.models).includes(effort)) return `${CONNECTION_LABEL[agent]} does not offer thinking level "${effort}".`;
    }
    return null;
  }

  /** Claude's saved auth mode choice ("plan" by default). */
  claudeAuthMode(): ClaudeAuthMode {
    return this.config.claudeAuthMode ?? "plan";
  }

  /** Probed models already cached for one maker, without starting any background probe. */
  cachedModels(id: AgentId): ConnectionModel[] {
    return this.cache.get(id)?.models ?? [];
  }

  // Builds a Connection object from a ProbeResult and current sign-in flag.
  private buildConnection(id: AgentId, result: ProbeResult): Connection {
    const signingIn = this.signIns.has(id);
    const enabled = this.config.enabled !== undefined ? Boolean(this.config.enabled[id]) : this.firstTickId() === id;
    const rawModels = result.models
      .filter((m) => !this.isModelGone(id, m.id))
      .map((m) => ({
        ...m,
        ...(this.noToolsModels.has(`${id}:${m.id}`) ? { noTools: true as const } : {}),
        ...(this.noVisionModels.has(`${id}:${m.id}`) ? { noVision: true as const } : {}),
      }));
    const models = id === "opencode" ? orderOpencodeModels(rawModels) : rawModels;
    return {
      id,
      name: CONNECTION_LABEL[id],
      state: result.state,
      ...(result.message ? { message: redactProbeText(result.message) } : {}),
      ...(result.refillsAt ? { refillsAt: result.refillsAt } : {}),
      ...(result.allowance ? { allowance: result.allowance } : {}),
      ...(signingIn ? { signingIn: true } : {}),
      ...(id === "opencode" ? { signIn: false as const } : {}),
      enabled,
      installUrl: INSTALL_URLS[id],
      ...(id === "claude" ? { authMode: result.authMode ?? this.claudeAuthMode() } : {}),
      models,
      ...(acpLaunchFor(id) ? {} : { anyModel: true as const }),
      can: [...AGENT_JOBS[id]],
      paints: AGENT_PAINTS[id],
      checkedAt: this.now(),
    };
  }

  // Builds a quiet "Looking..." placeholder while an uncached probe runs in the background.
  private checkingPlaceholder(id: AgentId): Connection {
    return {
      ...this.buildConnection(id, {
        state: "connected",
        message: `Looking at ${CONNECTION_LABEL[id]}...`,
        models: [],
      }),
      checking: true,
    };
  }

  // Builds a minimal placeholder connection before a first probe finishes.
  private placeholder(id: AgentId): Connection {
    return this.buildConnection(id, {
      state: "problem",
      message: `Checking ${CONNECTION_LABEL[id]}...`,
      models: [],
    });
  }

  // Runs one bounded probe and caches its outcome. Never lets a slow maker block the others.
  private runProbe(id: AgentId, forceClaudeModels: boolean, bypassInFlight = forceClaudeModels): Promise<Connection> {
    const existing = this.inFlight.get(id);
    if (existing && !bypassInFlight) return existing;
    this.lastProbeAt.set(id, this.nowMs());

    const holder: { promise?: Promise<Connection> } = {};
    const promise = (async (): Promise<Connection> => {
      const options: ProbeOptions = {
        env: this.env,
        timeoutMs: this.timeoutMs,
        ...(id === "claude"
          ? {
              claudeAuthMode: this.claudeAuthMode(),
              ...(this.claudeModelsCache ? { cachedClaude: this.claudeModelsCache } : {}),
              forceClaudeModels,
            }
          : {}),
      };

      let timer: ReturnType<typeof setTimeout> | undefined;
      let result: ProbeResult;
      try {
        result = await Promise.race([
          this.probeFn(id, options),
          new Promise<ProbeResult>((resolve) => {
            timer = setTimeout(() => {
              resolve({
                state: "problem",
                message: `${CONNECTION_LABEL[id]} did not answer in time.`,
                models: this.cache.get(id)?.models ?? [],
              });
            }, this.timeoutMs + PROBE_HARD_MARGIN_MS);
          }),
        ]);
      } catch (err) {
        result = {
          state: "problem",
          message: redactProbeText(err instanceof Error ? err.message : String(err)),
          models: this.cache.get(id)?.models ?? [],
        };
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (id === "claude" && result.version && result.models.length > 0) {
        this.claudeModelsCache = { version: result.version, models: result.models };
      }
      const connection = this.buildConnection(id, result);
      if (this.inFlight.get(id) === holder.promise) this.cache.set(id, connection);
      return connection;
    })();
    holder.promise = promise;

    this.inFlight.set(id, promise);
    void promise.finally(() => {
      if (this.inFlight.get(id) === promise) this.inFlight.delete(id);
    });
    return promise;
  }

  // Triggers a non-blocking background refresh when an entry is stale (> 5 min) or its refillsAt just passed.
  private maybeRefreshInBackground(id: AgentId, cached: Connection): void {
    if (this.inFlight.has(id)) return;
    const now = this.nowMs();
    if (cached.refillsAt) {
      const refillMs = Date.parse(cached.refillsAt);
      if (Number.isFinite(refillMs) && refillMs <= now && this.refilledCheckedFor.get(id) !== cached.refillsAt) {
        this.refilledCheckedFor.set(id, cached.refillsAt);
        void this.runProbe(id, false);
        return;
      }
    }
    const last = this.lastProbeAt.get(id);
    if (last === undefined || now - last >= CACHE_TTL_MS) {
      void this.runProbe(id, false);
    }
  }

  /** Non-blocking view for GET /api/connections: starts uncached/stale probes in background and marks uncached ones `checking: true`. */
  snapshot(): Connection[] {
    const items = RUN_AGENTS.map((id) => {
      const cached = this.cache.get(id);
      if (cached) {
        this.maybeRefreshInBackground(id, cached);
        if (this.recheckingAfterSignIn.has(id)) return { ...cached, checking: true as const };
        return this.signIns.has(id) ? { ...cached, signingIn: true } : cached;
      }
      if (!this.inFlight.has(id)) void this.runProbe(id, false);
      return this.checkingPlaceholder(id);
    });
    return this.withEnabled(items);
  }

  /** Returns all four connections, probing uncached makers in parallel and refreshing stale entries in the background. */
  async list(): Promise<Connection[]> {
    const tasks = RUN_AGENTS.map((id) => {
      const cached = this.cache.get(id);
      if (cached) {
        this.maybeRefreshInBackground(id, cached);
        return Promise.resolve(this.signIns.has(id) ? { ...cached, signingIn: true } : cached);
      }
      return this.runProbe(id, false);
    });
    return this.withEnabled(await Promise.all(tasks));
  }

  /** Saves the owner's tick for one maker (seeding the other defaults on first save so toggling one never flips another). */
  async setEnabled(id: AgentId, enabled: boolean): Promise<Connection> {
    if (this.config.enabled === undefined) {
      const current = await this.list();
      const seeded: Partial<Record<AgentId, boolean>> = {};
      for (const item of current) seeded[item.id] = item.enabled;
      this.config = { ...this.config, enabled: seeded };
    }
    this.config = { ...this.config, enabled: { ...this.config.enabled, [id]: enabled } };
    this.saveConfig();
    const base = this.cache.get(id) ?? (await this.runProbe(id, false));
    const next: Connection = { ...base, enabled };
    this.cache.set(id, next);
    return next;
  }

  /** Re-probes one maker (forgetting cached gone models for it, forcing a fresh Claude model list) and updates the cache. */
  async check(id: AgentId): Promise<Connection> {
    let forgot = false;
    for (const key of [...this.goneModels.keys()]) {
      if (key.startsWith(`${id}:`)) {
        this.goneModels.delete(key);
        forgot = true;
      }
    }
    if (forgot) this.saveConfig();
    const result = await this.runProbe(id, id === "claude", true);
    const full = RUN_AGENTS.map((agent) => (agent === id ? result : this.cache.get(agent))).filter((c): c is Connection => Boolean(c));
    return this.withEnabled(full).find((c) => c.id === id)!;
  }

  /** Saves Claude's open authMode choice ("plan" or "key") and always runs a fresh probe with the new mode. */
  async setClaudeAuthMode(mode: ClaudeAuthMode): Promise<Connection> {
    this.config = { ...this.config, claudeAuthMode: mode };
    this.saveConfig();
    return this.runProbe("claude", false, true);
  }

  /** Starts the maker's own official sign-in command and re-checks when it finishes. */
  async startSignIn(id: AgentId): Promise<Connection> {
    if (this.signIns.has(id) || this.startingSignIns.has(id)) {
      const current = this.cache.get(id) ?? this.placeholder(id);
      return { ...current, signingIn: true };
    }
    const command = SIGN_IN_COMMANDS[id];
    if (!command) {
      const current = this.cache.get(id) ?? this.placeholder(id);
      const next: Connection = {
        ...current,
        message: "OpenCode sign-in needs a terminal. Run `opencode auth login` once, then click Check again.",
      };
      delete next.signingIn;
      this.cache.set(id, next);
      return next;
    }
    if (!installedAgents(this.env.PATH).includes(id)) {
      return this.check(id);
    }

    // Reserve the slot synchronously before any await so rapid double-clicks cannot spawn two sign-in processes.
    this.startingSignIns.add(id);
    try {
      const base = this.cache.get(id) ?? (await this.check(id));
      if (base.state === "not_installed") return base;

      let child: ChildProcess;
      try {
        child = this.spawnFn(command.cmd, [...command.args], {
          env: agentEnvironment(id, this.env, { claudeAuthMode: this.claudeAuthMode() }),
          detached: process.platform !== "win32",
          stdio: "ignore",
        });
      } catch (err) {
        const failed = this.buildConnection(id, {
          state: "problem",
          message: redactProbeText(err instanceof Error ? err.message : String(err)),
          models: base.models,
        });
        this.cache.set(id, failed);
        return failed;
      }

      const active: ActiveSignIn = {
        child,
        stopped: false,
        untrack: () => {},
      };
      active.untrack = trackAgentStop(() => {
        active.stopped = true;
        signalTree(child, "SIGKILL");
      });
      this.signIns.set(id, active);

      const marked: Connection = { ...base, signingIn: true };
      this.cache.set(id, marked);

      const finish = () => {
        if (this.signIns.get(id) !== active) return;
        this.signIns.delete(id);
        if (active.killTimer) clearTimeout(active.killTimer);
        active.untrack();
        const cached = this.cache.get(id);
        if (cached) {
          const next = { ...cached };
          delete next.signingIn;
          this.cache.set(id, next);
        }
        if (!active.stopped) {
          this.recheckingAfterSignIn.add(id);
          void this.check(id).finally(() => {
            this.recheckingAfterSignIn.delete(id);
          });
        }
      };

      child.once("error", finish);
      child.once("close", finish);

      return marked;
    } finally {
      this.startingSignIns.delete(id);
    }
  }

  /** Stops waiting for an active sign-in flow and terminates its process group cleanly. */
  stopSignIn(id: AgentId): Connection {
    const active = this.signIns.get(id);
    if (active) {
      active.stopped = true;
      this.signIns.delete(id);
      active.untrack();
      signalTree(active.child, "SIGTERM");
      active.killTimer = setTimeout(() => signalTree(active.child, "SIGKILL"), SIGN_IN_KILL_GRACE_MS);
      active.killTimer.unref?.();
    }
    const current = this.cache.get(id) ?? this.placeholder(id);
    const next: Connection = { ...current };
    delete next.signingIn;
    this.cache.set(id, next);
    return next;
  }

  /**
   * Updates cached state when a real run fails for sign-in, balance, or allowance limit reasons.
   * For OpenCode, a paid model with no money or a single unavailable free model keeps OpenCode connected
   * when free alternatives exist, and returns model-level recovery advice instead of blocking the whole maker.
   */
  recordRunFailure(id: AgentId, stop: RunStop | undefined, output: string, context?: RunFailureContext): RunFailureAdvice | undefined {
    const current = this.cache.get(id) ?? this.placeholder(id);
    const mergedRaw = context?.models && context.models.length > 0 ? context.models : current.models;
    const withFlags = (list: readonly ConnectionModel[]) =>
      list
        .filter((m) => !this.isModelGone(id, m.id))
        .map((m) => ({
          ...m,
          ...(this.noToolsModels.has(`${id}:${m.id}`) ? { noTools: true as const } : {}),
          ...(this.noVisionModels.has(`${id}:${m.id}`) ? { noVision: true as const } : {}),
        }));
    const knownModels: ConnectionModel[] =
      id === "opencode" ? orderOpencodeModels(withFlags(mergedRaw)) : withFlags(mergedRaw);
    if (id === "opencode" && current.models.length === 0 && knownModels.length > 0) {
      this.cache.set(id, { ...current, models: knownModels });
    }
    const all = this.withEnabled(RUN_AGENTS.map((agent) => this.cache.get(agent)).filter((c): c is Connection => Boolean(c)));
    const otherMakers = this.alternativesFrom(all, id);
    const shared = openCodeLimitHint(id, output, context?.errorName);
    if (shared) return { message: shared, alternatives: otherMakers };
    const failedModel = context?.model;

    if (stop === "needs_sign_in" || SIGN_IN_ERROR_PATTERN.test(output)) {
      this.markRun(id, current, "sign_in_needed", `Sign in to ${CONNECTION_LABEL[id]} to continue.`);
      return undefined;
    }
    if (BALANCE_ERROR_PATTERN.test(output)) {
      if (id === "opencode" && (!failedModel || !isOpencodeFreeModel(failedModel))) {
        const free = preferredOpencodeFreeModel(knownModels);
        if (free) {
          // A paid model with no money must not mark the whole of OpenCode as empty: its free models still work.
          if (current.state === "allowance_empty") {
            this.markRun(id, { ...current, models: knownModels }, "connected", withNewMakerNote(id, "Connected (free models)."));
          }
          return {
            message: "This model costs money and your OpenCode account has no money left. Use a free model, add credit there, or choose another maker.",
            alternatives: [
              { id: "opencode", name: CONNECTION_LABEL.opencode, model: free.id, label: "Use a free model" },
              ...otherMakers,
            ],
          };
        }
      }
      // The account has no money left: it counts as empty like a used-up allowance, and nothing says when it will be back.
      this.markRun(id, current, "allowance_empty", `Your ${CONNECTION_LABEL[id]} account has no money left. Add some there, or choose another one.`);
      return undefined;
    }
    if (failedModel && NO_VISION_ERROR_PATTERN.test(output)) {
      this.noVisionModels.add(`${id}:${failedModel}`);
      const updated = knownModels.map((m) => (m.id === failedModel ? { ...m, noVision: true as const } : m));
      const updatedModels = id === "opencode" ? orderOpencodeModels(updated) : updated;
      this.cache.set(id, { ...current, models: updatedModels });
      const label = id === "opencode" ? opencodeModelLabel(updatedModels, failedModel) : (updatedModels.find((m) => m.id === failedModel)?.name ?? failedModel);
      const visionAlt: AgentAlternative[] = [];
      if (id === "opencode") {
        const visionFree = updatedModels.find((m) => m.free && !m.noTools && !m.noVision && m.id !== failedModel);
        if (visionFree) {
          visionAlt.push({ id: "opencode", name: CONNECTION_LABEL.opencode, model: visionFree.id, label: tryFreeButtonLabel(visionFree) });
        }
      }
      return {
        message: `${label} cannot look at pictures. Choose a model that can see pictures, or choose another maker.`,
        alternatives: [...visionAlt, ...otherMakers],
      };
    }
    if (id === "opencode" && failedModel && isOpencodeFreeModel(failedModel)) {
      const label = opencodeModelLabel(knownModels, failedModel);
      const otherFree = preferredOpencodeFreeModel(knownModels, failedModel);
      const freeAlt: AgentAlternative[] = otherFree
        ? [{ id: "opencode", name: CONNECTION_LABEL.opencode, model: otherFree.id, label: tryFreeButtonLabel(otherFree) }]
        : [];
      const fallbackText = otherFree ? "Try another free model, or choose another maker." : "Choose another model or maker.";

      if (NO_TOOLS_ERROR_PATTERN.test(output)) {
        this.noToolsModels.add(`${id}:${failedModel}`);
        const updatedModels = orderOpencodeModels(
          knownModels.map((m) => (m.id === failedModel ? { ...m, noTools: true as const } : m)),
        );
        this.cache.set(id, { ...current, models: updatedModels });
        return {
          message: `${label} cannot use the aideos tools. ${fallbackText}`,
          alternatives: [...freeAlt, ...otherMakers],
        };
      }
      if (REGION_ERROR_PATTERN.test(output)) {
        return {
          message: `${label} is not offered in your region. ${fallbackText}`,
          alternatives: [...freeAlt, ...otherMakers],
        };
      }
      if (MODEL_GONE_ERROR_PATTERN.test(output)) {
        this.goneModels.set(`${id}:${failedModel}`, this.nowMs());
        this.saveConfig();
        const remaining = orderOpencodeModels(knownModels.filter((m) => m.id !== failedModel));
        this.cache.set(id, { ...current, models: remaining });
        const nextFree = preferredOpencodeFreeModel(remaining, failedModel);
        const nextFreeAlt: AgentAlternative[] = nextFree
          ? [{ id: "opencode", name: CONNECTION_LABEL.opencode, model: nextFree.id, label: tryFreeButtonLabel(nextFree) }]
          : [];
        const nextFallbackText = nextFree ? "Try another free model, or choose another maker." : "Choose another model or maker.";
        return {
          message: `${label} is no longer available on OpenCode. ${nextFallbackText}`,
          alternatives: [...nextFreeAlt, ...otherMakers],
        };
      }
      if (BUSY_ERROR_PATTERN.test(output)) {
        return {
          message: `${label} is busy right now. ${fallbackText}`,
          alternatives: [...freeAlt, ...otherMakers],
        };
      }
      if (ALLOWANCE_ERROR_PATTERN.test(output)) {
        return {
          message: `${label} hit its rate limit right now. ${fallbackText}`,
          alternatives: [...freeAlt, ...otherMakers],
        };
      }
    }
    if (ALLOWANCE_ERROR_PATTERN.test(output)) {
      const refillsAt = extractRefillsAt(output, this.nowMs());
      const message = refillsAt ? `Allowance empty, back at ${formatRefillTime(refillsAt, new Date(this.nowMs()))}.` : "Allowance empty.";
      this.markRun(id, current, "allowance_empty", message, refillsAt);
    }
    return undefined;
  }

  /** Updates cached allowance when a live run reports official rate-limit numbers (for example Codex or Claude). */
  recordAllowance(id: AgentId, allowance: ConnectionAllowance): void {
    const current = this.cache.get(id);
    if (!current) return;
    const used = allowance.usedPercent ?? Math.max(0, Math.min(100, 100 - allowance.leftPercent));
    const next: Connection = {
      ...current,
      allowance,
      checkedAt: this.now(),
    };
    if (used >= 100 && current.state === "connected") {
      next.state = "allowance_empty";
      if (allowance.resetsAt) next.refillsAt = allowance.resetsAt;
      next.message = allowance.resetsAt ? `Allowance empty, back at ${formatRefillTime(allowance.resetsAt, new Date(this.nowMs()))}.` : "Allowance empty.";
    } else if (used < 100 && current.state === "allowance_empty") {
      next.state = "connected";
      delete next.refillsAt;
      next.message = withNewMakerNote(id, "Connected.");
    }
    this.cache.set(id, next);
  }

  /** Clears allowance_empty, sign_in_needed, or a transient probe problem after a successful run. */
  recordRunSuccess(id: AgentId): void {
    const current = this.cache.get(id);
    if (!current) return;
    if (current.state !== "allowance_empty" && current.state !== "sign_in_needed" && current.state !== "problem") return;
    this.markRun(id, current, "connected", withNewMakerNote(id, "Connected."));
  }

  // Caches a connection with the state and message a real run left it in; `refillsAt` is kept only when the run says when it is back.
  private markRun(id: AgentId, current: Connection, state: Connection["state"], message: string, refillsAt?: string): void {
    const next: Connection = { ...current, state, message, checkedAt: this.now() };
    if (refillsAt) next.refillsAt = refillsAt;
    else delete next.refillsAt;
    this.cache.set(id, next);
  }
}

let shared: ConnectionManager | null = null;

/** The studio server's shared connection manager. */
export function connectionManager(): ConnectionManager {
  if (!shared) shared = new ConnectionManager();
  return shared;
}
