/**
 * File Description: Who does the agent work in this Studio: which coding agents are installed, which one is chosen, and what it is running now, read from the Studio server and kept fresh.
 * Inputs and outputs: how often to look -> the status (null while the server is out of reach), a refresh, and a request that changes it.
 * Used by: editor/src/App.tsx, editor/src/components/shell/AgentSheet.tsx, editor/src/state/useMakerAndWish.ts.
 */

import { CONNECTION_LABEL, type RunnerStatus } from "../../../backend/agentRun/connectionTypes";
import type { Seat } from "../../../backend/team/types";
import { useCallback, useEffect, useRef, useState } from "react";
import { NotRunningError, jsonInit, send } from "./ask";

/** What /api/agent reports: the runner's status and whether this Studio runs on the owner's own computer. */
export type AgentStatus = RunnerStatus & { local: boolean };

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
  // A background GET poll must never overwrite or outrank an in-flight or newer PUT /api/agent choice.
  const writeSeqRef = useRef(0);
  const writingRef = useRef(0);
  const readSeqRef = useRef(0);

  const refresh = useCallback(async () => {
    if (writingRef.current > 0) return;
    const seenWrite = writeSeqRef.current;
    const readTurn = ++readSeqRef.current;
    try {
      const next = await readStatus();
      if (writingRef.current > 0 || seenWrite !== writeSeqRef.current || readTurn !== readSeqRef.current) return;
      setStatus(next);
      onLocalChange(next.local === true);
    } catch {
      if (writingRef.current > 0 || seenWrite !== writeSeqRef.current || readTurn !== readSeqRef.current) return;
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
    const myWrite = ++writeSeqRef.current;
    writingRef.current += 1;
    try {
      const next = await send<AgentStatus>("/api/agent", jsonInit("PUT", seat));
      if (myWrite === writeSeqRef.current) setStatus(next);
      return null;
    } catch (error) {
      return error instanceof NotRunningError ? "The Studio is not running, so nothing was changed." : error instanceof Error ? error.message : String(error);
    } finally {
      writingRef.current -= 1;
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
