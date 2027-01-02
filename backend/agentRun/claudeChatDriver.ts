/**
 * File Description: Runs one chat message on Claude Code and reports what it does while it does it: its words as they come, each tool it uses, and the session id that lets the next message continue the same conversation. It uses the owner's own Claude sign-in, no built-in tools, none of the owner's personal hooks or instructions, and only the aideos tools of this film.
 * Inputs and outputs: a prompt, the studio MCP url, a folder that stays the same for the conversation and an optional session -> run events and one outcome whose output is the final answer.
 * Used by: backend/agentRun/runner.ts, backend/agentRun/agentRun.test.ts.
 */

import { StringDecoder } from "node:string_decoder";
import { agentCommand } from "./agents";
import type { AgentDriver, RunEvent, RunOutcome, RunTokens } from "./driver";
import { execOnce } from "./oneShotDriver";
import { isToolResultError } from "./toolResultError";

/** The most of a tool's answer Claude reads at once (tokens): a film's design file is far larger than its default. */
const TOOL_ANSWER_TOKENS = "60000";
/** How long one aideos tool may take (ms): a design build of a long film runs for minutes. */
const TOOL_TIMEOUT_MS = String(10 * 60 * 1000);

/** One line of Claude's stream; only the fields read here are named. */
interface StreamLine {
  type?: string;
  subtype?: string;
  session_id?: string;
  is_error?: boolean;
  result?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
  };
  event?: { type?: string; delta?: { type?: string; text?: string; thinking?: string } };
  message?: {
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
function extractClaudeTokens(usage: StreamLine["usage"]): RunTokens | undefined {
  if (!usage) return undefined;
  const tokens: RunTokens = {};
  if (typeof usage.input_tokens === "number") tokens.inputTokens = usage.input_tokens;
  if (typeof usage.output_tokens === "number") tokens.outputTokens = usage.output_tokens;
  if (typeof usage.cache_read_input_tokens === "number") tokens.cachedTokens = usage.cache_read_input_tokens;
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
    let streamedThinking = false;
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
      else if (said.type === "stream_event" && said.event?.type === "message_start") {
        streamedThinking = false;
        onEvent({ type: "text", text: "\n\n" });
      } else if (said.type === "stream_event" && said.event?.delta?.type === "thinking_delta" && said.event.delta.thinking) {
        streamedThinking = true;
        onEvent({ type: "thought", text: said.event.delta.thinking, kind: "summary" });
      } else if (said.type === "stream_event" && said.event?.delta?.type === "text_delta") onEvent({ type: "text", text: said.event.delta.text ?? "" });
      else if (said.type === "result") final = said;
      else {
        if (said.type === "assistant" && !streamedThinking) {
          for (const block of said.message?.content ?? []) {
            if (block.type === "thinking" && block.thinking) onEvent({ type: "thought", text: block.thinking, kind: "summary" });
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
