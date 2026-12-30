/**
 * File Description: The Agent sheet, opened from "What they did" in the Fish Tank: the task the agent is running with a Cancel, the last result and the live work. Who does the work is chosen in the Fish Tank (editor/src/components/team/FishTank.tsx).
 * Inputs and outputs: the agent status and the trace stream from the dev server -> a side sheet; a cancel is sent to /api/agent/cancel.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { LocalStudioGuide } from "./LocalStudioGuide";
import { Bot, Square, Trash2, X } from "lucide-react";
import { Button, Note, Spinner, cn } from "../ui";
import { cancelAgent } from "../../state/panelRequests";
import type { AgentStatusApi } from "../../state/useAgentStatus";
import type { TraceStep } from "../../../../backend/agentBridge/traceBus";

const STEP_WORD: Record<TraceStep["status"], string> = {
  pending: "Queued",
  running: "Running",
  done: "Done",
  corrected: "Fixed",
  failed: "Failed",
};

// Formats how long ago an ISO time was.
function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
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

export interface AgentSheetProps {
  agent: AgentStatusApi;
  open: boolean;
  onClose: () => void;
}

/** The Agent sheet: see what the agent does and did. */
export function AgentSheet({ agent, open, onClose }: AgentSheetProps) {
  const { status, refresh } = agent;
  const [busy, setBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const trace = useTrace(open);

  // Close on Escape and put the focus in the sheet when it opens.
  useEffect(() => {
    if (!open) return;
    sheetRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Stops the task the agent is running.
  const cancel = async () => {
    setBusy(true);
    setCancelError(null);
    try {
      await cancelAgent();
      await refresh();
    } catch (error) {
      setCancelError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const working = Boolean(status?.running);
  const remote = status && !status.local;
  const phaseWord = remote ? "Read-only" : working ? "Working" : status?.agent ? "Ready" : "None";
  const dot = remote ? "bg-ink-mute" : working ? "bg-info animate-pulse" : status?.agent ? "bg-success" : "bg-ink-mute";

  return (
    <>
      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end" data-testid="agent-sheet">
          <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 cursor-default bg-ink/20" />
          <aside ref={sheetRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Agent" className="relative flex h-full w-full max-w-[420px] flex-col border-l border-line bg-paper-2 text-ink outline-hidden">
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4" aria-hidden />
                <h2 className="font-sans text-sm font-semibold">Agent</h2>
                <span className="flex items-center gap-1.5 font-mono text-xs text-ink-soft">
                  <span className={cn("h-2 w-2 rounded-full", dot)} aria-hidden />
                  {phaseWord}
                </span>
              </div>
              <Button tone="ghost" size="sm" iconOnly onClick={onClose} title="Close" aria-label="Close sheet">
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
              {!status ? (
                <Note tone="danger">The studio server is out of reach.</Note>
              ) : !status.local ? (
                <Note tone="info">
                  <LocalStudioGuide purpose="use an agent" />
                </Note>
              ) : null}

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
                  {cancelError ? <p role="alert" className="font-sans text-xs text-danger-text">{cancelError}</p> : null}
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
                    <Button tone="ghost" size="xs" onClick={trace.clear} title="Clear" disabled={status?.local !== true}>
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
