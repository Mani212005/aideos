/**
 * File Description: Pure model-list, short-name, thinking-depth and attention-count rules for the Fish Tank window. Every rule is deterministic, table-free and browser-safe so the UI and tests share one source of truth.
 * Inputs and outputs: connections, models and seats -> unique short names, first-3 model choices, real thinking levels and one consistent attention count.
 * Used by: editor/src/components/team/{FishTank,FishTankGrid,FishEditor,MakersGrid,TeamButton}.tsx, editor/src/components/team/teamWords.ts, backend/team/teamModels.test.ts.
 */

import {
  addTokenUsage,
  CONNECTION_LABEL,
  defaultEffortFor,
  effortsFor,
  MAKERS_OWN,
  modelCanSeePictures,
  nearestEffort,
  type AgentId,
  type AllowanceWindow,
  type Connection,
  type ConnectionModel,
  type Job,
  type TokenUsage,
} from "../../../../backend/agentRun/connectionTypes";
import { isOneWorkerTeam, JOB_LABEL, JOBS, type Seat, type Team, type Work } from "../../../../backend/team/types";

/** Maximum number of featured model bubbles shown before "All N models". */
const FEATURED_MODEL_COUNT = 3;
/** Maximum readable length before compacting a "LongWord (Variant)" display name. */
const COMPACT_PAREN_MIN_LEN = 16;

// Strips the maker's own name when it repeats at the start of a model name (e.g. "Gemini Neon" -> "Neon", "OpenCode / Big Pickle" -> "Big Pickle").
function stripMakerPrefix(name: string, makerName: string): string {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  const lowerMaker = makerName.toLowerCase();
  if (lower.startsWith(lowerMaker)) {
    const afterSlash = /^\s*\/\s*(.+)$/.exec(trimmed.slice(makerName.length));
    if (afterSlash) return afterSlash[1].trim();
  }
  const prefix = `${lowerMaker} `;
  return lower.startsWith(prefix) ? trimmed.slice(prefix.length).trim() : trimmed;
}

// Strips leading provider slash paths (e.g. "DeepSeek / DeepSeek V4 Pro" -> "V4 Pro").
function stripProviderPath(name: string): string {
  const parts = name.split("/").map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return name;
  const leaf = parts[parts.length - 1];
  const vendor = parts[parts.length - 2];
  if (vendor && leaf.toLowerCase().startsWith(`${vendor.toLowerCase()} `) && leaf.length > vendor.length + 1) {
    return leaf.slice(vendor.length + 1).trim();
  }
  return leaf;
}

// Strips trailing date or build stamps such as " 1214", "-20251001" or " (20250219)" (including before a trailing " Free") when a clear name remains.
function stripBuildStamp(name: string): string {
  const freeSuffix = /\s+free$/i.exec(name);
  const stem = freeSuffix ? name.slice(0, freeSuffix.index) : name;
  let out = stem.replace(/\s*\(\d{8}\)$/, "").replace(/[-\s]\d{8}$/, "").trim();
  const four = /^(.+\S)\s+(\d{4})$/.exec(out);
  if (four) {
    const [, head, digits] = four;
    const num = Number(digits);
    const month = Number(digits.slice(0, 2));
    const day = Number(digits.slice(2, 4));
    const isStamp = (month >= 1 && month <= 12 && day >= 1 && day <= 31) || (num >= 2020 && num <= 2039);
    if (isStamp && head.length >= 3) out = head.trim();
  }
  return (out ? `${out}${freeSuffix ? freeSuffix[0] : ""}` : name);
}

// Compacts long "LongWord (Variant)" labels (e.g. "Orchestrator (Neon)" -> "Neon · Orch.") without a lookup table.
function compactParenthetical(name: string): string {
  if (name.length <= COMPACT_PAREN_MIN_LEN) return name;
  const match = /^([A-Za-z]{7,})\s*\(([^)]+)\)$/.exec(name);
  if (!match) return name;
  const [, word, inner] = match;
  return `${inner.trim()} \u00b7 ${word.slice(0, 4)}.`;
}

// Produces a single model's shortest candidate at the requested detail level (0 = shortest, 3 = full without maker prefix).
function shortAtLevel(full: string, makerName: string, level: 0 | 1 | 2 | 3): string {
  const withoutMaker = stripMakerPrefix(full, makerName);
  if (level === 3) return withoutMaker || full;
  if (level === 2) return compactParenthetical(withoutMaker) || withoutMaker;
  const withoutPath = stripProviderPath(withoutMaker);
  if (level === 1) return compactParenthetical(withoutPath) || withoutPath;
  const withoutStamp = stripBuildStamp(withoutPath);
  return compactParenthetical(withoutStamp) || withoutStamp;
}

/**
 * Computes short display names for a maker's models using a table-free rule.
 * Colliding models step back up in detail (build stamp, provider path, full name, then id suffix) so two models never share one short name.
 */
export function shortModelNames(models: readonly Pick<ConnectionModel, "id" | "name">[], makerName: string): Map<string, string> {
  const chosen = new Map<string, string>();
  for (const model of models) {
    chosen.set(model.id, shortAtLevel(model.name, makerName, 0));
  }
  for (const nextLevel of [1, 2, 3] as const) {
    const groups = new Map<string, Array<Pick<ConnectionModel, "id" | "name">>>();
    for (const model of models) {
      const key = (chosen.get(model.id) ?? "").toLowerCase();
      const list = groups.get(key) ?? [];
      list.push(model);
      groups.set(key, list);
    }
    for (const colliding of groups.values()) {
      if (colliding.length < 2) continue;
      for (const model of colliding) {
        chosen.set(model.id, shortAtLevel(model.name, makerName, nextLevel));
      }
    }
  }
  // Final tie-breaker when two entries share an identical display name: append the distinguishing part of the id.
  const finalGroups = new Map<string, Array<Pick<ConnectionModel, "id" | "name">>>();
  for (const model of models) {
    const key = (chosen.get(model.id) ?? "").toLowerCase();
    const list = finalGroups.get(key) ?? [];
    list.push(model);
    finalGroups.set(key, list);
  }
  for (const colliding of finalGroups.values()) {
    if (colliding.length < 2) continue;
    for (const model of colliding) {
      const suffix = model.id.split("/").pop() ?? model.id;
      chosen.set(model.id, `${chosen.get(model.id)} (${suffix})`);
    }
  }
  return chosen;
}

// Short display name for a single model, disambiguated against its maker's sibling models when provided.
function shortModelName(full: string, makerName: string, siblings?: readonly Pick<ConnectionModel, "id" | "name">[], modelId?: string): string {
  if (siblings && siblings.length > 0 && modelId) {
    const map = shortModelNames(siblings, makerName);
    const hit = map.get(modelId);
    if (hit) return hit;
  }
  return shortAtLevel(full, makerName, 0);
}

/** A model option prepared for the Fish Tank picker. */
export interface ModelChoice {
  id: string;
  fullName: string;
  shortName: string;
  efforts: string[];
  defaultEffort?: string;
  older?: true;
  free?: true;
  privacyNote?: string;
  noTools?: true;
  noVision?: true;
  custom?: true;
}

/**
 * Splits a maker's models into the featured first three (the one currently in use, then the newest non-older models)
 * and the complete list behind "All N models" (where older models live).
 */
export function modelChoicesFor(maker: Connection, currentModelId?: string): { featured: ModelChoice[]; all: ModelChoice[]; hasMore: boolean } {
  const realModels = maker.models.filter((model) => model.id !== MAKERS_OWN);
  const customEntry: ConnectionModel | null =
    currentModelId && !realModels.some((model) => model.id === currentModelId)
      ? { id: currentModelId, name: currentModelId, efforts: [] }
      : null;
  const combined = customEntry ? [customEntry, ...realModels] : realModels;
  const shorts = shortModelNames(combined, maker.name);

  const toChoice = (model: ConnectionModel, custom = false): ModelChoice => ({
    id: model.id,
    fullName: stripMakerPrefix(model.name, maker.name) || model.name,
    shortName: shorts.get(model.id) ?? shortAtLevel(model.name, maker.name, 0),
    efforts: model.efforts,
    ...(model.defaultEffort ? { defaultEffort: model.defaultEffort } : {}),
    ...(model.older ? { older: true as const } : {}),
    ...(model.free ? { free: true as const } : {}),
    ...(model.privacyNote ? { privacyNote: model.privacyNote } : {}),
    ...(model.noTools ? { noTools: true as const } : {}),
    ...(model.noVision ? { noVision: true as const } : {}),
    ...(custom ? { custom: true as const } : {}),
  });

  const all = combined.map((model) => toChoice(model, customEntry !== null && model.id === customEntry.id));
  const featured: ModelChoice[] = [];
  const seen = new Set<string>();
  const add = (choice: ModelChoice | undefined) => {
    if (!choice || seen.has(choice.id) || featured.length >= FEATURED_MODEL_COUNT) return;
    seen.add(choice.id);
    featured.push(choice);
  };

  // 1. The model currently in use on this fish always appears first (even if older or custom).
  if (currentModelId) add(all.find((choice) => choice.id === currentModelId));
  else {
    const usual = maker.models.find((model) => model.usual && model.id !== MAKERS_OWN);
    if (usual) add(all.find((choice) => choice.id === usual.id));
  }
  // 2. Fill up to 3 from newest non-older models in the maker's listed order.
  for (const choice of all) {
    if (featured.length >= FEATURED_MODEL_COUNT) break;
    if (!choice.older) add(choice);
  }
  // 3. Only if a maker lists exclusively older models, show up to 3 so the tank is never empty.
  if (featured.length === 0) {
    for (const choice of all.slice(0, FEATURED_MODEL_COUNT)) add(choice);
  }

  return { featured, all, hasMore: all.length > featured.length };
}

/**
 * The real thinking level a seat will actually run at, or undefined when none is set and the maker/docs do not state one.
 * One rule: what is shown is what is sent. Never invents a level.
 */
export function effectiveEffort(models: readonly ConnectionModel[], seat: Seat): string | undefined {
  if (seat.effort) {
    const offered = effortsFor(models, seat.model);
    if (offered.length === 0 || offered.includes(seat.effort)) return seat.effort;
  }
  return defaultEffortFor(models, seat.model);
}

/** Steps thinking depth by -1 or +1. From an unset level (OpenCode/unknown), the first press picks the middle offered level. */
export function stepEffort(efforts: readonly string[], current: string | undefined, delta: -1 | 1): string | undefined {
  if (efforts.length === 0) return undefined;
  if (!current || !efforts.includes(current)) {
    return efforts[Math.floor((efforts.length - 1) / 2)];
  }
  const next = Math.max(0, Math.min(efforts.length - 1, efforts.indexOf(current) + delta));
  return efforts[next];
}

/**
 * Builds the new seat when a person picks a model in Fish Tank.
 * Always stores an explicit real effort when one is shown (preserving the previous level or taking the nearest one offered by the new model).
 */
export function seatWithPickedModel(prevSeat: Seat, prevMaker: Connection | undefined, nextMaker: Connection, nextModelId: string): Seat {
  const prevLevel = prevMaker ? effectiveEffort(prevMaker.models, prevSeat) : prevSeat.effort;
  const nextEfforts = effortsFor(nextMaker.models, nextModelId);
  if (nextEfforts.length === 0) return { agent: nextMaker.id, model: nextModelId };
  const chosen = prevLevel ? nearestEffort(nextEfforts, prevLevel) : defaultEffortFor(nextMaker.models, nextModelId);
  return { agent: nextMaker.id, model: nextModelId, ...(chosen ? { effort: chosen } : {}) };
}

/** Resolves the model id a seat effectively points to (explicit model, or the maker's usual non-default model). */
export function activeModelId(seat: Seat, maker: Connection | undefined): string | undefined {
  if (seat.model) return seat.model;
  if (!maker) return undefined;
  const explicitUsual = maker.models.find((model) => model.usual && model.id !== MAKERS_OWN);
  if (explicitUsual) return explicitUsual.id;
  // Claude lists "default" beside the real alias whose resolved name matches; fall back to the first non-older concrete model.
  const firstCurrent = maker.models.find((model) => model.id !== MAKERS_OWN && !model.older);
  return firstCurrent?.id;
}

/** Plain-English short display info for a seat on a fish, button or card. */
export interface SeatDisplay {
  makerName: string;
  shortModel: string;
  fullModel: string;
  effort?: string;
  free?: true;
  noTools?: true;
  noVision?: true;
  /** True when the short name was shortened from a longer full model name. */
  shortened: boolean;
}

/** Resolves the maker name, short model name, full model name and real thinking level for any seat. */
export function displaySeat(seat: Seat, connections: readonly Connection[]): SeatDisplay {
  const maker = connections.find((one) => one.id === seat.agent);
  const makerName = maker?.name ?? CONNECTION_LABEL[seat.agent];
  const modelId = activeModelId(seat, maker);
  const entry = maker?.models.find((one) => one.id === modelId);
  const rawFull = entry ? stripMakerPrefix(entry.name, makerName) || entry.name : seat.model ? stripMakerPrefix(seat.model, makerName) : "";
  const shortModel = rawFull
    ? maker
      ? shortModelName(entry?.name ?? rawFull, makerName, maker.models.filter((m) => m.id !== MAKERS_OWN), modelId)
      : shortAtLevel(rawFull, makerName, 0)
    : "";
  const effort = maker ? effectiveEffort(maker.models, seat) : seat.effort;
  return {
    makerName,
    shortModel,
    fullModel: rawFull,
    ...(effort ? { effort } : {}),
    ...(entry?.free ? { free: true as const } : {}),
    ...(entry?.noTools ? { noTools: true as const } : {}),
    ...(entry?.noVision ? { noVision: true as const } : {}),
    shortened: Boolean(rawFull && shortModel !== rawFull),
  };
}

/** Who will do the jobs of a film, in a sentence shown before the owner starts them. */
export function whoWorksLine(team: Team, connections: readonly Connection[]): string {
  const named = JOBS.map((job) => {
    const { makerName, shortModel } = displaySeat(team[job], connections);
    return { job, name: shortModel ? `${makerName} \u00b7 ${shortModel}` : makerName };
  });
  return new Set(named.map(({ name }) => name)).size === 1
    ? `${named[0].name} does every job of this film.`
    : `This film's team: ${named.map(({ job, name }) => `${JOB_LABEL[job]} ${name}`).join(", ")}.`;
}

/** Jobs in a team that plan or draw from the owner's storyboard pictures. */
const STORYBOARD_JOBS: readonly Job[] = ["orchestrator", "script", "pictures"];

/** Describes a seat whose selected model cannot look at storyboard pictures. */
export interface BlindStoryboardSeat {
  job?: Job;
  jobLabel?: string;
  modelLabel: string;
}

/** Returns the active seat(s) that cannot look at pictures, so the Start box can warn the owner honestly. */
export function blindStoryboardSeats(
  who: "alone" | "team",
  seat: Seat | null,
  team: Team | null,
  connections: readonly Connection[],
): BlindStoryboardSeat[] {
  if (who === "alone") {
    if (!seat || modelCanSeePictures(seat, connections)) return [];
    const info = displaySeat(seat, connections);
    return [{ modelLabel: info.shortModel || info.makerName }];
  }
  const source: Team | null = team;
  if (!source) {
    if (!seat || modelCanSeePictures(seat, connections)) return [];
    const info = displaySeat(seat, connections);
    return [{ modelLabel: info.shortModel || info.makerName }];
  }
  const blind: BlindStoryboardSeat[] = [];
  for (const job of STORYBOARD_JOBS) {
    const jobSeat = source[job];
    if (!jobSeat || modelCanSeePictures(jobSeat, connections)) continue;
    const info = displaySeat(jobSeat, connections);
    blind.push({ job, jobLabel: JOB_LABEL[job], modelLabel: info.shortModel || info.makerName });
  }
  return blind;
}

/** Formats a token count concisely (e.g. 840, 12.4k, 124k, 1.2M). */
export function formatTokenCount(count: number): string {
  const n = Math.max(0, Math.round(count));
  if (n < 1000) return String(n);
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/**
 * Formats official token usage (read, written, thinking when reported) into a short calm line,
 * or "not reported" when the maker reported nothing. Never invents or guesses missing fields.
 */
export function formatTokenUsage(usage: TokenUsage | undefined): string {
  if (!usage) return "not reported";
  const parts: string[] = [];
  if (typeof usage.read === "number" && Number.isFinite(usage.read) && usage.read >= 0) {
    parts.push(`${formatTokenCount(usage.read)} read`);
  }
  if (typeof usage.written === "number" && Number.isFinite(usage.written) && usage.written >= 0) {
    parts.push(`${formatTokenCount(usage.written)} written`);
  }
  if (typeof usage.thinking === "number" && Number.isFinite(usage.thinking) && usage.thinking > 0) {
    parts.push(`${formatTokenCount(usage.thinking)} thinking`);
  }
  if (parts.length > 0) return parts.join(" \u00b7 ");
  if (typeof usage.total === "number" && Number.isFinite(usage.total) && usage.total > 0) {
    return `${formatTokenCount(usage.total)} tokens`;
  }
  return "not reported";
}

/** Sums a list of optional TokenUsage objects using only officially reported fields. */
export function sumTokenUsage(items: readonly (TokenUsage | undefined)[]): TokenUsage | undefined {
  let total: TokenUsage | undefined;
  for (const item of items) total = addTokenUsage(total, item);
  return total;
}

// Formats a refill timestamp into a short plain phrase ("16:00" today, "Tue 16:00" on another day).
function refillPhrase(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return "later";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "later";
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === now.toDateString() ? time : `${at.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
}

/** Formats one officially reported allowance window as percent used and when it comes back. */
export function formatAllowanceWindow(window: AllowanceWindow, now: Date = new Date()): string {
  const used = Math.max(0, Math.min(100, Math.round(window.usedPercent)));
  const span = window.window === "week" ? " of week" : "";
  return window.resetsAt ? `${used}%${span} used, back ${refillPhrase(window.resetsAt, now)}` : `${used}%${span} used`;
}

// Returns the official allowance windows reported for a connection (sorted tightest-first for compact status).
function allowanceWindowsOf(connection: Connection): AllowanceWindow[] {
  const a = connection.allowance;
  if (!a) return [];
  if (a.windows && a.windows.length > 0) return a.windows;
  const usedPercent = a.usedPercent ?? Math.max(0, Math.min(100, 100 - a.leftPercent));
  const resetsAt = a.resetsAt ?? connection.refillsAt;
  return [{ usedPercent, leftPercent: a.leftPercent, window: a.window, ...(resetsAt ? { resetsAt } : {}) }];
}

// Picks the tightest allowance window (highest percent used) so the primary status line always shows what runs out first.
function tightestWindowOf(windows: readonly AllowanceWindow[]): AllowanceWindow | undefined {
  if (windows.length === 0) return undefined;
  return windows.reduce((worst, cur) => (cur.usedPercent > worst.usedPercent ? cur : worst));
}

/** Full calm allowance line for a maker in the model menu, or "Allowance: not reported" when the maker reports nothing. */
export function formatAllowance(connection: Connection, now: Date = new Date()): string {
  if (connection.state === "allowance_empty") {
    const at = connection.refillsAt ?? connection.allowance?.resetsAt;
    return at ? `100% used, back ${refillPhrase(at, now)}` : "100% used";
  }
  const windows = allowanceWindowsOf(connection);
  if (windows.length === 0) return "Allowance: not reported";
  return windows.map((w) => formatAllowanceWindow(w, now)).join(" \u00b7 ");
}

/**
 * Calm secondary allowance line shown beneath a connected maker's status on the Subscriptions grid:
 * "Allowance: not reported" when the maker reports none, or any secondary window (e.g. weekly alongside 5-hour).
 */
export function allowanceSubline(connection: Connection, now: Date = new Date()): string | null {
  if (connection.checking || connection.signingIn || connection.state !== "connected" || !connection.enabled) return null;
  const windows = allowanceWindowsOf(connection);
  if (windows.length === 0) return "Allowance: not reported";
  const tightest = tightestWindowOf(windows);
  const others = windows.filter((w) => w !== tightest);
  return others.length > 0 ? others.map((w) => formatAllowanceWindow(w, now)).join(" \u00b7 ") : null;
}

export interface MakerStatusInfo {
  text: string;
  tone: "ok" | "warn" | "muted";
  /** True when this maker blocks an active fish or is enabled but cannot currently work. */
  needsAttention: boolean;
  /** Short warning shown beneath a fish assigned to this maker, or null when the fish can work. */
  fishWarning: string | null;
}

/** One consistent status summary for a maker on both the fish grid and the Subscriptions step. */
export function makerStatus(connection: Connection, assigned: boolean, now: Date = new Date()): MakerStatusInfo {
  if (connection.checking) return { text: "Looking...", tone: "muted", needsAttention: false, fishWarning: null };
  if (connection.signingIn) return { text: "Finish on the page that opened", tone: "muted", needsAttention: false, fishWarning: "Signing in..." };
  if (connection.state === "connected") {
    if (!connection.enabled) {
      return {
        text: "Switched off",
        tone: assigned ? "warn" : "muted",
        needsAttention: assigned,
        fishWarning: assigned ? "Switched off" : null,
      };
    }
    const tightest = tightestWindowOf(allowanceWindowsOf(connection));
    const text = tightest ? formatAllowanceWindow(tightest, now) : "Connected";
    return { text, tone: "ok", needsAttention: false, fishWarning: null };
  }
  const active = connection.enabled || assigned;
  switch (connection.state) {
    case "allowance_empty": {
      const at = connection.refillsAt ?? connection.allowance?.resetsAt;
      const text = at ? `100% used, back ${refillPhrase(at, now)}` : "100% used";
      return { text, tone: active ? "warn" : "muted", needsAttention: active, fishWarning: assigned ? text : null };
    }
    case "sign_in_needed": {
      const text = connection.signIn === false && connection.message ? connection.message : "Signed out";
      return { text, tone: active ? "warn" : "muted", needsAttention: active, fishWarning: assigned ? "Signed out" : null };
    }
    case "not_installed":
      return { text: "Not on this Mac", tone: active ? "warn" : "muted", needsAttention: active, fishWarning: assigned ? "Not on this Mac" : null };
    case "problem": {
      const text = connection.message ?? "Has a problem";
      return { text, tone: active ? "warn" : "muted", needsAttention: active, fishWarning: assigned ? "Has a problem" : null };
    }
  }
}

export interface AttentionSummary {
  loading: boolean;
  /** Single count used identically in both the header and the Subscriptions button. */
  count: number;
  /** Distinct maker ids that currently need attention. */
  makerIds: AgentId[];
  /** True when at least one subscription is ticked and connected. */
  hasReady: boolean;
  headerText: string;
  subscriptionsText: string;
}

/**
 * Computes ONE problem count in ONE wording for both the Fish Tank header and Subscriptions button.
 * Counts distinct makers that are assigned to an active fish or enabled and cannot currently work.
 */
export function attentionSummary(connections: readonly Connection[] | null, activeSeats: readonly Seat[], solo: boolean): AttentionSummary {
  if (!connections) {
    return { loading: true, count: 0, makerIds: [], hasReady: false, headerText: "Loading...", subscriptionsText: "Subscriptions" };
  }
  const assignedIds = new Set(activeSeats.map((seat) => seat.agent));
  const anyChecking = connections.some((c) => c.checking && (c.enabled || assignedIds.has(c.id)));
  const allChecking = connections.length > 0 && connections.every((c) => c.checking);
  if (allChecking || (anyChecking && !connections.some((c) => !c.checking && c.enabled && c.state === "connected"))) {
    return { loading: true, count: 0, makerIds: [], hasReady: false, headerText: "Loading...", subscriptionsText: "Subscriptions" };
  }

  const problemIds: AgentId[] = [];
  for (const conn of connections) {
    if (makerStatus(conn, assignedIds.has(conn.id)).needsAttention) problemIds.push(conn.id);
  }
  const hasReady = connections.some((c) => !c.checking && c.enabled && c.state === "connected");
  const count = problemIds.length;
  if (count > 0) {
    return {
      loading: false,
      count,
      makerIds: problemIds,
      hasReady,
      headerText: `${count} ${count === 1 ? "needs" : "need"} attention`,
      subscriptionsText: `Subscriptions (${count})`,
    };
  }
  if (!hasReady) {
    return {
      loading: false,
      count: 0,
      makerIds: [],
      hasReady: false,
      headerText: "No subscriptions ready",
      subscriptionsText: "Subscriptions",
    };
  }
  return {
    loading: false,
    count: 0,
    makerIds: [],
    hasReady: true,
    headerText: solo ? "Ready" : "Team ready",
    subscriptionsText: "Subscriptions",
  };
}

/** Resolves the model button in the film chat so it shows the model actually working on this film rather than an unrelated default chat seat. */
export function chatPickerSeat(input: {
  open: { lead: Pick<Work, "solo" | "seat"> } | null;
  who: "alone" | "team";
  seat: Seat | null;
  team: Team | null;
  trouble: string | null;
  troubleFor?: (agent: AgentId) => string | null;
}): { who: "alone" | "team"; seat: Seat | null; trouble: string | null } {
  const troubleOf = (target: Seat | null): string | null => {
    if (!target) return null;
    if (input.seat && target.agent === input.seat.agent) return input.trouble;
    return input.troubleFor?.(target.agent) ?? null;
  };
  if (input.open?.lead.solo) {
    return { who: "alone", seat: input.open.lead.seat, trouble: troubleOf(input.open.lead.seat) };
  }
  if (!input.open && input.who === "team" && input.team && isOneWorkerTeam(input.team)) {
    return { who: "alone", seat: input.team.orchestrator, trouble: troubleOf(input.team.orchestrator) };
  }
  return { who: input.who, seat: input.seat, trouble: input.trouble };
}
