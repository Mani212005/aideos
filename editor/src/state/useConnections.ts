/**
 * File Description: The owner's makers as the Studio server sees them, kept fresh while the Connect screen is open: read when it opens, looked at again when the owner comes back to the page, and followed while a sign-in goes on.
 * Inputs and outputs: whether the screen is open, and what to do after a change -> the makers, what went wrong, whether this is the very first start, and the changes the owner can make.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentId, Connection } from "../components/team/contract";

/** How often a sign-in is looked at (ms): soon enough to feel like it happens by itself. */
const SIGN_IN_POLL_MS = 1_500;

/** What the server answers: all makers, one of them, or why not. */
interface Answer {
  connections?: Connection[];
  connection?: Connection;
  first?: true;
  error?: string;
}

export interface ConnectionsApi {
  /** Null until the first answer. */
  connections: Connection[] | null;
  problem: string | null;
  /** True until the owner has once said which makers aideos may use. */
  first: boolean;
  enable: (id: AgentId, enabled: boolean) => Promise<void>;
  payWith: (id: AgentId, authMode: "plan" | "key") => Promise<void>;
  signIn: (id: AgentId) => Promise<void>;
  stopSignIn: (id: AgentId) => Promise<void>;
  check: (id: AgentId) => Promise<void>;
  /** Saves the ticks as they stand, so the first start does not come again. */
  start: () => Promise<void>;
}

/** Reads and changes the makers. `local` is true once the page is known to be the owner's own Studio. */
export function useConnections(local: boolean, open: boolean, onChange: () => void): ConnectionsApi {
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [first, setFirst] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;

  // Sends one request and shows what the server knows after it.
  const ask = useCallback(async (path: string, method = "GET", body?: unknown): Promise<boolean> => {
    try {
      const res = await fetch(`/api/connections${path}`, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const answer = (await res.json().catch(() => null)) as Answer | null;
      if (!res.ok || !answer) throw new Error(answer?.error ?? `The Studio did not answer (${res.status}).`);
      const { connections: all, connection: one } = answer;
      if (all) {
        setConnections(all);
        // Once the first start is on screen it stays until its button, also when a tick was saved.
        setFirst((now) => now || answer.first === true);
      }
      if (one) setConnections((before) => before && before.map((old) => (old.id === one.id ? one : old)));
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(error instanceof TypeError ? "The Studio is not running." : error instanceof Error ? error.message : String(error));
      return false;
    }
  }, []);

  useEffect(() => {
    // Who does the work is known only after the server has looked at the makers.
    if (local) void ask("").then((read) => { if (read) changed.current(); });
  }, [local, open, ask]);

  // The owner may have installed or signed in somewhere else meanwhile.
  const ids = connections?.map(({ id }) => id).join(" ") ?? "";
  useEffect(() => {
    if (!open || !ids) return;
    const look = () => { for (const id of ids.split(" ")) void ask(`/${id}/check`, "POST"); };
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [open, ids, ask]);

  const signingIn = connections?.some((one) => one.signingIn) ?? false;
  useEffect(() => {
    if (!signingIn) return;
    const timer = window.setInterval(() => void ask(""), SIGN_IN_POLL_MS);
    return () => {
      window.clearInterval(timer);
      changed.current();
    };
  }, [signingIn, ask]);

  /** Changes one maker and lets the rest of the page know. */
  const change = async (id: AgentId, body: { enabled: boolean } | { authMode: "plan" | "key" }) => {
    if (await ask(`/${id}`, "PUT", body)) changed.current();
  };
  return {
    connections, problem, first,
    enable: (id, enabled) => change(id, { enabled }),
    payWith: (id, authMode) => change(id, { authMode }),
    signIn: async (id) => { await ask(`/${id}/sign-in`, "POST"); },
    stopSignIn: async (id) => { await ask(`/${id}/sign-in`, "DELETE"); },
    check: async (id) => { if (await ask(`/${id}/check`, "POST")) changed.current(); },
    start: async () => {
      for (const { id, enabled } of connections ?? []) await change(id, { enabled });
      setFirst(false);
    },
  };
}
