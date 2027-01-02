/**
 * File Description: Detects when a completed tool call actually returned an error payload (such as an MCP validation error inside OpenCode's Code Mode wrapper or a structured JSON error body) without matching the word "error" in ordinary answers.
 * Inputs and outputs: extracted tool result text and optional raw structured payload -> boolean indicating whether the command failed.
 * Used by: backend/agentRun/acpDriver.ts, backend/agentRun/claudeChatDriver.ts, backend/agentRun/codexChatDriver.ts, backend/agentBridge/liveActivity.ts.
 */

// Anchored error prefixes thrown by MCP tools or JS wrappers (never matches the word "error" in ordinary prose).
const THROWN_ERROR_PREFIX_RE = /^(?:(?:[A-Z][A-Za-z0-9]*)?Error:\s|MCP error(?:\s+-?\d+)?:\s)/;

// Checks structured object shapes returned by MCP/tool wrappers for explicit error markers.
function hasStructuredError(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.isError === true || record.is_error === true) return true;
  if (record.ok === false) return true;
  if (record.status === "failed" || record.status === "error") return true;
  if (typeof record.error === "string" && record.error.trim().length > 0) return true;
  if (record.error && typeof record.error === "object") return true;
  return false;
}

/** Returns true when a tool result represents a failed command rather than an ordinary answer. */
export function isToolResultError(output: string | undefined, raw?: unknown): boolean {
  if (hasStructuredError(raw)) return true;
  if (!output) return false;
  const trimmed = output.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (hasStructuredError(parsed)) return true;
    } catch {
      // Not valid JSON; fall through to thrown-prefix check.
    }
  }
  return THROWN_ERROR_PREFIX_RE.test(trimmed);
}
