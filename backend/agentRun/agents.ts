/**
 * File Description: The coding agents the studio can run for a task, and how to run each one-shot agent headless and confined
 * to the studio's aideos MCP tools: which of them are installed, the exact command line for one task, and a plain hint when a
 * run fails for a model or credential reason. Antigravity and OpenCode do not run as a command line: their launch rows are in launchTable.ts.
 * Inputs and outputs: agent id, task prompt, studio MCP url, scratch folder, optional model, PATH -> spawnable command lines,
 * filtered child environments, the installed agent list and failure hints.
 * Used by: backend/agentRun/runner.ts, backend/agentRun/oneShotDriver.ts, backend/agentRun/launchTable.ts,
 * backend/agentRun/acpDriver.ts, backend/server/routes/agent.ts, backend/agentRun/agentRun.test.ts.
 */

import { environment } from "../env";

import fs from "node:fs";
import path from "node:path";
import type { ClaudeAuthMode } from "./connectionTypes";

/** Agents the studio knows how to run headless. */
export const RUN_AGENTS = ["claude", "codex", "agy", "opencode"] as const;
export type RunAgent = (typeof RUN_AGENTS)[number];

/** Display names for the studio. */
export const RUN_AGENT_LABEL: Record<RunAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
  opencode: "OpenCode",
};

// These overrides can replace the local CLI's subscription login. Project and region selectors such as
// GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION are not credentials and pass through: a Workspace or Code Assist
// "Login with Google" needs them.
const CREDENTIAL_OVERRIDES: Record<RunAgent, readonly string[]> = {
  claude: [
    // Secret: switches Claude Code to Anthropic API key billing.
    "ANTHROPIC_API_KEY",
    // Secret: a bearer token that replaces the CLI login.
    "ANTHROPIC_AUTH_TOKEN",
    // Auth mode switch: moves Claude Code from the CLI login to Amazon Bedrock.
    "CLAUDE_CODE_USE_BEDROCK",
    // Auth mode switch: moves Claude Code from the CLI login to Google Vertex AI.
    "CLAUDE_CODE_USE_VERTEX",
    // Auth mode switch: moves Claude Code from the CLI login to Microsoft Foundry.
    "CLAUDE_CODE_USE_FOUNDRY",
  ],
  codex: ["OPENAI_API_KEY", "CODEX_API_KEY"],
  agy: [
    // Secret: switches Antigravity to Gemini API key auth.
    "GEMINI_API_KEY",
    // Secret: switches Antigravity to Google API key auth.
    "GOOGLE_API_KEY",
    // Secret: a service account key file that replaces the CLI login.
    "GOOGLE_APPLICATION_CREDENTIALS",
    // Auth mode switch: moves Antigravity from the CLI login to Vertex AI.
    "GOOGLE_GENAI_USE_VERTEXAI",
  ],
  opencode: [
    // Config: inline configuration that is merged over the permission file the studio writes for the run.
    "OPENCODE_CONFIG_CONTENT",
    // Config: inline configuration set by a command line wrapper, merged the same way.
    "OPENCODE_CLI_CONFIG_CONTENT",
    // Config: the older name for an inline permission override.
    "OPENCODE_PERMISSION",
    // Config: extra startup flags the program reads from its environment.
    "OPENCODE_FLAGS",
    // Secret: an OpenCode service key that replaces the owner's own sign-in.
    "OPENCODE_API_KEY",
    // Config: where the program takes its list of models from.
    "OPENCODE_MODELS_PATH",
    "OPENCODE_MODELS_URL",
  ],
};

/** Copies the child environment without the chosen agent's credential overrides (unless Claude API key mode is chosen). */
export function agentEnvironment(agent: RunAgent, env: NodeJS.ProcessEnv, options?: { claudeAuthMode?: ClaudeAuthMode }): NodeJS.ProcessEnv {
  if (agent === "claude" && options?.claudeAuthMode === "key") {
    return { ...env };
  }
  const blocked = CREDENTIAL_OVERRIDES[agent];
  return Object.fromEntries(Object.entries(env).filter(([name]) => !blocked.includes(name.toUpperCase())));
}

/** The agents run as one headless command (the rest are driven over ACP, see launchTable.ts). */
export type OneShotAgent = Exclude<RunAgent, "agy" | "opencode">;

/** True for a known agent id. */
export function isRunAgent(value: unknown): value is RunAgent {
  return typeof value === "string" && (RUN_AGENTS as readonly string[]).includes(value);
}

/** One process to start: the program, its arguments and the extra environment it needs. */
export interface AgentCommand {
  cmd: string;
  args: string[];
  env: Record<string, string>;
}

/** Options for one run. */
export interface AgentCommandOptions {
  /** The studio's aideos MCP endpoint, for example http://127.0.0.1:3001/api/mcp. */
  mcpUrl: string;
  /** An empty folder the run works in; per-run config files are written here. */
  scratch: string;
  /** provider/model or model id; the agent's own default applies when omitted. */
  model?: string;
  /** Thinking / reasoning effort level (passed as `--effort` for Claude and as `model_reasoning_effort` for Codex). */
  effort?: string;
}

// Writes a per-run config file the agent reads, readable only by this user.
function writeConfig(scratch: string, name: string, value: unknown): string {
  const file = path.join(scratch, name);
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  return file;
}

/** The command that runs one task through a one-shot agent, confined to the aideos MCP tools: no shell, no file edits, and an empty scratch folder as its working directory. */
export function agentCommand(agent: OneShotAgent, prompt: string, options: AgentCommandOptions): AgentCommand {
  const { mcpUrl, scratch, model, effort } = options;
  const modelArgs = model ? ["--model", model] : [];
  if (agent === "claude") {
    const config = writeConfig(scratch, "aideos-mcp.json", { mcpServers: { aideos: { type: "http", url: mcpUrl } } });
    const effortArgs = effort ? ["--effort", effort] : [];
    // No built-in tools at all, every aideos tool pre-approved, anything else refused.
    return {
      cmd: "claude",
      args: ["-p", prompt, "--mcp-config", config, "--strict-mcp-config", "--tools", "", "--allowedTools", "mcp__aideos", "--permission-mode", "dontAsk", ...modelArgs, ...effortArgs],
      env: {},
    };
  }
  return {
    cmd: "codex",
    args: ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-c", `mcp_servers.aideos.url=${JSON.stringify(mcpUrl)}`, ...(effort ? ["-c", `model_reasoning_effort=${JSON.stringify(effort)}`] : []), ...modelArgs, prompt],
    env: {},
  };
}

/** The agents whose program is on PATH, in the studio's display order. */
export function installedAgents(pathValue: string | undefined = environment.PATH): RunAgent[] {
  const dirs = (pathValue ?? "").split(path.delimiter).filter(Boolean);
  return RUN_AGENTS.filter((agent) =>
    dirs.some((dir) => {
      try {
        fs.accessSync(path.join(dir, agent), fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }),
  );
}

/** Shared limits apply to this attempt. The provider's retry delay varies between calls. */
export function openCodeLimitHint(agent: RunAgent, output: string, errorName?: string): string | null {
  if (agent !== "opencode" || (errorName !== "provider.free-limit" && !/free\s+usage\s+limit/i.test(output))) return null;
  return "OpenCode's free models are used up for now. OpenCode does not say when they open again. Use another maker or try later.";
}

/**
 * Explains a failed run in actionable terms, or null when its output shows no known cause.
 */
export function runFailureHint(agent: RunAgent, output: string, model: string | undefined): string | null {
  if (/insufficient (?:balance|funds|credits?)/i.test(output)) {
    return agent === "opencode"
      ? `This model${model ? ` (${model})` : ""} costs money and your OpenCode account has no money left. Use a free model, add credit there, or choose another maker.`
      : `Your ${RUN_AGENT_LABEL[agent]} account has no money left. Add credit there, or choose another maker.`;
  }
  const shared = openCodeLimitHint(agent, output);
  if (shared) return shared;
  if (/usage limit|rate ?limit|quota|\b429\b/i.test(output)) {
    return agent === "opencode"
      ? `${model ?? RUN_AGENT_LABEL[agent]} hit its rate limit right now. Try another free model, or choose another maker.`
      : `${RUN_AGENT_LABEL[agent]} hit its account's usage limit. Wait for it to reset, or choose another maker.`;
  }
  if (/not available in (?:your|this) (?:region|country|location)|unsupported (?:region|country|location)|country not supported|geo[- ]?block/i.test(output)) {
    return `${model ?? RUN_AGENT_LABEL[agent]} is not offered in your region. Try another free model, or choose another maker.`;
  }
  if (/overloaded|at capacity|too busy|temporarily unavailable|service unavailable|server is busy|\b503\b|\b529\b/i.test(output)) {
    return `${model ?? RUN_AGENT_LABEL[agent]} is busy right now. Try another free model, or choose another maker.`;
  }
  if (/unauthorized|invalid api key|authentication|not logged in|no model|model not found/i.test(output)) {
    return `this looks like a model or login problem with ${RUN_AGENT_LABEL[agent]}. Check that it is logged in, or choose another model.`;
  }
  return null;
}
