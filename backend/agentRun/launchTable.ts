/**
 * File Description: The launch table of the agents the studio drives over the Agent Client Protocol (ACP): for each one the
 * program and arguments that start its ACP server, the oldest version the driver trusts, how it takes the aideos MCP entry and
 * what to tell the owner when it is signed out. Adding an ACP agent is adding a row. Antigravity is the first row; its quirks
 * (HTTP MCP accepted, session mode kept at "default", the stored sign-in loaded with `oauth-personal`, a login left to
 * `agy login`) are fields, not branches in the driver. OpenCode is the second: it reads its own sign-in, keeps its sessions for
 * a chat to resume, offers some models only inside its own app, and obeys a permission file the driver writes for each run.
 * Inputs and outputs: an agent id -> its launch row, or undefined when the agent is not driven over ACP.
 * Used by: backend/agentRun/runner.ts, backend/agentRun/acpDriver.ts.
 */

import type { RunAgent } from "./agents";

/** How one agent is started and spoken to over ACP. */
export interface AcpLaunch {
  /** The program that serves ACP on its standard input and output. */
  command: string;
  /** Arguments that start the ACP server confined by the agent's own sandbox. */
  args: readonly string[];
  /** The oldest agent version the driver trusts (older runtimes allowlist editors), as dotted numbers. */
  minVersion: string;
  /** True when the agent accepts an HTTP MCP entry in `session/new` even though it does not advertise HTTP support. */
  acceptsHttpMcpUnadvertised: boolean;
  /** Matches the name the agent gives the aideos MCP server it was handed: Antigravity uses "aideos", or "aideos_" and a hash when the owner already has a server of that name. Any other server never matches. */
  aideosServerName: RegExp;
  /** The ACP auth method that loads the owner's stored sign-in; sent only when the agent advertises it, and never a login. Left out for an agent that reads its own stored sign-in by itself. */
  authMethodId?: string;
  /** The one command the owner runs to sign in, shown when a run finds the agent signed out. */
  signInHint: string;
  /** True when the driver should pass an empty temp folder as `--gemini-dir` so global MCP servers never launch. */
  isolatedGeminiDir?: boolean;
  /** The session mode to run in; the driver switches a session that opened in another mode to it and never to a more permissive one. */
  sessionMode: string;
  /** Matches the line an agent ends a turn with when its account has run out (Antigravity says it as a normal answer): the maker's own sign and sentence at the start of the line, never a word somewhere in an answer. */
  quotaNotice?: RegExp;
  /** True when a chat message continues the agent's own session with `session/resume` (which replays nothing), and a session the agent no longer has starts the conversation anew. */
  resumesSession?: boolean;
  /** Matches the models the agent offers only inside its own app; a run that would use one is refused before anything is asked of it. */
  refusedModel?: RegExp;
  /**
   * What the agent obeys instead of the owner's own settings: a file the driver writes into an empty temp folder for each run, the
   * variable that names the file, and the variables that move the agent's config folder there, so the owner's global servers and
   * plugins never start. The agent's stored sign-in lives elsewhere and is left alone.
   */
  config?: { fileName: string; fileVariable: string; folderVariables: readonly string[]; content: unknown };
}

/** The ACP rows. An agent without a row runs through the one-shot driver. */
const ACP_LAUNCH: Partial<Record<RunAgent, AcpLaunch>> = {
  agy: {
    command: "agy",
    args: ["acp", "--sandbox"],
    minVersion: "1.5.1",
    acceptsHttpMcpUnadvertised: true,
    aideosServerName: /^aideos(_[0-9a-f]{8})?$/,
    authMethodId: "oauth-personal",
    signInHint: "agy login",
    isolatedGeminiDir: true,
    sessionMode: "default",
    // "\u26a0 Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 8m57s."
    quotaNotice: /^\u26a0\ufe0f?\s*Individual quota reached\./,
  },
  opencode: {
    command: "opencode",
    args: ["acp"],
    // The permission file below is OpenCode 2's format; 2.5.1 is the first version checked against it.
    minVersion: "2.5.1",
    acceptsHttpMcpUnadvertised: false,
    aideosServerName: /^aideos$/,
    signInHint: "opencode auth login",
    sessionMode: "build",
    resumesSession: true,
    // Its own free models (opencode/...) answer only inside its own app.
    refusedModel: /^opencode\//,
    config: {
      fileName: "opencode.json",
      fileVariable: "OPENCODE_CONFIG",
      folderVariables: ["OPENCODE_CONFIG_DIR", "XDG_CONFIG_HOME"],
      // OpenCode 2 allows everything it is not told to refuse, and the last matching rule wins: refuse every action, then allow the aideos tools.
      content: {
        permissions: [
          { action: "*", resource: "*", effect: "deny" },
          { action: "aideos_*", resource: "*", effect: "allow" },
        ],
      },
    },
  },
};

/** The ACP launch row of an agent, or undefined when it is not driven over ACP. */
export function acpLaunchFor(agent: RunAgent): AcpLaunch | undefined {
  return ACP_LAUNCH[agent];
}

/** True when the first dotted version is below the second; a version without numbers is unknown, not old, and never too old. */
export function isOlderThan(version: string, minimum: string): boolean {
  const parse = (value: string) => (/\d+(?:\.\d+)*/.exec(value)?.[0] ?? "").split(".").filter(Boolean).map(Number);
  const have = parse(version);
  const need = parse(minimum);
  if (have.length === 0) return false;
  for (let i = 0; i < Math.max(have.length, need.length); i++) {
    const a = have[i] ?? 0;
    const b = need[i] ?? 0;
    if (a !== b) return a < b;
  }
  return false;
}
