/**
 * File Description: Runs one chat message on Claude Code and reports what it does while it does it: its words as they come, each tool it uses, and the session id that lets the next message continue the same conversation. It uses the owner's own Claude sign-in, no built-in tools, none of the owner's personal hooks or instructions, and only the aideos tools of this film.
 * Inputs and outputs: a prompt, the studio MCP url, a folder that stays the same for the conversation and an optional session -> run events and one outcome whose output is the final answer.
 * Used by: backend/agentRun/runner.ts, backend/agentRun/agentRun.test.ts.
 */

import { StringDecoder } from "node:string_decoder";
import { agentCommand } from "./agents";
import { addTokenUsage, hasTokenUsage, type ConnectionAllowance, type TokenUsage } from "./connectionTypes";
import type { AgentDriver, RunEvent, RunOutcome, RunTokens } from "./driver";
import { execOnce } from "./oneShotDriver";
import { isToolResultError } from "./toolResultError";

/** The most of a tool's answer Claude reads at once (tokens): a film's design file is far larger than its default. */
const TOOL_ANSWER_TOKENS = "60000";
/** How long one aideos tool may take (ms): a design build of a long film runs for minutes. */
const TOOL_TIMEOUT_MS = String(10 * 60 * 1000);

interface ClaudeUsageRaw {
  input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  output_tokens?: unknown;
}

interface ClaudeRateLimitInfo {
  utilization?: unknown;
  resetsAt?: unknown;
  rateLimitType?: unknown;
}

/** One line of Claude's stream; only the fields read here are named. */
interface StreamLine {
  type?: string;
  subtype?: string;
  session_id?: string;
  is_error?: boolean;
  result?: string;
  usage?: ClaudeUsageRaw;
  rate_limit_info?: ClaudeRateLimitInfo;
  event?: {
    type?: string;
    delta?: { type?: string; text?: string; thinking?: string };
    message?: { id?: string; usage?: ClaudeUsageRaw };
    usage?: ClaudeUsageRaw;
  };
  message?: {
    id?: string;
    usage?: ClaudeUsageRaw;
    content?: Array<{
      type?: string;
      id?: string;
      name?: string;
      thinking?: string;
      input?: Record<string, unknown>;
      tool_use_id?: string;
      content?: unknown;
      is_error?: boolean;
    }>;
  };
}

const TOOL_OUTPUT_KEEP = 2000;

// Finite non-negative integer from an unknown JSON field, or undefined.
function validCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

/** Parses official Claude stream-json `usage` into TokenUsage (read + written; Claude CLI does not report thinking tokens separately). */
export function parseClaudeUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as ClaudeUsageRaw;
  const input = validCount(u.input_tokens);
  const cacheCreate = validCount(u.cache_creation_input_tokens);
  const cacheRead = validCount(u.cache_read_input_tokens);
  const read =
    input !== undefined || cacheCreate !== undefined || cacheRead !== undefined
      ? (input ?? 0) + (cacheCreate ?? 0) + (cacheRead ?? 0)
      : undefined;
  const written = validCount(u.output_tokens);
  const out: TokenUsage = {
    ...(read !== undefined ? { read } : {}),
    ...(written !== undefined ? { written } : {}),
  };
  return hasTokenUsage(out) ? out : undefined;
}

/** Parses an official Claude `rate_limit_event` payload into ConnectionAllowance when utilization is reported. */
export function parseClaudeRateLimit(info: unknown): ConnectionAllowance | undefined {
  if (!info || typeof info !== "object") return undefined;
  const rl = info as ClaudeRateLimitInfo;
  if (typeof rl.utilization !== "number" || !Number.isFinite(rl.utilization)) return undefined;
  const pct = rl.utilization <= 1 ? rl.utilization * 100 : rl.utilization;
  const usedPercent = Math.max(0, Math.min(100, Math.round(pct)));
  const leftPercent = 100 - usedPercent;
  const window: "hours" | "week" = /week|7d|seven_day/i.test(typeof rl.rateLimitType === "string" ? rl.rateLimitType : "") ? "week" : "hours";
  let resetsAt: string | undefined;
  if (typeof rl.resetsAt === "number" && Number.isFinite(rl.resetsAt) && rl.resetsAt > 0) {
    const ms = rl.resetsAt > 1e12 ? rl.resetsAt : rl.resetsAt * 1000;
    resetsAt = new Date(ms).toISOString();
  } else if (typeof rl.resetsAt === "string" && Number.isFinite(Date.parse(rl.resetsAt))) {
    resetsAt = new Date(rl.resetsAt).toISOString();
  }
  return {
    usedPercent,
    leftPercent,
    window,
    ...(resetsAt ? { resetsAt } : {}),
    windows: [{ usedPercent, leftPercent, window, ...(resetsAt ? { resetsAt } : {}) }],
  };
}

// Extracts a short plain-text excerpt from a Claude tool_result content field (string or content-block list).
function extractToolOutput(content: unknown): string | undefined {
  if (typeof content === "string") return content.trim().slice(0, TOOL_OUTPUT_KEEP) || undefined;
  if (Array.isArray(content)) {
    const parts = content
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string") {
          return (item as { text: string }).text;
        }
        return "";
      })
      .filter(Boolean);
    return parts.join("\n").trim().slice(0, TOOL_OUTPUT_KEEP) || undefined;
  }
  return undefined;
}

// Extracts reported token counts from Claude's result line when present.
function extractClaudeTokens(usage: ClaudeUsageRaw | undefined): RunTokens | undefined {
  if (!usage) return undefined;
  const tokens: RunTokens = {};
  const input = validCount(usage.input_tokens);
  const output = validCount(usage.output_tokens);
  const cached = validCount(usage.cache_read_input_tokens);
  if (input !== undefined) tokens.inputTokens = input;
  if (output !== undefined) tokens.outputTokens = output;
  if (cached !== undefined) tokens.cachedTokens = cached;
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

/** Drives Claude Code for the film chat. */
export const claudeChatDriver: AgentDriver = {
  // Starts or continues the conversation and turns Claude's stream into run events.
  async run(options, onEvent, signal): Promise<RunOutcome> {
    if (signal.aborted) return { ok: false, stop: "cancelled", exitCode: null, output: "" };
    const command = agentCommand("claude", options.prompt, { mcpUrl: options.mcpUrl, scratch: options.scratch, model: options.model, effort: options.effort });
    const session = options.conversation?.session;
    command.args.push("--output-format", "stream-json", "--verbose", "--include-partial-messages", "--setting-sources", "", "--disable-slash-commands", ...(session ? ["--resume", session] : []));
    command.env = { ...command.env, MAX_MCP_OUTPUT_TOKENS: TOOL_ANSWER_TOKENS, MCP_TOOL_TIMEOUT: TOOL_TIMEOUT_MS };

    let final: StreamLine | undefined;
    // What Claude prints beside its stream, such as why it cannot start.
    const plain: string[] = [];
    const titles = new Map<string, string>();
    // Per-message usage snapshots so streamed chunks of the same assistant message replace rather than double-count.
    const usageByMessage = new Map<string, TokenUsage>();
    let currentMessageId = "";
    let finalUsage: TokenUsage | undefined;
    let streamedThinking = false;
    const emitLiveUsage = (): void => {
      let sum: TokenUsage | undefined;
      for (const one of usageByMessage.values()) sum = addTokenUsage(sum, one);
      if (sum) {
        finalUsage = sum;
        onEvent({ type: "usage", usage: sum });
      }
    };
    const noteMessageUsage = (id: string, raw: ClaudeUsageRaw | undefined): void => {
      const parsed = parseClaudeUsage(raw);
      if (!parsed) return;
      const prev = usageByMessage.get(id);
      const merged: TokenUsage = {
        ...(parsed.read !== undefined ? { read: parsed.read } : prev?.read !== undefined ? { read: prev.read } : {}),
        ...(parsed.written !== undefined ? { written: parsed.written } : prev?.written !== undefined ? { written: prev.written } : {}),
      };
      usageByMessage.set(id, merged);
      emitLiveUsage();
    };
    // Reports what one line of the stream says; a line that is not JSON is not part of the stream.
    const read = (line: string): void => {
      let said: StreamLine;
      try {
        said = JSON.parse(line) as StreamLine;
      } catch {
        if (line.trim()) plain.push(line);
        return;
      }
      if (said.type === "system" && said.subtype === "init" && said.session_id) onEvent({ type: "session", id: said.session_id });
      else if (said.type === "rate_limit_event") {
        const allowance = parseClaudeRateLimit(said.rate_limit_info);
        if (allowance) onEvent({ type: "allowance", allowance });
      } else if (said.type === "stream_event" && said.event?.type === "message_start") {
        streamedThinking = false;
        onEvent({ type: "text", text: "\n\n" });
        currentMessageId = said.event.message?.id ?? `msg-${usageByMessage.size + 1}`;
        noteMessageUsage(currentMessageId, said.event.message?.usage);
      } else if (said.type === "stream_event" && said.event?.type === "message_delta") {
        if (currentMessageId) noteMessageUsage(currentMessageId, said.event.usage);
      } else if (said.type === "stream_event" && said.event?.delta?.type === "thinking_delta" && said.event.delta.thinking) {
        streamedThinking = true;
        onEvent({ type: "thought", text: said.event.delta.thinking, kind: "summary" });
      } else if (said.type === "stream_event" && said.event?.delta?.type === "text_delta") {
        onEvent({ type: "text", text: said.event.delta.text ?? "" });
      } else if (said.type === "result") {
        final = said;
        const authoritative = parseClaudeUsage(said.usage);
        if (authoritative) {
          finalUsage = authoritative;
          onEvent({ type: "usage", usage: authoritative });
        }
      } else {
        if (said.type === "assistant") {
          if (said.message?.usage) {
            const id = said.message.id ?? currentMessageId ?? `msg-${usageByMessage.size + 1}`;
            noteMessageUsage(id, said.message.usage);
          }
          if (!streamedThinking) {
            for (const block of said.message?.content ?? []) {
              if (block.type === "thinking" && block.thinking) onEvent({ type: "thought", text: block.thinking, kind: "summary" });
            }
          }
        }
        for (const event of toolEvents(said, titles)) onEvent(event);
      }
    };
    const decoder = new StringDecoder("utf8");
    let rest = "";
    const ran = await execOnce(options, command, signal, (chunk) => {
      const lines = (rest + decoder.write(chunk)).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) read(line);
    });
    if (rest) read(rest);

    const cancelled = signal.aborted;
    const ok = ran.code === 0 && final?.is_error !== true && !cancelled;
    // Without an answer only plain words count, never the lines of the stream. The last line of a run that took too long says so.
    const instead = [...plain, ran.timedOut ? ran.output.split("\n").pop() : ran.stderr.trim()].filter(Boolean).join("\n");
    const errorText = ok || cancelled ? undefined : final?.is_error ? (final.result ?? ran.stderr) : ran.stderr;
    const lost = session && errorText && /no conversation found/i.test(errorText);
    const tokens = extractClaudeTokens(final?.usage);
    return {
      ...(lost ? { sessionLost: true } : {}),
      ok,
      stop: cancelled ? "cancelled" : ran.timedOut ? "timeout" : ok ? "end_turn" : "error",
      exitCode: ran.code,
      output: final?.result ?? (ok ? "" : instead),
      ...(errorText ? { errorText } : {}),
      ...(finalUsage ? { usage: finalUsage } : {}),
      ...(tokens ? { tokens } : {}),
    };
  },
};

// The tool calls one stream line starts or ends.
function toolEvents(line: StreamLine, titles: Map<string, string>): RunEvent[] {
  return (line.message?.content ?? []).flatMap((block): RunEvent[] => {
    if (line.type === "assistant" && block.type === "tool_use" && block.id && block.name) {
      const title = block.name.replace(/^mcp__aideos__/, "");
      titles.set(block.id, title);
      return [{ type: "tool", id: block.id, title, status: "in_progress", input: block.input }];
    }
    const title = line.type === "user" && block.type === "tool_result" && block.tool_use_id ? titles.get(block.tool_use_id) : undefined;
    const output = title ? extractToolOutput(block.content) : undefined;
    const failed = Boolean(block.is_error) || isToolResultError(output, block.content);
    return title
      ? [{ type: "tool", id: block.tool_use_id!, title, status: failed ? "failed" : "completed", ...(output ? { output } : {}) }]
      : [];
  });
}
