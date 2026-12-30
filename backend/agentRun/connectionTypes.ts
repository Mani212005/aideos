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

export interface ConnectionAllowance {
  leftPercent: number;
  window: "hours" | "week";
}

export interface AgentAlternative {
  id: AgentId;
  name: string;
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
