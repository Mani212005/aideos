/**
 * File Description: The "Use AIDeos from Claude" settings part: shows live connection state for the local Studio Control MCP endpoint and provides a one-click Copy button for the single Claude Code setup line.
 * Inputs and outputs: GET /api/mcp/studio/status -> connection indicator and copyable command line.
 * Used by: editor/src/components/settings/StudioSettings.tsx.
 */

import { useCallback, useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { ControlMcpStatus } from "../../../../backend/mcp/controlAuth";
import { Button, Note, cn } from "../ui";

/** How often Settings refreshes whether an external app has connected. */
const REFRESH_MS = 3000;

/** Shows whether Claude is connected to this Studio and the one line to add it. */
export function ClaudeControlSection() {
  const [status, setStatus] = useState<ControlMcpStatus | null>(null);
  const [localOnly, setLocalOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/mcp/studio/status", { signal, cache: "no-store" });
      if (res.status === 403) {
        setLocalOnly(true);
        setStatus(null);
        setError(null);
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `Could not load status (${res.status}).`);
      }
      const data = (await res.json()) as ControlMcpStatus;
      setLocalOnly(false);
      setStatus(data);
      setError(null);
    } catch (cause) {
      if (signal?.aborted) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => {
      void load(controller.signal);
    }, REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [load]);

  const copyCommand = async () => {
    if (!status) return;
    try {
      await navigator.clipboard.writeText(status.command);
    } catch {
      const box = document.createElement("textarea");
      box.value = status.command;
      box.style.position = "fixed";
      box.style.opacity = "0";
      document.body.appendChild(box);
      box.select();
      document.execCommand("copy");
      document.body.removeChild(box);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  if (localOnly) {
    return (
      <p className="text-xs leading-relaxed text-ink-soft" data-testid="claude-control-local-only">
        Available only when Studio runs on your own Mac.
      </p>
    );
  }

  if (error) {
    return <Note tone="warn">{error}</Note>;
  }

  if (!status) {
    return <p className="text-xs text-ink-soft">Checking...</p>;
  }

  return (
    <div className="flex flex-col gap-2.5" data-testid="claude-control-section">
      <div className="flex items-center gap-2 text-xs" data-testid="claude-control-status">
        <span
          aria-hidden
          className={cn(
            "inline-block h-2 w-2 shrink-0 rounded-full",
            status.connected ? "bg-success" : "bg-ink-mute",
          )}
        />
        {status.connected ? (
          <span className="font-medium text-ink">
            Connected{status.clientName ? ` (${status.clientName})` : ""}
          </span>
        ) : (
          <span className="text-ink-soft">Not connected yet</span>
        )}
      </div>

      <div className="flex items-center gap-2 rounded border border-line bg-paper-2 px-3 py-2">
        <code
          data-testid="claude-control-command"
          className="min-w-0 flex-1 truncate font-mono text-xs text-ink select-all"
          title={status.command}
        >
          {status.command}
        </code>
        <Button
          size="xs"
          tone="default"
          onClick={() => void copyCommand()}
          data-testid="claude-control-copy"
          aria-label="Copy Claude setup command"
        >
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>

      <p className="text-xs leading-relaxed text-ink-soft">
        Paste this line in Terminal once to connect Claude Code. Works only on this Mac.
      </p>
    </div>
  );
}
