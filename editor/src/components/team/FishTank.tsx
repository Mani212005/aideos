/**
 * File Description: The ONE Fish Tank window for Studio: shows the team or one agent, lets the owner edit any fish's maker, model and thinking depth, and manages subscriptions, sign-in and first start inside the exact same fixed-size frame.
 * Inputs and outputs: open step, mode, team/solo seats, connections and mutation callbacks -> fixed-size modal dialog with focus trapping, keyboard navigation and zero layout shift between steps.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, X } from "lucide-react";
import type { Connection, Job } from "../../../../backend/agentRun/connectionTypes";
import { JOBS, type Seat, type Team } from "../../../../backend/team/types";
import { Button, cn } from "../ui";
import { FishEditor } from "./FishEditor";
import { FishTankGrid } from "./FishTankGrid";
import { MakersGrid, type MakerActions } from "./MakersGrid";
import type { Who } from "./TeamButton";
import { attentionSummary } from "./teamModels";
import "./fishTank.css";

/** Which step the Fish Tank window opens on. */
export type FishTankStep = "team" | "makers";

export interface FishTankProps {
  /** Which step to show when opened ("team" or "makers"). */
  initialStep: FishTankStep;
  /** True on a new owner's very first start before any ticks were saved. */
  first?: boolean;
  /** Current mode ("team" or "alone") for the surface that opened the window. */
  mode: Who;
  /** False when the current surface locks mode to One agent (for example comments waiting in chat). */
  canSwitchMode?: boolean;
  onMode: (next: Who) => void;
  team: Team | null;
  soloSeat: Seat | null;
  /** Null until the first /api/connections reply arrives. */
  connections: Connection[] | null;
  /** Connection-level error from useConnections, if any. */
  connectionProblem?: string | null;
  onTeamSeat: (job: Job, seat: Seat) => Promise<string | null>;
  onSoloSeat: (seat: Seat) => Promise<string | null>;
  makerActions: MakerActions;
  /** Saves first-start ticks and closes. */
  onFirstStart?: () => Promise<void>;
  /** Dismisses first-start without choosing ("Later"). */
  onLater?: () => void;
  /** Opens "What they did" (AgentSheet). */
  onActivity: () => void;
  onClose: () => void;
}

type InternalStep = "team" | "fish" | "makers";

/** The unified Fish Tank window for makers, models, thinking depth and subscriptions. */
export function FishTank({
  initialStep,
  first = false,
  mode,
  canSwitchMode = true,
  onMode,
  team,
  soloSeat,
  connections,
  connectionProblem = null,
  onTeamSeat,
  onSoloSeat,
  makerActions,
  onFirstStart,
  onLater,
  onActivity,
  onClose,
}: FishTankProps) {
  const [step, setStep] = useState<InternalStep>(first ? "makers" : initialStep);
  const [editingJob, setEditingJob] = useState<Job>("orchestrator");
  const [originRect, setOriginRect] = useState<DOMRect | null>(null);
  const [seatProblem, setSeatProblem] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const focusRafRef = useRef<number | null>(null);

  const solo = mode === "alone";
  const activeSeats: Seat[] = solo
    ? soloSeat
      ? [soloSeat]
      : team
        ? [team.orchestrator]
        : []
    : team
      ? JOBS.map((job) => team[job])
      : [];

  const attention = attentionSummary(connections, activeSeats, solo);
  const readyConnections = (connections ?? []).filter((c) => !c.checking && c.enabled && c.state === "connected");

  // Move focus into the dialog on mount and return it to the trigger button on unmount.
  useEffect(() => {
    const before = document.activeElement;
    const fallbackContainer = before?.closest<HTMLElement>('[tabindex="-1"]');
    (dialogRef.current?.querySelector<HTMLElement>("[data-first]") ?? dialogRef.current)?.focus({ preventScroll: true });
    return () => {
      if (!(before instanceof HTMLElement)) return;
      if (before.isConnected) before.focus();
      if (document.activeElement !== before) fallbackContainer?.focus({ preventScroll: true });
    };
  }, []);

  // Keep focus inside the dialog when switching steps, without stealing focus from an already-focused input.
  const focusSoon = useCallback((selector: string) => {
    if (focusRafRef.current !== null) cancelAnimationFrame(focusRafRef.current);
    focusRafRef.current = requestAnimationFrame(() => {
      focusRafRef.current = null;
      if (dialogRef.current?.contains(document.activeElement) && document.activeElement?.matches("input, textarea, select")) return;
      (dialogRef.current?.querySelector<HTMLElement>(selector) ?? dialogRef.current)?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => () => {
    if (focusRafRef.current !== null) cancelAnimationFrame(focusRafRef.current);
  }, []);

  const goBackToTeam = useCallback((focusJob?: Job) => {
    setSeatProblem(null);
    setStep("team");
    if (focusJob) focusSoon(`[data-fish-job="${focusJob}"]`);
    else focusSoon("[data-first]");
  }, [focusSoon]);

  // Also handle Escape on window in case focus dropped to body (for example after a stepper button became disabled).
  useEffect(() => {
    if (first) return;
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (dialogRef.current?.contains(event.target as Node)) return;
      event.preventDefault();
      if (step === "fish") goBackToTeam(editingJob);
      else if (step === "makers") goBackToTeam();
      else onClose();
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [first, step, editingJob, onClose, goBackToTeam]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      if (first) return;
      event.preventDefault();
      if (step === "fish") goBackToTeam(editingJob);
      else if (step === "makers") goBackToTeam();
      else onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ),
    ];
    if (focusable.length === 0) return;
    const firstEl = focusable[0];
    const lastEl = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === firstEl || document.activeElement === event.currentTarget)) {
      event.preventDefault();
      lastEl.focus();
    } else if (!event.shiftKey && document.activeElement === lastEl) {
      event.preventDefault();
      firstEl.focus();
    }
  };

  const saveSeat = async (next: Seat): Promise<boolean> => {
    setSeatProblem(null);
    const refusal = solo ? await onSoloSeat(next) : await onTeamSeat(editingJob, next);
    setSeatProblem(refusal);
    return refusal === null;
  };

  const editedSeat: Seat = solo
    ? (soloSeat ?? team?.orchestrator ?? { agent: "claude" })
    : (team?.[editingJob] ?? { agent: "claude" });

  const shownProblem = seatProblem ?? connectionProblem;
  const dialogLabel = first
    ? "Who makes your films with you?"
    : step === "makers"
      ? "Subscriptions"
      : step === "fish"
        ? `Choose model for ${solo ? "All jobs" : editingJob}`
        : "Fish tank";

  return (
    <div className={cn("ft-layer", first && "ft-layer-first")} data-testid="fish-tank">
      {!first ? (
        <button
          type="button"
          aria-label="Close"
          tabIndex={-1}
          onClick={(event) => {
            if (event.detail < 2) onClose();
          }}
          className="ft-backdrop"
        />
      ) : null}
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={dialogLabel}
        onKeyDown={handleKeyDown}
        className="ft-dialog"
      >
        <div className="ft-bar">
          {first ? (
            <span className="font-sans text-xs font-medium text-ink-soft">First start</span>
          ) : step === "team" ? (
            <div className="ft-seg" role="group" aria-label="Who works on the film">
              <button
                type="button"
                className="ft-seg-btn"
                aria-pressed={!solo}
                disabled={!canSwitchMode}
                title={canSwitchMode ? "Five specialists work together" : "Waiting comments go to one agent"}
                onClick={() => onMode("team")}
              >
                Team
              </button>
              <button
                type="button"
                className="ft-seg-btn"
                aria-pressed={solo}
                onClick={() => onMode("alone")}
              >
                One agent
              </button>
            </div>
          ) : (
            <Button
              size="sm"
              onClick={() => goBackToTeam(step === "fish" ? editingJob : undefined)}
              aria-label="Back"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
              Back
            </Button>
          )}

          <span
            role="status"
            data-testid="fish-tank-status"
            className={cn(
              "ml-auto inline-flex items-center gap-1.5 font-sans text-xs font-medium",
              attention.loading
                ? "text-ink-soft"
                : attention.count === 0 && attention.hasReady
                  ? "text-success"
                  : "text-select-text",
            )}
          >
            {!attention.loading && attention.count === 0 && attention.hasReady ? (
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-success" />
            ) : null}
            {attention.headerText}
          </span>

          {!first ? (
            <Button
              tone="ghost"
              size="sm"
              iconOnly
              onClick={onClose}
              aria-label="Close"
              title="Close"
            >
              <X className="h-4 w-4" aria-hidden />
            </Button>
          ) : null}
        </div>

        <div className="ft-body">
          {shownProblem ? (
            <p role="alert" className="px-6 pt-3 text-center font-sans text-sm text-danger-text">
              {shownProblem}
            </p>
          ) : null}
          {step === "team" ? (
            <FishTankGrid
              solo={solo}
              loading={attention.loading}
              team={team}
              soloSeat={soloSeat}
              connections={connections ?? []}
              onPickFish={(job, rect) => {
                setSeatProblem(null);
                setEditingJob(job);
                setOriginRect(rect);
                setStep("fish");
                focusSoon('[role="tab"][aria-selected="true"]');
              }}
            />
          ) : step === "fish" ? (
            <FishEditor
              key={`${editingJob}-${solo ? "solo" : "team"}`}
              job={editingJob}
              solo={solo}
              seat={editedSeat}
              team={team}
              connections={connections ?? []}
              originRect={originRect}
              onSeat={saveSeat}
              makerActions={makerActions}
            />
          ) : (
            <MakersGrid
              connections={connections}
              solo={solo}
              team={team}
              soloSeat={soloSeat}
              first={first}
              actions={makerActions}
              onActivity={first ? undefined : () => { onClose(); onActivity(); }}
            />
          )}
        </div>

        <footer className="ft-footer">
          {first ? (
            <>
              <Button tone="ghost" size="md" onClick={onLater}>
                Later
              </Button>
              <Button
                size="md"
                tone={readyConnections.length > 0 ? "primary" : "default"}
                className="ml-auto"
                disabled={readyConnections.length === 0}
                onClick={() => void onFirstStart?.()}
              >
                {readyConnections.length === 1 ? `Start with ${readyConnections[0].name}` : "Start"}
              </Button>
            </>
          ) : (
            <>
              <Button
                size="md"
                active={step === "makers"}
                data-testid="fish-tank-subscriptions"
                onClick={() => {
                  setSeatProblem(null);
                  setStep("makers");
                  focusSoon("[data-maker-card] button");
                }}
              >
                {attention.subscriptionsText}
              </Button>
              <Button
                size="md"
                tone="primary"
                className="ml-auto px-6"
                onClick={() => {
                  if (step === "team") onClose();
                  else goBackToTeam(step === "fish" ? editingJob : undefined);
                }}
              >
                {step === "makers" ? "Team" : "Done"}
              </Button>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}
