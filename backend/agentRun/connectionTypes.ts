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
  efforts: string[];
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
  can: Job[];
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

/** Official install page for each maker. */
export const INSTALL_URLS: Record<AgentId, string> = {
  claude: "https://docs.claude.com/en/docs/claude-code/setup",
  codex: "https://openai.com/codex/",
  agy: "https://antigravity.google/",
  opencode: "https://opencode.ai/docs/",
};

/** Which film jobs each agent can perform with its own tools. */
export const AGENT_JOBS: Record<AgentId, Job[]> = {
  claude: ["orchestrator", "script", "flow", "review"],
  codex: ["orchestrator", "script", "pictures", "flow", "review"],
  agy: ["orchestrator", "script", "pictures", "flow", "review"],
  opencode: ["orchestrator", "script", "flow", "review"],
};

/** Official command that opens the maker's own browser sign-in flow without a terminal. OpenCode needs a terminal (`opencode auth login`). */
export const SIGN_IN_COMMANDS: Partial<Record<AgentId, { cmd: string; args: readonly string[] }>> = {
  claude: { cmd: "claude", args: ["auth", "login"] },
  codex: { cmd: "codex", args: ["login"] },
  agy: { cmd: "agy", args: ["login"] },
};
