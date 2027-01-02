/**
 * File Description: The real Film processing and next-step screen shown on the Film page while a film is being made, waiting for a maker or recording, paused, failed, or newly finished. Shows real steps and live activity from team work state (never a made-up percentage), offers "Watch the rough draft" as a secondary option instead of presenting the automatic simple film as the result, and gives every state one clear next action.
 * Inputs and outputs: derived FilmProcessingView and Studio action callbacks -> accessible, responsive porcelain/ink processing screen.
 * Used by: editor/src/App.tsx.
 */

import { useState } from "react";
import {
  AlertCircle,
  Check,
  Clapperboard,
  Download,
  Eye,
  Mic,
  Play,
  Plug,
  RotateCcw,
  Sparkles,
  Square,
} from "lucide-react";
import type { AgentId, Job } from "../../../../backend/agentRun/connectionTypes";
import type { Work } from "../../../../backend/team/types";
import { useElapsed } from "../../state/useElapsed";
import { useStudioReadOnly } from "../../state/studioAccess";
import { useRoomShort } from "../../state/useRoomShort";
import { formatTimecode } from "../../utils/time";
import { Goldfish } from "../Goldfish";
import { ReelPanel } from "../ReelPanel";
import { Button, Note, Spinner, cn } from "../ui";
import type { FilmProcessingView, ProcessingStep } from "./filmProcessingState";

export interface FilmProcessingScreenProps {
  filmId: string;
  ownClip?: boolean;
  view: FilmProcessingView;
  onGoToScript: () => void;
  onOpenStoryboard?: () => void;
  onSelectFormat: (format: "long" | "reel") => void;
  onWatchRoughDraft: () => void;
  onWatchFinished: () => void;
  onRunCheck: () => void;
  onExport: () => void;
  onStartTeam: () => void;
  onStopTeam: (lead: Work) => void;
  onAnswer: (work: Work, text: string) => void;
  onInstead: (job: Job, agent: AgentId, model?: string) => void;
  onCheckAgain?: (work: Work) => void;
  onConnectMaker: () => void;
  startingTeam: boolean;
  /** Who will do the jobs, shown wherever a button starts them; null until the makers are known. */
  crew: string | null;
}

// Icon representing one real step's state using only design-system colour tokens.
function StepMarker({ state }: { state: ProcessingStep["state"] }) {
  if (state === "done") {
    return (
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-pin-done text-pin-ink"
      >
        <Check className="h-3.5 w-3.5" strokeWidth={3} />
      </span>
    );
  }
  if (state === "active") {
    return (
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-select bg-select-tint text-select-text"
      >
        <Spinner />
      </span>
    );
  }
  if (state === "failed") {
    return (
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-danger/15 text-danger-text"
      >
        <AlertCircle className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (state === "needs_you") {
    return (
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-pin text-xs font-bold leading-none text-pin-ink"
      >
        !
      </span>
    );
  }
  if (state === "stopped") {
    return (
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line bg-sunken-2 text-ink-soft"
      >
        <Square className="h-2.5 w-2.5" />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-sunken-3 bg-paper-2"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-sunken-3" />
    </span>
  );
}

/** The states whose main button puts the team to work. */
const STARTS_TEAM: ReadonlySet<string> = new Set(["ready_to_make", "restarted", "stopped", "failed", "disk_full", "maker_blocked"]);

/** Real processing and next-action screen for the Film page. */
export function FilmProcessingScreen({
  filmId,
  ownClip,
  view,
  onGoToScript,
  onOpenStoryboard,
  onSelectFormat,
  onWatchRoughDraft,
  onWatchFinished,
  onRunCheck,
  onExport,
  onStartTeam,
  onStopTeam,
  onAnswer,
  onInstead,
  onCheckAgain,
  onConnectMaker,
  startingTeam,
  crew,
}: FilmProcessingScreenProps) {
  const readOnly = useStudioReadOnly();
  const [reelOpen, setReelOpen] = useState(false);
  const roomShort = useRoomShort();
  const working = view.kind === "working" && !view.asking && !view.stuck && !view.needsRoom;
  const elapsed = useElapsed(view.startedAt, working);
  const showElapsed = working && Boolean(view.startedAt);

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-sunken xl:flex-row"
      data-testid="film-processing-screen"
      data-processing-kind={view.kind}
    >
      <div
        data-testid={view.kind === "no_voice" ? "missing-format-voice" : undefined}
        className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-3 py-3 sm:justify-center-safe sm:p-8"
      >
        <section
          aria-labelledby="film-processing-heading"
          className="nb-enter flex w-full max-w-[560px] flex-col gap-3.5 rounded-xl border border-line bg-paper-2 p-4 shadow-float sm:gap-5 sm:p-7"
        >
          {/* Header: calm goldfish, real headline, honest live detail */}
          <div className="flex items-start gap-3 sm:gap-4">
            <div className="shrink-0 pt-0.5">
              <Goldfish working={working} className="h-12 w-12 sm:h-20 sm:w-20" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2
                  id="film-processing-heading"
                  className="font-title text-lg font-semibold leading-snug text-ink sm:text-xl"
                >
                  {view.headline}
                </h2>
                {showElapsed ? (
                  <span
                    role="timer"
                    aria-label="Elapsed time"
                    className="font-sans text-xs font-medium tabular-nums text-ink-soft"
                  >
                    {formatTimecode(elapsed)}
                  </span>
                ) : null}
              </div>
              <p role="status" className="mt-1 font-sans text-sm leading-relaxed text-ink-soft">
                {ownClip && <strong className="block">Adds to your video</strong>}
                {view.detail}
              </p>

              {view.needsRoom && onCheckAgain ? (
                <div className="mt-3 flex min-w-0 flex-wrap gap-2" data-testid="processing-needs-room">
                  <Button
                    size="sm"
                    tone="primary"
                    disabled={readOnly}
                    data-testid="processing-check-again"
                    onClick={() => onCheckAgain(view.needsRoom!.work)}
                  >
                    Check again
                  </Button>
                </div>
              ) : null}

              {/* Only shown when a real running FilmCheck reports a measured percent; never invented. */}
              {view.checkPercent !== undefined ? (
                <div className="mt-3">
                  <div
                    role="progressbar"
                    aria-label="Film check progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={view.checkPercent}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-sunken-2"
                  >
                    <div
                      className="h-full rounded-full bg-select motion-safe:transition-[width] motion-safe:duration-300"
                      style={{ width: `${Math.max(0, Math.min(100, view.checkPercent))}%` }}
                    />
                  </div>
                  <p className="mt-1 font-sans text-xs tabular-nums text-ink-soft">
                    Checking the film, {view.checkPercent}%
                  </p>
                </div>
              ) : null}
            </div>
          </div>

          {/* Error / fault / maker hold / team question callouts */}
          {view.errorDetail ? (
            <Note tone="danger" role="alert" data-testid="processing-error">
              {view.errorDetail}
            </Note>
          ) : null}

          {view.stuck ? (
            <div
              role="status"
              data-testid="processing-stuck"
              className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-warn bg-sunken p-3.5 font-sans text-sm"
            >
              <p className="font-semibold text-ink">{view.stuck.jobLabel} has to wait</p>
              <p className="whitespace-pre-line break-words text-ink-soft">{view.stuck.reason}</p>
              <div className="flex min-w-0 flex-wrap gap-2">
                {view.stuck.alternatives.map((alt) => (
                  <Button
                    key={`${alt.id}:${alt.model ?? ""}`}
                    size="sm"
                    tone="primary"
                    disabled={readOnly}
                    className="h-auto min-h-8 max-w-full shrink whitespace-normal break-words py-1.5 text-left leading-snug"
                    onClick={() => onInstead(view.stuck!.work.job, alt.id, alt.model)}
                  >
                    {alt.label ?? `Let ${alt.name} do it`}
                  </Button>
                ))}
                <Button size="sm" tone="default" disabled={readOnly} onClick={onConnectMaker}>
                  Manage makers
                </Button>
              </div>
            </div>
          ) : null}

          {view.asking ? (
            <div
              role="status"
              data-testid="processing-question"
              className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-select bg-sunken p-3.5 font-sans text-sm"
            >
              <p className="font-semibold text-ink">
                {view.asking.work.storyboard ? "Your storyboard is ready" : `${view.asking.jobLabel} asks`}
              </p>
              <p className="whitespace-pre-line break-words text-ink">{view.asking.question}</p>
              {view.asking.work.storyboard && onOpenStoryboard ? (
                <div className="flex min-w-0 flex-wrap gap-2">
                  <Button
                    size="sm"
                    tone="primary"
                    onClick={onOpenStoryboard}
                    data-testid="processing-open-storyboard"
                  >
                    Open storyboard
                  </Button>
                </div>
              ) : view.asking.choices.length > 0 ? (
                <div className="flex min-w-0 flex-wrap gap-2">
                  {view.asking.choices.map((choice, idx) => (
                    <Button
                      key={choice}
                      size="sm"
                      tone={idx === 0 ? "primary" : "default"}
                      disabled={readOnly}
                      className="h-auto min-h-8 max-w-full shrink whitespace-normal break-words py-1.5 text-left leading-snug"
                      onClick={() => onAnswer(view.asking!.work, choice)}
                    >
                      {choice}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Honest step list from real film + team work state */}
          <ol
            aria-label="Film steps"
            data-testid="processing-steps"
            className="flex flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-paper"
          >
            {view.steps.map((step) => (
              <li
                key={step.id}
                data-step-id={step.id}
                data-step-state={step.state}
                aria-current={step.state === "active" ? "step" : undefined}
                className={cn(
                  "flex items-center gap-3 px-3 py-2 font-sans text-sm sm:px-3.5 sm:py-2.5",
                  step.state === "active" && "bg-sunken",
                )}
              >
                <StepMarker state={step.state} />
                <span
                  className={cn(
                    "min-w-0 font-medium",
                    step.state === "pending" ? "text-ink-soft" : "text-ink",
                  )}
                >
                  {step.label}
                </span>
                <span
                  className={cn(
                    "ml-auto min-w-0 max-w-[60%] truncate text-right text-xs",
                    step.state === "failed"
                      ? "text-danger-text"
                      : step.state === "active" || step.state === "needs_you"
                        ? "font-medium text-ink"
                        : "text-ink-soft",
                  )}
                  title={step.detail}
                >
                  {step.percent !== undefined ? `${step.detail} (${step.percent}%)` : step.detail}
                </span>
              </li>
            ))}
          </ol>

          {/* One clear primary next action per state, plus quiet secondary option */}
          <div className="flex flex-wrap items-center gap-2 pt-1" data-testid="processing-actions">
            {view.kind === "ready" ? (
              view.checked !== false ? (
                <>
                  <Button size="lg" tone="primary" onClick={onWatchFinished} data-testid="processing-watch">
                    <Play className="h-4 w-4" aria-hidden />
                    Watch
                  </Button>
                  <Button
                    size="lg"
                    tone="default"
                    disabled={readOnly}
                    onClick={onExport}
                    data-testid="processing-export"
                  >
                    <Download className="h-4 w-4" aria-hidden />
                    Export
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="lg"
                    tone="primary"
                    disabled={readOnly}
                    onClick={onRunCheck}
                    data-testid="processing-check"
                  >
                    <Check className="h-4 w-4" aria-hidden />
                    Run check
                  </Button>
                  <Button size="lg" tone="default" onClick={onWatchFinished} data-testid="processing-watch">
                    <Play className="h-4 w-4" aria-hidden />
                    Watch
                  </Button>
                  <Button
                    size="lg"
                    tone="ghost"
                    disabled={readOnly}
                    onClick={onExport}
                    data-testid="processing-export"
                  >
                    <Download className="h-4 w-4" aria-hidden />
                    Export
                  </Button>
                  {view.incompleteJobs ? (
                    <Button
                      size="lg"
                      tone="ghost"
                      disabled={readOnly || startingTeam}
                      onClick={onStartTeam}
                      data-testid="processing-continue"
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden />
                      Continue making film
                    </Button>
                  ) : null}
                </>
              )
            ) : null}

            {view.kind === "working" && view.wish ? (
              <Button
                size="lg"
                tone="default"
                disabled={readOnly}
                onClick={() => onStopTeam(view.wish!.lead)}
                data-testid="processing-stop"
              >
                <Square className="h-3.5 w-3.5" aria-hidden />
                Stop
              </Button>
            ) : null}

            {view.kind === "no_maker" ? (
              <Button
                size="lg"
                tone="primary"
                disabled={readOnly}
                onClick={onConnectMaker}
                data-testid="processing-connect"
              >
                <Plug className="h-4 w-4" aria-hidden />
                Connect a maker
              </Button>
            ) : null}

            {view.kind === "maker_blocked" ? (
              view.canManageMakers !== false ? (
                <Button
                  size="lg"
                  tone="primary"
                  disabled={readOnly}
                  onClick={onConnectMaker}
                  data-testid="processing-manage-makers"
                >
                  <Plug className="h-4 w-4" aria-hidden />
                  Manage makers
                </Button>
              ) : (
                <Button
                  size="lg"
                  tone="primary"
                  disabled={readOnly || startingTeam}
                  onClick={onStartTeam}
                  data-testid="processing-retry"
                >
                  {startingTeam ? <Spinner /> : <RotateCcw className="h-4 w-4" aria-hidden />}
                  Try again
                </Button>
              )
            ) : null}

            {view.kind === "lines_missing" ? (
              <Button
                size="lg"
                tone="primary"
                disabled={readOnly}
                onClick={onGoToScript}
                data-testid="processing-record-missing"
              >
                <Mic className="h-4 w-4" aria-hidden />
                Record missing lines
              </Button>
            ) : null}

            {view.kind === "no_voice" ? (
              view.otherFormatReady ? (
                <>
                  <Button
                    size="lg"
                    tone="primary"
                    onClick={() => onSelectFormat(view.format === "long" ? "reel" : "long")}
                  >
                    {view.format === "long" ? "Watch the Short" : "Watch the wide film"}
                  </Button>
                  <Button size="lg" tone="default" disabled={readOnly} onClick={onGoToScript}>
                    <Mic className="h-4 w-4" aria-hidden />
                    Record on Script page
                  </Button>
                </>
              ) : (
                <>
                  <Button size="lg" tone="primary" disabled={readOnly} onClick={onGoToScript}>
                    <Mic className="h-4 w-4" aria-hidden />
                    Go to Script &amp; Record
                  </Button>
                  {!view.shortOnly ? (
                    <Button
                      size="lg"
                      tone="ghost"
                      active={reelOpen}
                      onClick={() => setReelOpen((open) => !open)}
                    >
                      <Clapperboard className="h-4 w-4" aria-hidden />
                      Scenes for the Short
                    </Button>
                  ) : null}
                </>
              )
            ) : null}

            {view.kind === "disk_full" || view.kind === "failed" ? (
              <Button
                size="lg"
                tone="primary"
                disabled={readOnly || startingTeam}
                onClick={onStartTeam}
                data-testid="processing-retry"
              >
                {startingTeam ? <Spinner /> : <RotateCcw className="h-4 w-4" aria-hidden />}
                Try again
              </Button>
            ) : null}

            {view.kind === "restarted" || view.kind === "stopped" ? (
              <Button
                size="lg"
                tone="primary"
                disabled={readOnly || startingTeam}
                onClick={onStartTeam}
                data-testid="processing-continue"
              >
                {startingTeam ? <Spinner /> : <RotateCcw className="h-4 w-4" aria-hidden />}
                Continue making film
              </Button>
            ) : null}

            {view.kind === "ready_to_make" ? (
              <Button
                size="lg"
                tone="primary"
                disabled={readOnly || startingTeam || Boolean(view.connecting)}
                onClick={onStartTeam}
                data-testid="processing-start"
              >
                {startingTeam || view.connecting ? <Spinner /> : <Sparkles className="h-4 w-4" aria-hidden />}
                {view.connecting ? "Checking makers..." : "Make this film"}
              </Button>
            ) : null}

            {view.canWatchRoughDraft ? (
              <Button
                size="lg"
                tone="ghost"
                onClick={onWatchRoughDraft}
                data-testid="watch-rough-draft"
                className="ml-auto max-sm:ml-0"
              >
                <Eye className="h-4 w-4" aria-hidden />
                Watch the rough draft
              </Button>
            ) : null}
          </div>
          {roomShort && STARTS_TEAM.has(view.kind) ? <p role="status" className="font-sans text-sm text-ink" data-testid="processing-room">{roomShort}</p> : null}
          {crew && STARTS_TEAM.has(view.kind) ? <p className="font-sans text-sm text-ink-soft" data-testid="processing-crew">{crew}</p> : null}
        </section>
      </div>

      {reelOpen ? (
        <ReelPanel
          key={filmId}
          filmId={filmId}
          onClose={() => setReelOpen(false)}
          onPreviewStart={() => {}}
        />
      ) : null}
    </div>
  );
}
