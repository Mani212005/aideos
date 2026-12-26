/**
 * File Description: Who does the agent work in this Studio: which coding agents are installed, which one is chosen, and what it is running now, read from the Studio server and kept fresh.
 * Inputs and outputs: how often to look -> the status (null while the server is out of reach), a refresh, and a request that changes it.
 * Used by: editor/src/App.tsx, editor/src/components/shell/AgentSheet.tsx, editor/src/components/chat/FilmChat.tsx.
 */

import { useCallback, useEffect, useState } from "react";

export type Agent = "claude" | "codex" | "agy" | "opencode";

/** What /api/agent reports. */
export interface AgentStatus {
  local: boolean;
  installed: Agent[];
  agent?: Agent;
  agentLabel?: string;
  model?: string;
  /** Who answers in the film chat; also set when nobody was chosen and Claude Code is installed. */
  chatAgent?: Agent;
  chatAgentLabel?: string;
  running?: { taskId: string; eventType: string; filmId: string; startedAt: string };
  queued: number;
  lastResult?: { taskId: string; ok: boolean; exitCode: number | null; summary: string; hint?: string; cancelled?: boolean; endedAt: string };
  activity: Array<{ seq: number; at: string; text: string }>;
}

/** Sends one request to /api/agent and returns the new status, or throws the server's error. */
async function agentRequest(method: "GET" | "PUT" | "DELETE", body?: unknown): Promise<AgentStatus> {
  const res = await fetch("/api/agent", {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
  return json as AgentStatus;
}

export interface AgentStatusApi {
  /** Null until the first answer, and while the Studio server is out of reach. */
  status: AgentStatus | null;
  refresh: () => Promise<void>;
  /** Chooses or removes the agent; throws the server's reason when it refuses. */
  change: (method: "PUT" | "DELETE", body?: unknown) => Promise<void>;
}

/** Reads the agent status every 2 s while `watching` or while a task runs, else every 15 s. */
export function useAgentStatus(watching: boolean, onLocalChange: (local: boolean | null) => void): AgentStatusApi {
  const [status, setStatus] = useState<AgentStatus | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await agentRequest("GET");
      setStatus(next);
      onLocalChange(next.local === true);
    } catch {
      setStatus(null);
      onLocalChange(null);
    }
  }, [onLocalChange]);

  const running = Boolean(status?.running);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), watching || running ? 2000 : 15000);
    return () => window.clearInterval(timer);
  }, [refresh, watching, running]);

  const change = useCallback(async (method: "PUT" | "DELETE", body?: unknown) => setStatus(await agentRequest(method, body)), []);
  return { status, refresh, change };
}

/** The name of who answers in the chat, as the owner knows it: "Claude" rather than "Claude Code". */
export function agentName(status: AgentStatus | null): string {
  return status?.chatAgent === "claude" ? "Claude" : (status?.chatAgentLabel ?? "Agent");
}
