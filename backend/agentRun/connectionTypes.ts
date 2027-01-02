/**
 * File Description: Shared types and job capabilities for Studio agent connections (the Connection part of the PLAN.md contract).
 * Inputs and outputs: types and static job table -> imported by server probes, manager, routes, and runner.
 * Used by: backend/agentRun/connectionProbes.ts, backend/agentRun/connections.ts, backend/agentRun/connectionRoutes.ts, backend/agentRun/agents.ts, backend/agentRun/driver.ts.
 */

export type AgentId = "claude" | "codex" | "agy" | "opencode";
export type Job = "orchestrator" | "script" | "pictures" | "flow" | "review";
export type ConnectionState = "connected" | "sign_in_needed" | "not_installed" | "allowance_empty" | "problem";
export type ClaudeAuthMode = "plan" | "key";

export interface ConnectionModel {
  id: string;
  name: string;
  /** The thinking levels this model offers, from little to much; empty when it offers none. */
  efforts: string[];
  /** The thinking level this model uses when nobody picks one, when reported by the maker or its official docs. */
  defaultEffort?: string;
  /** The model the maker takes when nobody picks one. */
  usual?: true;
  /** A model the maker keeps for those who still want it, behind its current ones. */
  older?: true;
  /** True when the maker offers this model at no cost. */
  free?: true;
  /** Short plain caution about this model's privacy terms, only where the maker's docs state one (with date read). */
  privacyNote?: string;
  /** True when this model was observed to refuse or lack support for the aideos tools. */
  noTools?: true;
  /** True when this model cannot look at pictures (text-only model). */
  noVision?: true;
}

/** OpenCode's official privacy page for Zen and free models. */
export const OPENCODE_PRIVACY_URL = "https://opencode.ai/docs/zen/#privacy";

/** Short honest notice shown wherever OpenCode free models are chosen. */
export const OPENCODE_PRIVACY_LINE = "Some free models may keep or use what you send to improve their models.";

/** Preferred free OpenCode default while OpenCode offers it. */
const OPENCODE_PREFERRED_FREE_MODEL = "opencode/deepseek-v4.1-flash-free";

/** OpenCode free models verified retired at OpenCode so stale local CLI caches never keep offering them. */
const RETIRED_OPENCODE_MODELS = new Set<string>([
  "opencode/crux-alpha-free", // Verified removed from OpenCode live catalog (2027-01-02).
]);

/** True when OpenCode has retired this model and it must not be offered even if a stale local cache lists it. */
export function isRetiredOpencodeModel(id: string): boolean {
  return RETIRED_OPENCODE_MODELS.has(id.toLowerCase());
}

/**
 * Documented privacy cautions for specific OpenCode free models from https://opencode.ai/docs/zen/#privacy (read 2026-12-30).
 * Never hardcodes a "never trains" promise that could go stale; links users to OpenCode's live privacy page.
 */
const OPENCODE_MODEL_PRIVACY_CAUTIONS: Record<string, string> = {
  "opencode/big-pickle": "OpenCode docs (read 2026-12-30): collected data may be used to improve the model during its free period.",
  "opencode/tidepool-alpha-free": "OpenCode docs (read 2026-12-30): collected data is retained and used to improve the model during its free period.",
  "opencode/iceman-free": "OpenCode docs (read 2026-12-30): collected data is retained and used to improve the model during its free period.",
  "opencode/flint-v1.1-free": "OpenCode docs (read 2026-12-30): data may be retained 30 days and used to improve the model during its free period.",
  "opencode/muse-ember-1.1-free": "OpenCode docs (read 2026-12-30): data is retained for 30 days.",
  "opencode/nemotron-3.5-lightning-free": "OpenCode docs (read 2026-12-30): NVIDIA trial endpoint; logged to improve products - do not send personal or confidential data.",
  "opencode/nemotron-3.5-super-vl-free": "OpenCode docs (read 2026-12-30): NVIDIA trial endpoint; logged to improve products - do not send personal or confidential data.",
};

// Documented privacy caution for a specific OpenCode model (with date read), or undefined when none is recorded.
function opencodeModelPrivacyNote(id: string): string | undefined {
  return OPENCODE_MODEL_PRIVACY_CAUTIONS[id.toLowerCase()];
}

/** True when OpenCode offers this model on its free tier (such as `opencode/*-free`, `*:free`, or `opencode/big-pickle`). */
export function isOpencodeFreeModel(id: string, name = ""): boolean {
  const lowerId = id.toLowerCase();
  const leaf = lowerId.split("/").pop() ?? lowerId;
  if (lowerId === "opencode/big-pickle") return true;
  if (/(?:^|[-_:/])free(?:$|[-_:/])/.test(leaf)) return true;
  if (/\bfree\b/i.test(name)) return true;
  return false;
}

const NON_CHAT_TOKEN =
  /(?:^|[-_/\s.:])(?:image|imagen|dall-?e|flux|seedream|nano-banana|midjourney|stable-diffusion|sdxl|recraft|ideogram|video|sora|veo|kling|runway|pika|tts|transcribe|whisper|speech|kokoro|sonic-3|elevenlabs|parakeet|chirp|embed|embedding|embeddings|moderation|rerank|reranker|realtime|audio-only)(?:$|[-_/\s.:])/i;
const NON_CHAT_VIDEO_VARIANT = /\bminimax-h3-(?:video|highspeed|lite)\b/i;

/** True for image, video, speech, transcription, embedding, moderation and other non-chat models that stay out of chat pickers. */
export function isNonChatModel(id: string, name = ""): boolean {
  return NON_CHAT_TOKEN.test(id) || NON_CHAT_TOKEN.test(name) || NON_CHAT_VIDEO_VARIANT.test(id) || NON_CHAT_VIDEO_VARIANT.test(name);
}

const VISION_MARKER = /(?:^|[-_/\s.:])(?:vl|vision|pixtral|omni|multimodal|janus|4v|4\.5v|4\.6v|gpt-4o|gpt-5|claude|gemini)(?:$|[-_/\s.:])/i;
const TEXT_ONLY_OPENCODE =
  /(?:^|[-_/\s.:])(?:deepseek|big-pickle|nemotron-3\.5-lightning|glm-4(?:\.[567])?|qwen[\d.]*-coder|qwen2\.5|qwen3|codestral|devstral|o1-mini|o3-mini|gpt-3\.5)(?:$|[-_/\s.:])/i;
const TEXT_ONLY_CODEX = /(?:^|[-_/\s.:])(?:o1-mini|o3-mini|gpt-3\.5)(?:$|[-_/\s.:])/i;

/** True when a model is known to be text-only and cannot look at pictures. */
export function isTextOnlyModel(agent: AgentId, id: string, name = ""): boolean {
  if (!id && !name) return false;
  if (agent === "claude" || agent === "agy") return false;
  if (agent === "codex") return TEXT_ONLY_CODEX.test(id) || TEXT_ONLY_CODEX.test(name);
  if (VISION_MARKER.test(id) || VISION_MARKER.test(name)) return false;
  return TEXT_ONLY_OPENCODE.test(id) || TEXT_ONLY_OPENCODE.test(name);
}

/** True when the model resolved for a seat can look at pictures; false when it is known to be text-only. */
export function modelCanSeePictures(
  seat: { agent: AgentId; model?: string },
  connections: readonly Connection[],
): boolean {
  const connection = connections.find((one) => one.id === seat.agent);
  const models = connection?.models ?? [];
  const resolvedId = seat.model || modelForRun(seat.agent, undefined, models) || models.find((m) => m.usual)?.id;
  const entry = models.find((m) => m.id === resolvedId);
  if (entry?.noVision) return false;
  return !isTextOnlyModel(seat.agent, entry?.id ?? resolvedId ?? "", entry?.name ?? "");
}

/** Picks the best free OpenCode model from a list (preferring DeepSeek V4.1 Flash Free while offered, and avoiding tool-incapable models when others exist). */
export function preferredOpencodeFreeModel(models: readonly ConnectionModel[], excludeId?: string): ConnectionModel | undefined {
  const free = models.filter((m) => (m.free || isOpencodeFreeModel(m.id, m.name)) && m.id !== excludeId);
  if (free.length === 0) return undefined;
  const capable = free.filter((m) => !m.noTools);
  const pool = capable.length > 0 ? capable : free;
  return pool.find((m) => m.id.toLowerCase() === OPENCODE_PREFERRED_FREE_MODEL) ?? pool[0];
}

/**
 * Annotates and orders OpenCode chat models: non-chat models removed, free models marked "free" and placed first
 * (preferring DeepSeek V4.1 Flash Free first and tool-incapable models after working ones), with the preferred free
 * model marked `usual` whenever free models are offered.
 */
export function orderOpencodeModels(models: readonly ConnectionModel[]): ConnectionModel[] {
  const annotated = models
    .filter((m) => !isNonChatModel(m.id, m.name) && !isRetiredOpencodeModel(m.id))
    .map((m): ConnectionModel => {
      const free = m.free || isOpencodeFreeModel(m.id, m.name);
      const privacyNote = m.privacyNote ?? (free ? opencodeModelPrivacyNote(m.id) : undefined);
      const base: ConnectionModel = { id: m.id, name: m.name, efforts: [...m.efforts] };
      if (m.defaultEffort) base.defaultEffort = m.defaultEffort;
      if (m.older) base.older = true;
      if (free) base.free = true;
      if (privacyNote) base.privacyNote = privacyNote;
      if (m.noTools) base.noTools = true;
      if (m.noVision || isTextOnlyModel("opencode", m.id, m.name)) base.noVision = true;
      if (m.usual) base.usual = true;
      return base;
    });
  const freeWorking = annotated.filter((m) => m.free && !m.noTools);
  const freeNoTools = annotated.filter((m) => m.free && m.noTools);
  const paid = annotated.filter((m) => !m.free);
  const preferredIdx = freeWorking.findIndex((m) => m.id.toLowerCase() === OPENCODE_PREFERRED_FREE_MODEL);
  if (preferredIdx > 0) {
    const [preferred] = freeWorking.splice(preferredIdx, 1);
    freeWorking.unshift(preferred);
  }
  const ordered = [...freeWorking, ...freeNoTools, ...paid];
  const defaultFree = preferredOpencodeFreeModel(ordered);
  if (defaultFree) {
    for (const m of ordered) {
      if (m.id === defaultFree.id) m.usual = true;
      else delete m.usual;
    }
  }
  return ordered;
}

/** Resolves the model id passed to a maker's driver so display and run never disagree. Keeps any explicit saved choice. */
export function modelForRun(agent: AgentId, model: string | undefined, models: readonly ConnectionModel[]): string | undefined {
  if (model) return model;
  if (agent !== "opencode") return undefined;
  return preferredOpencodeFreeModel(models)?.id ?? models.find((m) => m.usual && m.id !== MAKERS_OWN)?.id;
}

/** The model id some makers list for their own choice. */
export const MAKERS_OWN = "default";

/** Canonical thinking level order from least to most, used for sorting and nearest-level matching. */
export const EFFORT_ORDER: readonly string[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

// Finds the model entry a seat points to, or the maker's usual model when no model id was picked.
function modelEntryFor(models: readonly ConnectionModel[], model?: string): ConnectionModel | undefined {
  return models.find((one) => (model ? one.id === model : one.usual || one.id === MAKERS_OWN));
}

/** The thinking levels a choice offers: those of the model, or of the maker's usual one when nobody picked one. */
export function effortsFor(models: readonly ConnectionModel[], model?: string): string[] {
  return modelEntryFor(models, model)?.efforts ?? [];
}

/** The real thinking level a model uses when no effort was saved, or undefined when unknown. */
export function defaultEffortFor(models: readonly ConnectionModel[], model?: string): string | undefined {
  const entry = modelEntryFor(models, model);
  return entry?.defaultEffort && entry.efforts.includes(entry.defaultEffort) ? entry.defaultEffort : undefined;
}

/**
 * Resolves the thinking level to pass to a maker's driver so display and run never disagree.
 * For Claude, an unset saved seat uses Anthropic's documented default from `models` explicitly.
 * For ChatGPT and Gemini, the maker itself runs at its reported `defaultEffort`, so an unset saved seat stays unset.
 */
export function effortForRun(
  agent: AgentId,
  model: string | undefined,
  effort: string | undefined,
  models: readonly ConnectionModel[],
): string | undefined {
  if (effort) return effort;
  return agent === "claude" ? defaultEffortFor(models, model) : undefined;
}

/**
 * Default thinking level for a Claude Code model when no `--effort` is passed, from Anthropic's official documentation:
 * https://code.claude.com/docs/en/model-config ("Adjust effort level", section 5 "The model's default effort"):
 *   - medium: Fable 5.2+, Opus 5.5+, Sonnet 5.5+, Haiku 5.5+
 *   - xhigh: Opus 4.7
 *   - high: other models in the effort levels table (Fable 5/5.1, Opus 4.6/4.8/5, Sonnet 4.6/5)
 * Returns undefined for models whose version is unknown or whose documented default is not in `efforts`.
 */
export function claudeDocumentedDefaultEffort(nameOrId: string, efforts: readonly string[]): string | undefined {
  if (efforts.length === 0) return undefined;
  const match = /\b(opus|sonnet|haiku|fable)[\s-]+(\d+)(?:[.-](\d{1,2}))?(?!\d)/i.exec(nameOrId);
  if (!match) return undefined;
  const family = match[1].toLowerCase();
  const major = Number(match[2]);
  const minor = match[3] ? Number(match[3]) : 0;
  const ver = major * 100 + minor;
  let level: string | undefined;
  if (family === "fable") level = ver >= 502 ? "medium" : ver >= 500 ? "high" : undefined;
  else if (family === "opus") level = ver >= 505 ? "medium" : ver === 407 ? "xhigh" : ver >= 406 ? "high" : undefined;
  else if (family === "sonnet") level = ver >= 505 ? "medium" : ver >= 406 ? "high" : undefined;
  else if (family === "haiku") level = ver >= 505 ? "medium" : undefined;
  return level && efforts.includes(level) ? level : undefined;
}

/** Picks the nearest level in `efforts` to `target`, preferring the higher level on a tie so switching never silently lowers effort. */
export function nearestEffort(efforts: readonly string[], target: string): string | undefined {
  if (efforts.length === 0) return undefined;
  if (efforts.includes(target)) return target;
  const want = EFFORT_ORDER.indexOf(target);
  if (want < 0) return efforts[Math.floor((efforts.length - 1) / 2)];
  let best = efforts[0];
  let bestDist = Infinity;
  let bestOrder = -1;
  for (const candidate of efforts) {
    const order = EFFORT_ORDER.indexOf(candidate);
    const dist = order < 0 ? Infinity : Math.abs(order - want);
    if (dist < bestDist || (dist === bestDist && order > bestOrder)) {
      best = candidate;
      bestDist = dist;
      bestOrder = order;
    }
  }
  return best;
}

/** Official token counts reported by a maker for one turn, job, or film. Omitted fields were not reported (never guessed). */
export interface TokenUsage {
  /** Input tokens read (including cached tokens when reported). */
  read?: number;
  /** Output tokens written (excluding separately reported thinking tokens). */
  written?: number;
  /** Thinking / reasoning tokens, only when the maker reports them separately. */
  thinking?: number;
  /** Total tokens reported by the maker (also used mid-turn when a maker reports only a total without a read/written split). */
  total?: number;
}

// Normalizes an optional token count to a finite non-negative integer, or undefined when absent/invalid.
function validTokens(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

/** True when at least one official token count is present and positive. */
export function hasTokenUsage(usage: TokenUsage | undefined): boolean {
  if (!usage) return false;
  return (
    (validTokens(usage.read) ?? 0) +
      (validTokens(usage.written) ?? 0) +
      (validTokens(usage.thinking) ?? 0) +
      (validTokens(usage.total) ?? 0) >
    0
  );
}

/** Sums two official TokenUsage snapshots field by field, never inventing a field neither side reported. */
export function addTokenUsage(a: TokenUsage | undefined, b: TokenUsage | undefined): TokenUsage | undefined {
  if (!a && !b) return undefined;
  const sum = (x: number | undefined, y: number | undefined): number | undefined => {
    const vx = validTokens(x);
    const vy = validTokens(y);
    if (vx === undefined && vy === undefined) return undefined;
    return (vx ?? 0) + (vy ?? 0);
  };
  const read = sum(a?.read, b?.read);
  const written = sum(a?.written, b?.written);
  const thinkingRaw = sum(a?.thinking, b?.thinking);
  const thinking = thinkingRaw !== undefined && thinkingRaw > 0 ? thinkingRaw : undefined;
  const total = sum(a?.total, b?.total);
  const out: TokenUsage = {
    ...(read !== undefined ? { read } : {}),
    ...(written !== undefined ? { written } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
    ...(total !== undefined ? { total } : {}),
  };
  return hasTokenUsage(out) ? out : undefined;
}

/** One allowance window officially reported by a maker (for example a 5-hour or weekly window). */
export interface AllowanceWindow {
  /** Percent of this window's allowance already used (0..100). */
  usedPercent: number;
  /** Percent remaining (0..100). */
  leftPercent: number;
  window: "hours" | "week";
  /** ISO timestamp when this window resets, when officially reported by the maker. */
  resetsAt?: string;
}

export interface ConnectionAllowance {
  /** Percent of the tightest window's allowance already used (0..100), when reported by the maker. */
  usedPercent?: number;
  leftPercent: number;
  window: "hours" | "week";
  /** ISO timestamp when the tightest window resets, when officially reported by the maker. */
  resetsAt?: string;
  /** All allowance windows officially reported by the maker (for example 5-hour and weekly). */
  windows?: AllowanceWindow[];
}

export interface AgentAlternative {
  id: AgentId;
  name: string;
  /** Optional specific model to switch to on that maker (for example an OpenCode free model). */
  model?: string;
  /** Optional button label shown instead of the generic "Use <maker> instead" wording. */
  label?: string;
}

export interface AgentDecision {
  agent?: AgentId;
  blocked?: {
    agent: AgentId;
    state: ConnectionState;
    message: string;
    alternatives: AgentAlternative[];
  };
}

export interface Connection {
  id: AgentId;
  name: string;
  state: ConnectionState;
  message?: string;
  refillsAt?: string;
  allowance?: ConnectionAllowance;
  checking?: true;
  signingIn?: boolean;
  /** False when the maker has no terminal-free sign-in flow (OpenCode). */
  signIn?: false;
  /** Whether the owner ticked this maker for Studio tasks. On first start only the first connected maker (or saved choice) is ticked. */
  enabled: boolean;
  /** Official install page opened by "Get it" when the program is not on this Mac. */
  installUrl: string;
  /** Present for Claude: open choice between plan login (default) and API key billing. Never holds a key. */
  authMode?: ClaudeAuthMode;
  models: ConnectionModel[];
  /** True when the maker's program also takes the exact name of a model that is not in its list, and says itself when it does not know it. */
  anyModel?: true;
  can: Job[];
  /** True when the maker has its own built-in image model for painted pictures (proven in a headless run). */
  paints: boolean;
  checkedAt: string;
}

/** Who answers next, and whether that maker can work now. */
export type SeatedMaker = Pick<Connection, "id" | "state" | "refillsAt" | "checking">;

/** Friendly maker names shown on the Connect screen and in status messages. */
export const CONNECTION_LABEL: Record<AgentId, string> = {
  claude: "Claude",
  codex: "ChatGPT",
  agy: "Gemini",
  opencode: "OpenCode",
};

/**
 * One short line a maker's card shows while it is new here and little tested (no real film change seen with it yet). To take it
 * out, remove the maker's entry; nothing else refers to it.
 */
const NEW_MAKER_NOTE: Partial<Record<AgentId, string>> = {
  opencode: "New here and little tested.",
};

/** A connected maker's card line, with the maker's "new and little tested" line after it when it has one. */
export function withNewMakerNote(id: AgentId, message: string): string {
  const note = NEW_MAKER_NOTE[id];
  return note ? `${message} ${note}` : message;
}

/** Official install page for each maker. */
export const INSTALL_URLS: Record<AgentId, string> = {
  claude: "https://docs.claude.com/en/docs/claude-code/setup",
  codex: "https://openai.com/codex/",
  agy: "https://antigravity.google/",
  opencode: "https://opencode.ai/docs/",
};

/** Every maker can perform all five film jobs through the aideos tools (including drawing SVG pictures in the film's style). */
export const AGENT_JOBS: Record<AgentId, Job[]> = {
  claude: ["orchestrator", "script", "pictures", "flow", "review"],
  codex: ["orchestrator", "script", "pictures", "flow", "review"],
  agy: ["orchestrator", "script", "pictures", "flow", "review"],
  opencode: ["orchestrator", "script", "pictures", "flow", "review"],
};

/** Makers proven in a headless run to generate painted pictures with their own built-in image model (Codex left false until proved). */
export const AGENT_PAINTS: Record<AgentId, boolean> = {
  claude: false,
  codex: false,
  agy: true,
  opencode: false,
};

/** Official command that opens the maker's own browser sign-in flow without a terminal. OpenCode needs a terminal (`opencode auth login`). */
export const SIGN_IN_COMMANDS: Partial<Record<AgentId, { cmd: string; args: readonly string[] }>> = {
  claude: { cmd: "claude", args: ["auth", "login"] },
  codex: { cmd: "codex", args: ["login"] },
  agy: { cmd: "agy", args: ["login"] },
};

/** Why a run ended. */
export type RunStop = "end_turn" | "cancelled" | "refusal" | "max_tokens" | "max_turn_requests" | "error" | "needs_sign_in" | "timeout";

/** How a run ended. */
export interface RunResult {
  taskId: string;
  ok: boolean;
  /** The process exit code; null when it never started or was stopped by a signal. */
  exitCode: number | null;
  /** The last lines the agent said or printed. */
  summary: string;
  /** Why the run ended, when the driver knows. */
  stop?: RunStop;
  /** What to do about a model or login failure, when the output shows one. */
  hint?: string;
  /** The saved conversation is gone. A fresh turn needs the previous messages. */
  sessionLost?: boolean;
  /** Ticked and connected makers that could take this task when the chosen/pinned one cannot. */
  alternatives?: AgentAlternative[];
  /** Official token usage reported by the maker for this run, when available. */
  usage?: TokenUsage;
  cancelled?: boolean;
  endedAt: string;
}

/** One line of what the agent did, from its real tool calls and its start and end. */
export interface RunActivity {
  seq: number;
  at: string;
  text: string;
}

/** What the Agent sheet shows. */
export interface RunnerStatus {
  installed: AgentId[];
  agent?: AgentId;
  agentLabel?: string;
  model?: string;
  effort?: string;
  /** Who answers in the film chat; also set when nobody was chosen and the chat's default is installed. */
  chatAgent?: AgentId;
  running?: { taskId: string; eventType: string; filmId: string; startedAt: string; agentLabel: string };
  queued: number;
  lastResult?: RunResult;
  activity: RunActivity[];
}
