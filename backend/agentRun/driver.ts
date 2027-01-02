/**
 * File Description: The seam between the studio's agent runner and the way one coding agent is driven. The runner owns the
 * queue, the scratch folder, the task states and the trace; a driver owns one agent process and what is said to it. The
 * drivers are the one-shot headless command (oneShotDriver.ts), the chat drivers for Claude and Codex (claudeChatDriver.ts,
 * codexChatDriver.ts) and the ACP driver (acpDriver.ts: Antigravity, OpenCode).
 * Inputs and outputs: a prompt, the studio MCP url, a scratch folder, an environment and an abort signal -> streamed run
 * events and one outcome.
 * Used by: backend/agentRun/runner.ts, backend/agentRun/oneShotDriver.ts, backend/agentRun/claudeChatDriver.ts, backend/agentRun/acpDriver.ts.
 */

import type { ClaudeAuthMode, ConnectionAllowance, ConnectionModel, RunStop, TokenUsage } from "./connectionTypes";
import type { RunAgent } from "./agents";

/** Token counts reported by a maker for a turn, when available. */
export interface RunTokens {
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  cachedTokens?: number;
  totalTokens?: number;
}

/** Something the agent did while it ran, in the terms the studio shows. */
export type RunEvent =
  | { type: "text"; text: string }
  /** Internal thinking or reasoning summary streamed by the maker's official interface. */
  | { type: "thought"; text: string; kind?: "summary" | "full" }
  | {
      type: "tool";
      id: string;
      title: string;
      status: "pending" | "in_progress" | "completed" | "failed";
      input?: Record<string, unknown>;
      /** Bounded excerpt of the tool's real answer or error when the call finishes. */
      output?: string;
    }
  | { type: "blocked"; title: string }
  | { type: "note"; text: string }
  | { type: "tokens"; tokens: RunTokens }
  /** The id the agent gives this conversation, so a later message can continue it. */
  | { type: "session"; id: string }
  /** Official cumulative token usage reported so far for this turn (replaces any earlier snapshot from the same turn). */
  | { type: "usage"; usage: TokenUsage }
  /** Live official allowance snapshot reported by the maker during this turn. */
  | { type: "allowance"; allowance: ConnectionAllowance };

/** How a run ended. */
export interface RunOutcome {
  ok: boolean;
  stop: RunStop;
  /** The process exit code; null when it never started or was stopped by a signal. */
  exitCode: number | null;
  /** What the agent said or printed last; the runner shows its last lines. */
  output: string;
  /** The maker's own error text (stderr or structured error reply), never the agent's prose or tool results. */
  errorText?: string;
  /** Structured provider error name from a JSON-RPC error's `data.errorName`, when present (for example `provider.free-limit`). */
  errorName?: string;
  /** What to do about it, when the driver knows (a sign-in command, a version to install). */
  hint?: string;
  /** The saved conversation is gone. A fresh turn needs the previous messages. */
  sessionLost?: boolean;
  /** The actual model id this run used (or attempted), when known from the agent session. */
  actualModel?: string;
  /** The live chat model list reported by the agent session, when available. */
  sessionModels?: ConnectionModel[];
  /** Official token usage reported by the maker for this turn, when available. */
  usage?: TokenUsage;
  /** Token usage reported by the maker for this run, when available. */
  tokens?: RunTokens;
}

/** What one run needs. */
export interface DriverRunOptions {
  agent: RunAgent;
  prompt: string;
  /** The studio's aideos MCP endpoint. */
  mcpUrl: string;
  /** An empty folder the run works in. */
  scratch: string;
  /** Called once the driver knows the run's real working/asset folder (e.g. an isolated --gemini-dir). */
  onWorkDir?: (dir: string) => void;
  model?: string;
  /** Thinking / reasoning effort level (checked against the probe's model.efforts); the agent's own default applies when omitted. */
  effort?: string;
  /** For Claude: whether to keep API key environment variables ("key") or strip them for plan login ("plan", default). */
  claudeAuthMode?: ClaudeAuthMode;
  /** Set for a chat message: the agent's own session to continue, when it has one. */
  conversation?: { session?: string };
  /** The environment the agent starts with (PATH decides which program runs). */
  env: NodeJS.ProcessEnv;
  /** Longest the whole run may take. */
  timeoutMs: number;
  /** How long a stopped agent has to exit after SIGTERM before it is killed. */
  killGraceMs: number;
  /** How long a cancelled run has to end by itself after the agent was asked to stop. */
  cancelWaitMs: number;
  /** Longest the agent may stay silent before it is treated as dead. */
  idleTimeoutMs: number;
}

/** One way of running a task on an agent. */
export interface AgentDriver {
  /** Runs one task to its end, reporting events as they happen. Stops the agent when the signal aborts. Never rejects. */
  run(options: DriverRunOptions, onEvent: (event: RunEvent) => void, signal: AbortSignal): Promise<RunOutcome>;
}
