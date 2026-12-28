/**
 * File Description: The owner's makers as the Studio server sees them, kept fresh while the Connect screen is open: read when it opens, looked at again when the owner comes back to the page, and followed while the server still looks or a sign-in goes on.
 * Inputs and outputs: whether the screen is open, and what to do after a change -> the makers, what went wrong, whether this is the very first start, and the changes the owner can make.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentId, Connection } from "../../../backend/agentRun/connectionTypes";
import { noAnswerSentence } from "./ask";

/** How often a maker that is looked at or signed in to is read (ms): soon enough to feel like it happens by itself. */
const BUSY_POLL_MS = 1_500;
/** How often the makers are read while the screen is open and nothing is going on (ms). */
const OPEN_POLL_MS = 3_000;

/** How long a look at a maker is good enough when the owner comes back to the page (ms). */
const LOOK_AGAIN_MS = 60_000;

/** What the server answers: all makers, one of them, or why not. */
interface Answer {
  connections?: Connection[];
  connection?: Connection;
  first?: true;
  error?: string;
}

interface ConnectionsApi {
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
  /** Saves the ticks as they stand, so the first start does not come again. It stays when they could not be saved. */
  start: () => Promise<void>;
  /** Reads what the server knows now. */
  refresh: () => void;
}

/** Reads and changes the makers. `local` is true once the page is known to be the owner's own Studio. */
export function useConnections(local: boolean, open: boolean, onChange: () => void): ConnectionsApi {
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [first, setFirst] = useState(false);
  const [problem, setProblem] = useState<{ text: string; reading: boolean } | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;

  // Sends one request and shows what the server knows after it.
  const ask = useCallback(async (path: string, method = "GET", body?: unknown): Promise<boolean> => {
    try {
      const res = await fetch(`/api/connections${path}`, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const answer = (await res.json().catch(() => null)) as Answer | null;
      if (!res.ok || !answer) throw new Error(noAnswerSentence(res.status, answer));
      const { connections: all, connection: one } = answer;
      if (all) {
        setConnections(all);
        // Once the first start is on screen it stays until its button, also when a tick was saved.
        setFirst((now) => now || answer.first === true);
      }
      if (one) setConnections((before) => before && before.map((old) => (old.id === one.id ? one : old)));
      // A read that works says nothing about a change that did not, so that sentence stays until the next change.
      setProblem((now) => (now && !now.reading && method === "GET" ? now : null));
      return true;
    } catch (error) {
      setProblem({ text: error instanceof TypeError ? "The Studio is not running." : error instanceof Error ? error.message : String(error), reading: method === "GET" });
      return false;
    }
  }, []);

  useEffect(() => {
    if (local) void ask("");
  }, [local, open, ask]);

  // The owner may have installed or signed in somewhere else meanwhile.
  const latest = useRef(connections);
  latest.current = connections;
  useEffect(() => {
    if (!open) return;
    // Each look starts a program, so only the ones that may have changed are looked at at once.
    const look = () => {
      for (const { id, state, checking, signingIn, checkedAt } of latest.current ?? []) {
        const awaited = signingIn || state === "sign_in_needed" || state === "not_installed";
        if (!checking && (awaited || Date.now() - Date.parse(checkedAt) > LOOK_AGAIN_MS)) void ask(`/${id}/check`, "POST");
      }
    };
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [open, ask]);

  const busy = connections?.some((one) => one.signingIn || one.checking) ?? false;
  const watched = open || first;
  useEffect(() => {
    if (!busy && !watched) return;
    const timer = window.setInterval(() => void ask(""), busy ? BUSY_POLL_MS : OPEN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy, watched, ask]);
  // Who signs in from here wants to use it, so it gets its tick; one that was signed in already does not.
  const wanted = useRef(new Set<AgentId>());
  useEffect(() => {
    for (const { id, state, checking, signingIn } of connections ?? []) {
      if (!wanted.current.has(id) || checking || signingIn || state !== "connected") continue;
      wanted.current.delete(id);
      void ask(`/${id}`, "PUT", { enabled: true });
    }
  }, [connections, ask]);
  // Another maker may do the work once one was connected or lost.
  const states = connections?.map(({ id, state, enabled, checking }) => `${id} ${state} ${enabled} ${checking ?? ""}`).join() ?? "";
  useEffect(() => {
    if (states) changed.current();
  }, [states]);

  const change = async (id: AgentId, body: { enabled: boolean } | { authMode: "plan" | "key" }) => {
    await ask(`/${id}`, "PUT", body);
  };
  const refresh = useCallback(() => void ask(""), [ask]);
  return {
    refresh,
    connections, problem: problem?.text ?? null, first,
    enable: (id, enabled) => change(id, { enabled }),
    payWith: (id, authMode) => change(id, { authMode }),
    signIn: async (id) => { wanted.current.add(id); await ask(`/${id}/sign-in`, "POST"); },
    stopSignIn: async (id) => { wanted.current.delete(id); await ask(`/${id}/sign-in`, "DELETE"); },
    check: async (id) => { await ask(`/${id}/check`, "POST"); },
    start: async () => {
      for (const { id, enabled } of connections ?? []) if (!(await ask(`/${id}`, "PUT", { enabled }))) return;
      setFirst(false);
    },
  };
}
