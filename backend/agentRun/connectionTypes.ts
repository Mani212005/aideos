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
  /** The model the maker takes when nobody picks one. */
  usual?: true;
  /** A model the maker keeps for those who still want it, behind its current ones. */
  older?: true;
}

/** The model id some makers list for their own choice. */
export const MAKERS_OWN = "default";

/** The thinking levels a choice offers: those of the model, or of the maker's usual one when nobody picked one. */
export function effortsFor(models: ConnectionModel[], model?: string): string[] {
  return models.find((one) => (model ? one.id === model : one.usual || one.id === MAKERS_OWN))?.efforts ?? [];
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
