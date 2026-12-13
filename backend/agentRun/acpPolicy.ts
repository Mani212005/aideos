/**
 * File Description: The approval policy for a studio-run ACP agent. The agent may ask permission for a tool mid-run; the policy
 * allows exactly the studio's own aideos MCP tools (one time, never "always") and refuses everything else (shell commands,
 * file edits, other MCP servers, web fetches), and says what it refused so the owner sees it. The studio never asks the owner
 * mid-run and never turns on an agent's "approve everything" mode.
 * Inputs and outputs: an ACP permission request and the launch row's aideos server name pattern -> the ACP permission answer
 * and the title of what was refused, if anything.
 * Used by: backend/agentRun/acpDriver.ts.
 */

import type { PermissionOption, RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk";

/** What the policy decided for one permission request. */
export interface PermissionDecision {
  /** The answer to send back to the agent. */
  response: RequestPermissionResponse;
  /** True when the request was for an aideos tool and the answer allows it. */
  allowed: boolean;
  /** What the agent asked to do, in the agent's own words, for the studio to show when it was refused. */
  title: string;
}

// Reads a string property of an unknown value, or "" when it is missing.
function text(value: unknown, key: string): string {
  const field = value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
  return typeof field === "string" ? field : "";
}

/**
 * True when the request is a call of one of the studio's own aideos tools: an MCP tool call whose server is the aideos entry
 * this run handed over in `session/new` (the agent may add a suffix to the name, which the launch row's pattern allows for)
 * and whose tool name is an aideos tool. Any other server, however similarly named, does not match.
 */
export function isAideosToolRequest(request: RequestPermissionRequest, serverName: RegExp): boolean {
  const call = request.toolCall as { name?: string | null; rawInput?: unknown };
  if (call.name !== "call_mcp_tool") return false;
  return serverName.test(text(call.rawInput, "ServerName")) && /^aideos_[a-z0-9_]+$/.test(text(call.rawInput, "ToolName"));
}

// Picks the option of a kind, never by id: agents name their option ids freely.
function optionOfKind(options: readonly PermissionOption[], kind: PermissionOption["kind"]): PermissionOption | undefined {
  return options.find((option) => option.kind === kind);
}

/** Decides one permission request: allow once for an aideos tool, refuse once for anything else, cancel when no fitting option exists. */
export function decidePermission(request: RequestPermissionRequest, serverName: RegExp): PermissionDecision {
  const title = (request.toolCall.title ?? "").trim() || (request.toolCall.name ?? "").trim() || "an action";
  const aideos = isAideosToolRequest(request, serverName);
  const option = optionOfKind(request.options ?? [], aideos ? "allow_once" : "reject_once");
  if (!option) return { response: { outcome: { outcome: "cancelled" } }, allowed: false, title };
  return { response: { outcome: { outcome: "selected", optionId: option.optionId } }, allowed: aideos, title };
}
