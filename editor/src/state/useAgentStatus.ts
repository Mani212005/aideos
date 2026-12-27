/**
 * File Description: Who does the agent work in this Studio: which coding agents are installed, which one is chosen, and what it is running now, read from the Studio server and kept fresh.
 * Inputs and outputs: how often to look -> the status (null while the server is out of reach), a refresh, and a request that changes it.
 * Used by: editor/src/App.tsx, editor/src/components/shell/AgentSheet.tsx, editor/src/components/chat/FilmChat.tsx.
 */

import { CONNECTION_LABEL } from "../../../backend/agentRun/connectionTypes";
import type { Seat } from "../components/team/SeatPicker";
import { useCallback, useEffect, useState } from "react";

type Agent = "claude" | "codex" | "agy" | "opencode";

/** What /api/agent reports. */
export interface AgentStatus {
  local: boolean;
  installed: Agent[];
  agent?: Agent;
  agentLabel?: string;
  model?: string;
  /** The chosen thinking level. */
  effort?: string;
  /** Who answers in the film chat; also set when nobody was chosen and Claude Code is installed. */
  chatAgent?: Agent;
  running?: { taskId: string; eventType: string; filmId: string; startedAt: string };
  queued: number;
  lastResult?: { taskId: string; ok: boolean; exitCode: number | null; summary: string; hint?: string; cancelled?: boolean; endedAt: string };
  activity: Array<{ seq: number; at: string; text: string }>;
}

/** Reads the status from /api/agent, or throws the server's error. */
async function readStatus(): Promise<AgentStatus> {
  const res = await fetch("/api/agent");
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
  return json as AgentStatus;
}

export interface AgentStatusApi {
  /** Null until the first answer, and while the Studio server is out of reach. */
  status: AgentStatus | null;
  refresh: () => Promise<void>;
  /** Gives the work to a maker, a model and a thinking level from the next message on; answers with why not. */
  choose: (seat: Seat) => Promise<string | null>;
}

/** Reads the agent status every 2 s while `watching` or while a task runs, else every 15 s. */
export function useAgentStatus(watching: boolean, onLocalChange: (local: boolean | null) => void): AgentStatusApi {
  const [status, setStatus] = useState<AgentStatus | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await readStatus();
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

  const choose = useCallback(async (seat: Seat): Promise<string | null> => {
    try {
      const res = await fetch("/api/agent", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(seat) });
      const answer = await res.json().catch(() => null);
      if (!res.ok || !answer) return answer?.error ?? `The Studio did not answer (${res.status}).`;
      setStatus(answer as AgentStatus);
      return null;
    } catch {
      return "The Studio is not running, so nothing was changed.";
    }
  }, []);
  return { status, refresh, choose };
}

/** Who answers in the chat, with the model and the thinking level; those belong to the maker they were chosen for. */
export function chatSeat(status: AgentStatus | null): Seat | null {
  if (!status?.chatAgent) return null;
  return { agent: status.chatAgent, ...(status.agent === status.chatAgent ? { model: status.model, effort: status.effort } : {}) };
}

/** The name of who answers in the chat, as the owner knows it: "Claude" rather than "Claude Code". */
export function agentName(status: AgentStatus | null): string {
  return status?.chatAgent ? CONNECTION_LABEL[status.chatAgent] : "Agent";
}
