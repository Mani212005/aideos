/**
 * File Description: The Agent sheet. One header button shows who does the agent work (none, ready, working) and opens one sheet that picks the coding agent the studio runs for its tasks, shows the task it is running with a Cancel, the last result and the live work, and removes the agent. The studio starts the agent itself for each task (backend/agentRun/runner.ts), so there is nothing to pair, paste or keep alive.
 * Inputs and outputs: the agent status and the trace stream from the dev server -> a header button and a side sheet; the choice, removal and cancel are sent to /api/agent.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { LOCAL_STUDIO_COMMAND } from "../../state/studioAccess";
import { Bot, Square, Trash2, X } from "lucide-react";
import { Button, Input, Note, Spinner, cn } from "../ui";

type Agent = "claude" | "codex" | "agy" | "opencode";

const AGENTS: Array<{ id: Agent; label: string }> = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "agy", label: "Antigravity" },
  { id: "opencode", label: "OpenCode" },
];

/** What /api/agent reports. */
interface AgentStatus {
  local: boolean;
  installed: Agent[];
  agent?: Agent;
  agentLabel?: string;
  model?: string;
  running?: { taskId: string; eventType: string; filmId: string; startedAt: string };
  queued: number;
  lastResult?: { taskId: string; ok: boolean; exitCode: number | null; summary: string; hint?: string; cancelled?: boolean; endedAt: string };
  activity: Array<{ seq: number; at: string; text: string }>;
}

/** One step the agent or the pipeline reported on the trace stream. */
interface TraceStep {
  id: string;
  title: string;
  status: "pending" | "running" | "done" | "corrected" | "failed";
  source?: string;
  timestamp: string;
  error?: string;
}

const STEP_WORD: Record<TraceStep["status"], string> = {
  pending: "Queued",
  running: "Running",
  done: "Done",
  corrected: "Fixed",
  failed: "Failed",
};

// Formats how long ago an ISO time was.
function ago(iso?: string): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

// Sends one request to /api/agent and returns the new status, or throws the server's error.
async function agentRequest(method: "GET" | "PUT" | "DELETE", body?: unknown): Promise<AgentStatus> {
  const res = await fetch("/api/agent", {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
  return json as AgentStatus;
}

// A radio row of agents; agents that are not installed are shown but cannot be picked.
function AgentChoice({ value, installed, onChange }: { value: Agent | null; installed: Agent[]; onChange: (v: Agent) => void }) {
  return (
    <div role="radiogroup" aria-label="Agent" className="grid grid-cols-2 gap-1.5">
      {AGENTS.map((it) => {
        const present = installed.includes(it.id);
        return (
          <button
            key={it.id}
            type="button"
            role="radio"
            aria-checked={value === it.id}
            disabled={!present}
            title={present ? undefined : `${it.label} is not installed on this machine`}
            onClick={() => onChange(it.id)}
            className={cn(
              "flex min-h-9 flex-col justify-center rounded-lg border px-2.5 text-left font-sans text-xs font-semibold transition-colors disabled:cursor-not-allowed",
              value === it.id ? "border-select bg-select text-select-ink" : "border-line bg-paper-3 text-ink hover:bg-sunken disabled:hover:bg-paper-3",
              !present && "py-1 text-ink-mute",
            )}
          >
            {it.label}
            {present ? null : <span className="font-mono text-xs font-normal">not installed</span>}
          </button>
        );
      })}
    </div>
  );
}

// Reads the trace stream while `open` is true; the server replays the recent steps on connect.
function useTrace(open: boolean): { steps: TraceStep[]; clear: () => void } {
  const [steps, setSteps] = useState<TraceStep[]>([]);
  useEffect(() => {
    if (!open) return;
    let es: EventSource | null = null;
    let timer: number | undefined;
    let live = true;
    // Opens the stream and reopens it after a drop.
    const connect = () => {
      if (!live) return;
      es = new EventSource("/api/agent/trace");
      es.addEventListener("step", (event) => {
        try {
          const step = JSON.parse((event as MessageEvent<string>).data) as TraceStep;
          setSteps((prev) => (prev.some((s) => s.id === step.id) ? prev.map((s) => (s.id === step.id ? step : s)) : [step, ...prev]).slice(0, 40));
        } catch {
          // A step that does not parse is skipped.
        }
      });
      es.onerror = () => {
        es?.close();
        timer = window.setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      live = false;
      es?.close();
      window.clearTimeout(timer);
    };
  }, [open]);
  // Clears the list here and on the server.
  const clear = useCallback(() => {
    setSteps([]);
    void fetch("/api/agent/trace", { method: "DELETE" })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      })
      .catch((error) => console.warn("[Studio] Could not clear the server trace", error));
  }, []);
  return { steps, clear };
}

/** The header button and the Agent sheet. */
export function AgentSheet({ onLocalChange }: { onLocalChange: (local: boolean | null) => void }) {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<Agent | null>(null);
  const [model, setModel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sheetRef = useRef<HTMLElement>(null);
  const trace = useTrace(open);

  // Reads the agent status (null when the studio is out of reach).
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

  // Refresh every 2 s while the sheet is open or a task runs, else every 15 s for the header dot.
  const running = Boolean(status?.running);
  useEffect(() => {
    void refresh();
    const t = window.setInterval(() => void refresh(), open || running ? 2000 : 15000);
    return () => window.clearInterval(t);
  }, [refresh, open, running]);

  // Opens the sheet with the form set to the saved choice; later polls never overwrite what the owner is typing.
  const openSheet = () => {
    setPick(status?.agent ?? status?.installed[0] ?? null);
    setModel(status?.model ?? "");
    setError(null);
    setOpen(true);
  };

  // Close on Escape and put the focus in the sheet when it opens.
  useEffect(() => {
    if (!open) return;
    sheetRef.current?.focus();
    // Closes the sheet on Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Sends a change to the studio and shows the status it returns.
  const send = async (method: "PUT" | "DELETE", body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await agentRequest(method, body));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // Stops the task the agent is running.
  const cancel = async () => {
    setBusy(true);
    try {
      await fetch("/api/agent/cancel", { method: "POST" });
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const working = Boolean(status?.running);
  const remote = status && !status.local;
  const phaseWord = remote ? "Read-only" : working ? "Working" : status?.agent ? "Ready" : "None";
  const dot = remote ? "bg-ink-mute" : working ? "bg-info animate-pulse" : status?.agent ? "bg-success" : "bg-ink-mute";
  const changed = pick !== null && (pick !== status?.agent || model.trim() !== (status?.model ?? ""));

  return (
    <>
      <Button size="sm" onClick={openSheet} title={`Agent: ${status?.agentLabel ? `${status.agentLabel}, ` : ""}${phaseWord}`} aria-label="Agent" aria-expanded={open}>
        <span className={cn("h-2 w-2 rounded-full", dot)} aria-hidden />
        <span>Agent</span>
      </Button>

      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end" data-testid="agent-sheet">
          <button type="button" aria-label="Close" tabIndex={-1} onClick={() => setOpen(false)} className="absolute inset-0 cursor-default bg-ink/20" />
          <aside ref={sheetRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Agent" className="relative flex h-full w-full max-w-[420px] flex-col border-l border-line bg-paper-2 text-ink outline-none">
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4" aria-hidden />
                <h2 className="font-sans text-sm font-semibold">Agent</h2>
                <span className="flex items-center gap-1.5 font-mono text-xs text-ink-soft">
                  <span className={cn("h-2 w-2 rounded-full", dot)} aria-hidden />
                  {phaseWord}
                </span>
              </div>
              <Button tone="ghost" size="sm" iconOnly onClick={() => setOpen(false)} title="Close" aria-label="Close sheet">
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
              {!status ? (
                <Note tone="danger">The studio server is out of reach.</Note>
              ) : !status.local ? (
                <Note tone="info">
                  To use an agent, run this from the project root on your machine, then open the local URL it prints.
                  <code className="mt-1 block break-all font-mono">{LOCAL_STUDIO_COMMAND}</code>
                </Note>
              ) : (
                <section className="flex flex-col gap-3">
                  <p className="font-sans text-xs text-ink-soft">The studio starts this agent for each task. It works only through the aideos tools.</p>
                  {status.installed.length === 0 ? (
                    <Note tone="warn">No coding agent is installed on this machine. Install Claude Code, Codex, Antigravity or OpenCode, then reopen this sheet.</Note>
                  ) : null}
                  <AgentChoice value={pick} installed={status.installed} onChange={setPick} />
                  <label className="flex flex-col gap-1 font-sans text-xs font-semibold text-ink-soft">
                    Model
                    <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="The agent's default" aria-label="Model" className="h-8 text-xs" />
                  </label>
                  <div className="flex items-center gap-2">
                    <Button tone="primary" size="sm" onClick={() => void send("PUT", { agent: pick, model })} disabled={busy || !changed}>
                      {busy ? <Spinner /> : null}
                      {status.agent ? "Save" : "Use this agent"}
                    </Button>
                    {status.agent ? (
                      <Button size="sm" onClick={() => void send("DELETE")} disabled={busy}>
                        <Trash2 className="h-3.5 w-3.5" /> Remove
                      </Button>
                    ) : null}
                  </div>
                  {error ? <Note tone="danger">{error}</Note> : null}
                </section>
              )}

              {status?.running ? (
                <section className="flex flex-col gap-2">
                  <p className="flex items-center gap-2 font-mono text-xs text-ink">
                    <Spinner /> {status.running.eventType} for {status.running.filmId}, started {ago(status.running.startedAt)}
                    {status.queued ? `, ${status.queued} waiting` : ""}
                  </p>
                  <div>
                    <Button size="sm" onClick={() => void cancel()} disabled={busy || !status.local}>
                      <Square className="h-3.5 w-3.5" /> Cancel
                    </Button>
                  </div>
                </section>
              ) : null}

              {status?.lastResult ? (
                <section className="flex flex-col gap-1">
                  <h3 className="font-sans text-xs font-semibold text-ink-soft">
                    Last task: {status.lastResult.ok ? "Done" : status.lastResult.cancelled ? "Cancelled" : "Failed"} {ago(status.lastResult.endedAt)}
                  </h3>
                  {status.lastResult.hint ? <Note tone="warn">{status.lastResult.hint}</Note> : null}
                  <pre className="whitespace-pre-wrap rounded-lg border border-line bg-sunken p-2 font-mono text-xs text-ink">{status.lastResult.summary}</pre>
                </section>
              ) : null}

              <section className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <h3 className="font-sans text-xs font-semibold text-ink-soft">Work</h3>
                  {trace.steps.length > 0 ? (
                    <Button tone="ghost" size="xs" onClick={trace.clear} title="Clear">
                      <Trash2 className="h-3 w-3" /> Clear
                    </Button>
                  ) : null}
                </div>
                {status?.activity.slice(-5).map((a) => (
                  <p key={a.seq} className="font-mono text-xs text-ink-soft">
                    {new Date(a.at).toLocaleTimeString()} {a.text}
                  </p>
                ))}
                {trace.steps.length === 0 && !status?.activity.length ? <p className="font-sans text-xs text-ink-soft">No work yet.</p> : null}
                <ul className="flex flex-col gap-1">
                  {trace.steps.map((step) => (
                    <li key={step.id} className="flex flex-col gap-0.5 rounded-lg border border-line bg-paper-3 px-2.5 py-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate font-sans text-xs font-semibold">{step.title}</span>
                        <span className={cn("shrink-0 font-mono text-xs", step.status === "failed" ? "text-danger-text" : "text-ink-soft")}>{STEP_WORD[step.status]}</span>
                      </div>
                      {step.error ? <span className="font-mono text-xs text-danger-text">{step.error}</span> : null}
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          </aside>
        </div>
      ) : null}
    </>
  );
}
