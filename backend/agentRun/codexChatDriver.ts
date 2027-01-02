/**
 * File Description: Drives one film chat turn over the local Codex app-server stdio protocol.
 * Inputs and outputs: A film endpoint, prompt and optional thread -> streamed events and a turn outcome.
 * Used by: backend/agentRun/runner.ts.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { agentEnvironment } from "./agents";
import { parseCodexRateLimits } from "./connectionProbes";
import { hasTokenUsage, type RunStop, type TokenUsage } from "./connectionTypes";
import type { AgentDriver, RunOutcome, RunTokens } from "./driver";
import { signalTree, tail, trackAgentStop } from "./processGroup";
import { isToolResultError } from "./toolResultError";

interface Item {
  id: string;
  type: string;
  server?: string;
  tool?: string;
  arguments?: Record<string, unknown>;
  result?: { content?: unknown; structuredContent?: unknown; isError?: boolean };
  error?: { message?: string };
  summary?: Array<string | { text?: string }>;
  content?: Array<string | { text?: string }>;
  status?: string;
  text?: string;
}

interface CodexTokenBreakdown {
  totalTokens?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
}

interface Packet {
  id?: number | string;
  method?: string;
  params?: {
    threadId?: string;
    turnId?: string;
    delta?: string;
    itemId?: string;
    summaryIndex?: number;
    item?: Item;
    turn?: { status: string; error?: { message: string } };
    rateLimits?: { primary?: RateWindow; secondary?: RateWindow };
    tokenUsage?: { total?: CodexTokenBreakdown; last?: CodexTokenBreakdown };
  };
  result?: {
    thread?: { id: string };
    turn?: { id: string };
    data?: { name: string; httpUrl?: string; runtimeStatus?: string; tools: Record<string, unknown> }[];
    nextCursor?: string;
  };
  error?: { message: string };
}

const TOOL_OUTPUT_KEEP = 2000;

interface RateWindow { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null }

// Finite non-negative integer from a breakdown field, or undefined.
function breakdownInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

/** Parses an official Codex `TokenUsageBreakdown` into TokenUsage (read, written, and thinking when reported). */
export function parseCodexTokenBreakdown(raw: CodexTokenBreakdown | undefined): TokenUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const input = breakdownInt(raw.inputTokens);
  const output = breakdownInt(raw.outputTokens);
  const reasoning = breakdownInt(raw.reasoningOutputTokens);
  const total = breakdownInt(raw.totalTokens);
  const thinking = reasoning !== undefined && reasoning > 0 ? reasoning : undefined;
  // OpenAI Responses API includes reasoning tokens inside outputTokens (total = input + output); separate them cleanly when included.
  const separateReasoning = total !== undefined && input !== undefined && output !== undefined && total > input + output;
  const written =
    output === undefined
      ? undefined
      : thinking !== undefined && !separateReasoning
        ? Math.max(0, output - thinking)
        : output;
  const out: TokenUsage = {
    ...(input !== undefined ? { read: input } : {}),
    ...(written !== undefined ? { written } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
    ...(total !== undefined ? { total } : {}),
  };
  return hasTokenUsage(out) ? out : undefined;
}

// Subtracts baseline thread totals from cumulative thread totals on a resumed Codex thread so earlier turns are never double-counted.
function subtractCodexBreakdown(total: CodexTokenBreakdown, base: CodexTokenBreakdown): CodexTokenBreakdown {
  const diff = (a: number | undefined, b: number | undefined): number | undefined => {
    const va = breakdownInt(a);
    if (va === undefined) return undefined;
    const vb = breakdownInt(b) ?? 0;
    return Math.max(0, va - vb);
  };
  return {
    totalTokens: diff(total.totalTokens, base.totalTokens),
    inputTokens: diff(total.inputTokens, base.inputTokens),
    cachedInputTokens: diff(total.cachedInputTokens, base.cachedInputTokens),
    cacheWriteInputTokens: diff(total.cacheWriteInputTokens, base.cacheWriteInputTokens),
    outputTokens: diff(total.outputTokens, base.outputTokens),
    reasoningOutputTokens: diff(total.reasoningOutputTokens, base.reasoningOutputTokens),
  };
}

// Extracts a short plain-text excerpt from a Codex mcpToolCall result or error.
function extractCodexToolOutput(item: Item): string | undefined {
  if (item.error?.message) return item.error.message.trim().slice(0, TOOL_OUTPUT_KEEP) || undefined;
  const content = item.result?.content;
  if (Array.isArray(content)) {
    const parts = content
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object" && typeof (entry as { text?: unknown }).text === "string") {
          return (entry as { text: string }).text;
        }
        return "";
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join("\n").trim().slice(0, TOOL_OUTPUT_KEEP) || undefined;
  }
  if (item.result?.structuredContent !== undefined) {
    try {
      return JSON.stringify(item.result.structuredContent).slice(0, TOOL_OUTPUT_KEEP) || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// Extracts joined text from a Codex reasoning item's summary or content array.
function extractReasoningEntries(entries: Array<string | { text?: string }> | undefined): string {
  if (!Array.isArray(entries)) return "";
  return entries
    .map((entry) => (typeof entry === "string" ? entry : entry?.text ?? ""))
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n");
}

// No command, file edit, external form or permission grant is needed by the film tools.
function refusal(method: string): object {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval": return { result: { decision: "decline" } };
    case "item/permissions/requestApproval": return { result: { permissions: {}, scope: "turn" } };
    case "mcpServer/elicitation/request": return { result: { action: "decline", content: null } };
    case "applyPatchApproval":
    case "execCommandApproval": return { result: { decision: "denied" } };
    default: return { error: { code: -32601, message: "Only this film's aideos tools are available." } };
  }
}

export const codexChatDriver: AgentDriver = {
  // Each process owns one turn. The maker keeps the thread between messages.
  async run(options, emit, signal) {
    if (signal.aborted) return { ok: false, stop: "cancelled", exitCode: null, output: "" };
    const session = options.conversation?.session;
    const servers = `mcp_servers={aideos={url=${JSON.stringify(options.mcpUrl)},required=true,default_tools_approval_mode="approve"}}`;
    const args = ["app-server", "-c", servers, "-c", 'web_search="disabled"',
      ...["shell_tool", "unified_exec", "apps", "plugins", "hooks", "multi_agent", "multi_agent_v2"].flatMap((name) => ["-c", `features.${name}=false`])];
    const child = spawn("codex", args, {
      cwd: options.scratch, env: agentEnvironment("codex", options.env), detached: process.platform !== "win32", windowsHide: true,
    });
    return new Promise<RunOutcome>((resolve) => {
      let threadId = "";
      let turnId = "";
      let output = "";
      let stderr = "";
      let refill = "";
      let turnUsage: TokenUsage | undefined;
      let resumedBaseline: CodexTokenBreakdown | null | undefined;
      let tokens: RunTokens | undefined;
      let stopping: RunStop | undefined;
      let outcome: RunOutcome | undefined;
      let interruptTimer: NodeJS.Timeout | undefined;
      let killTimer: NodeJS.Timeout | undefined;
      const streamed = new Set<string>();
      const streamedReasoning = new Set<string>();
      // The text of each agent message by id, in the order they began: the last one is the answer, the ones before are progress notes.
      const messages = new Map<string, string>();
      let lastMessage = "";
      const untrack = trackAgentStop(() => signalTree(child, "SIGKILL"));
      const lines = createInterface({ input: child.stdout });
      function send(packet: object): void {
        if (child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n");
      }
      // The kept answer is the last agent message, or all text when the maker sent none as a whole message.
      function answer(): string {
        const last = [...messages.values()].reverse().find((text) => text.trim());
        return last ?? output;
      }
      function finish(stop: RunStop, message = "", maker = false, sessionLost = false): void {
        if (outcome) return;
        clearTimeout(deadline);
        clearTimeout(idle);
        clearTimeout(interruptTimer);
        signal.removeEventListener("abort", cancel);
        outcome = { ok: stop === "end_turn", stop, exitCode: null, output: message || answer(),
          ...(sessionLost ? { sessionLost: true } : {}),
          ...(maker && message ? { errorText: message } : {}),
          ...(turnUsage ? { usage: turnUsage } : {}),
          ...(tokens ? { tokens } : {}) };
        child.stdin.end();
        signalTree(child, "SIGTERM");
        killTimer = setTimeout(() => signalTree(child, "SIGKILL"), Math.min(options.killGraceMs, 400));
      }
      function stop(reason: RunStop): void {
        if (stopping || outcome) return;
        stopping = reason;
        if (!turnId) return finish(reason);
        send({ id: 5, method: "turn/interrupt", params: { threadId, turnId } });
        interruptTimer = setTimeout(() => finish(reason), Math.min(1000, options.cancelWaitMs));
      }
      const cancel = () => stop("cancelled");
      const deadline = setTimeout(() => stop("timeout"), options.timeoutMs);
      const idle = setTimeout(() => stop("timeout"), options.idleTimeoutMs);
      signal.addEventListener("abort", cancel, { once: true });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr = tail(stderr + chunk, 4000); });
      child.stdin.on("error", () => finish(stopping ?? "error", "Codex closed its input."));
      child.on("error", (error) => finish("error", error.message));
      child.on("close", (exitCode) => {
        if (!outcome) finish(stopping ?? "error", stderr || "Codex exited before the turn finished.", !!stderr);
        clearTimeout(killTimer);
        untrack();
        resolve({ ...outcome!, exitCode });
      });
      function receive({ id, method, params, result, error }: Packet): void {
        if (outcome) return;
        idle.refresh();
        if (method && id !== undefined) {
          emit({ type: "blocked", title: method });
          return send({ id, ...refusal(method) });
        }
        if (stopping) {
          if (method === "turn/completed") finish(stopping);
          return;
        }
        if (error) {
          const lost = id === 2 && !!session && /no rollout found for thread id|invalid session id|thread not found/i.test(error.message);
          return finish("error", error.message + (refill ? " " + refill : ""), true, lost);
        }
        if (id === 1) {
          send({ method: "initialized", params: {} });
          return send({ id: 6, method: "mcpServerStatus/list", params: {} });
        }
        if (id === 6) {
          // Config tables merge with the user's own servers. Disable each other entry for this thread only.
          const config = Object.fromEntries((result?.data ?? []).filter(server => server.name !== "aideos")
            .map(server => [`mcp_servers.${server.name}.enabled`, false]));
          return send({ id: 2, method: session ? "thread/resume" : "thread/start", params: {
            config, threadId: session, cwd: options.scratch, model: options.model, sandbox: "read-only", approvalPolicy: "untrusted",
            developerInstructions: "Use only the supplied aideos tools for this film. Refuse shell, filesystem and unrelated requests.",
          } });
        }
        if (id === 2) {
          threadId = result?.thread?.id ?? "";
          if (!threadId || (session && session !== threadId)) return finish("error", "Codex did not open the requested thread.", false, !!session);
          emit({ type: "session", id: threadId });
          return send({ id: 3, method: "mcpServerStatus/list", params: { threadId } });
        }
        if (id === 3) {
          const servers = (result?.data ?? []).filter(server => server.runtimeStatus !== "disabled");
          const tools = Object.keys(servers[0]?.tools ?? {});
          if (result?.nextCursor || servers.length !== 1 || servers[0].name !== "aideos" ||
              (servers[0].httpUrl && servers[0].httpUrl !== options.mcpUrl) || !tools.length || tools.some((name) => !/^aideos_[a-z0-9_]+$/.test(name)))
            return finish("error", "Codex could not isolate this film's aideos tools.");
          return send({ id: 4, method: "turn/start", params: { threadId, model: options.model, effort: options.effort,
            input: [{ type: "text", text: options.prompt }] } });
        }
        if (id === 4) {
          turnId = result?.turn?.id ?? "";
          return;
        }
        if (method === "account/rateLimits/updated") {
          const parsed = parseCodexRateLimits(params?.rateLimits);
          if (parsed.allowance) emit({ type: "allowance", allowance: parsed.allowance });
          const windows = [params?.rateLimits?.primary, params?.rateLimits?.secondary];
          const reset = Math.max(...windows.map((w) => w && w.usedPercent >= 100 ? w.resetsAt ?? 0 : 0));
          refill = reset > 0 ? new Date(reset * 1000).toISOString() : "";
        }
        if (method === "thread/tokenUsage/updated" && params?.tokenUsage) {
          const u = params.tokenUsage.last ?? params.tokenUsage.total;
          if (u) {
            const parsed: RunTokens = {};
            if (typeof u.inputTokens === "number") parsed.inputTokens = u.inputTokens;
            if (typeof u.outputTokens === "number") parsed.outputTokens = u.outputTokens;
            if (typeof u.reasoningOutputTokens === "number") parsed.thinkingTokens = u.reasoningOutputTokens;
            if (typeof u.cachedInputTokens === "number") parsed.cachedTokens = u.cachedInputTokens;
            if (typeof u.totalTokens === "number") parsed.totalTokens = u.totalTokens;
            if (Object.keys(parsed).length > 0) {
              tokens = parsed;
              emit({ type: "tokens", tokens: parsed });
            }
          }
        }
        if (!params || params.threadId !== threadId || (turnId && params.turnId && params.turnId !== turnId)) return;
        if (method === "thread/tokenUsage/updated" && params.tokenUsage) {
          const { total, last } = params.tokenUsage;
          let turnBreakdown: CodexTokenBreakdown | undefined;
          if (total) {
            if (resumedBaseline === undefined) {
              // On a resumed thread, subtract earlier turns (`total - last`) once so this turn's totals are exact.
              resumedBaseline = session && last ? subtractCodexBreakdown(total, last) : null;
            }
            turnBreakdown = resumedBaseline ? subtractCodexBreakdown(total, resumedBaseline) : total;
          } else if (last) {
            turnBreakdown = last;
          }
          const parsed = parseCodexTokenBreakdown(turnBreakdown);
          if (parsed) {
            turnUsage = parsed;
            emit({ type: "usage", usage: parsed });
          }
          return;
        }
        const item = params.item;
        if (method === "item/reasoning/summaryTextDelta" && params.delta) {
          streamedReasoning.add(params.itemId ?? "");
          emit({ type: "thought", text: params.delta, kind: "summary" });
        } else if (method === "item/reasoning/summaryPartAdded" && (params.summaryIndex ?? 0) > 0) {
          streamedReasoning.add(params.itemId ?? "");
          emit({ type: "thought", text: "\n", kind: "summary" });
        } else if (method === "item/reasoning/textDelta" && params.delta) {
          streamedReasoning.add(params.itemId ?? "");
          emit({ type: "thought", text: params.delta, kind: "full" });
        } else if (method === "item/agentMessage/delta" && params.delta) {
          streamed.add(params.itemId ?? "");
          messages.set(params.itemId ?? "", (messages.get(params.itemId ?? "") ?? "") + params.delta);
          const text = lastMessage && lastMessage !== params.itemId ? "\n" + params.delta : params.delta;
          lastMessage = params.itemId ?? "";
          output += text;
          emit({ type: "text", text });
        } else if (item && (method === "item/started" || method === "item/completed")) {
          if (item.type === "reasoning" && method === "item/completed" && !streamedReasoning.has(item.id)) {
            const summaryText = extractReasoningEntries(item.summary);
            const fullText = extractReasoningEntries(item.content);
            if (summaryText) emit({ type: "thought", text: summaryText, kind: "summary" });
            else if (fullText) emit({ type: "thought", text: fullText, kind: "full" });
          } else if (item.type === "agentMessage" && method === "item/completed" && item.text) {
            // The completed message is the whole text, so it replaces what was gathered from its deltas.
            messages.set(item.id ?? "", item.text);
            if (!streamed.has(item.id)) {
              output += item.text;
              emit({ type: "text", text: item.text });
            }
          } else if (item.type === "mcpToolCall" && item.server === "aideos" && item.tool) {
            const toolOutput = method === "item/completed" ? extractCodexToolOutput(item) : undefined;
            const failed =
              method === "item/completed" &&
              (item.status !== "completed" || Boolean(item.error) || isToolResultError(toolOutput, item.result));
            emit({
              type: "tool",
              id: item.id,
              title: item.tool,
              input: item.arguments,
              status: method === "item/started" ? "in_progress" : failed ? "failed" : "completed",
              ...(toolOutput ? { output: toolOutput } : {}),
            });
          }
        } else if (method === "turn/completed") {
          if (params.turn?.status === "completed") return finish("end_turn");
          if (params.turn?.status === "interrupted") return finish("cancelled");
          const message = params.turn?.error?.message;
          finish("error", message ? message + (refill ? " " + refill : "") : "Codex did not complete this turn.", !!message);
        }
      }
      lines.on("line", (line) => {
        try { receive(JSON.parse(line)); } catch { finish("error", "Invalid reply from Codex."); }
      });
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "aideos", version: "0.1.0" } } });
    });
  },
};
