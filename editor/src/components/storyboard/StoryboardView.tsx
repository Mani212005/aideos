/**
 * File Description: The visual storyboard step shown in the place of the film between accepted voice and filming. Renders one stitched sheet of wide (16:9) or tall (9:16) pictures of any size (key moments or one-per-scene boards), handles honest drawing and stopped states without stale spinners, places empty planned moments at their true numbers, displays each picture whole with its number, time range, spoken words, and style-picture mark below it, and supports comments, targeted redraws, missing-only retries, skip after 2 failures, and owner-only approval.
 * Inputs and outputs: StoryboardStop, live team wish and chat working state, owner action callbacks -> stitched storyboard sheet and single-picture modal.
 * Used by: editor/src/App.tsx.
 */

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Plug, RotateCcw, Square } from "lucide-react";
import type { AgentAlternative, AgentId, Job } from "../../../../backend/agentRun/connectionTypes";
import { JOB_LABEL, type Work } from "../../../../backend/team/types";
import {
  buildStoryboardSlots,
  plainStoryboardError,
  storyboardStallNotice,
  styleReferenceFrameId,
} from "../../../../src/storyboard/storyboardSlots";
import type {
  StoryboardFrame,
  StoryboardPin,
  StoryboardStop,
} from "../../../../src/storyboard/storyboardTypes";
import type { Wish } from "../../state/useFilmTeam";
import { useStudioReadOnly } from "../../state/studioAccess";
import { formatTimecode } from "../../utils/time";
import { Button, Note, Spinner, cn } from "../ui";
import { StoryboardModal } from "./StoryboardModal";

export interface StoryboardViewProps {
  stop: StoryboardStop;
  wish: Wish | null;
  /** True while a Studio chat message is running on this film. */
  chatWorking?: boolean;
  busy: boolean;
  error: string | null;
  /** True when the owner opened an already-approved storyboard from a stale banner. */
  inspectingApproved?: boolean;
  imageUrl: (frame: StoryboardFrame) => string;
  onSaveComment: (frameId: string, text: string, pin: StoryboardPin | null) => Promise<{ ok: boolean }>;
  onRevise: () => Promise<unknown>;
  onApprove: () => Promise<unknown>;
  onSkip: () => Promise<unknown>;
  onRetry: () => Promise<unknown>;
  onStopTeam?: (lead: Work) => void;
  onInstead?: (job: Job, agent: AgentId, model?: string) => void;
  onConnectMaker?: () => void;
  onBackToFilm?: () => void;
}

interface MakerHold {
  work: Work;
  jobLabel: string;
  reason: string;
  alternatives: AgentAlternative[];
}

function findMakerHold(wish: Wish | null): MakerHold | null {
  if (!wish) return null;
  const all = [wish.lead, ...wish.jobs];
  const held = all.find((w) => w.state === "waiting" && w.alternatives);
  if (!held) return null;
  return {
    work: held,
    jobLabel: JOB_LABEL[held.job],
    reason: held.now ?? `${JOB_LABEL[held.job]} is waiting for its maker.`,
    alternatives: held.alternatives ?? [],
  };
}

function formatRange(fromSec?: number, toSec?: number): string | null {
  if (typeof fromSec !== "number" || typeof toSec !== "number") return null;
  if (!Number.isFinite(fromSec) || !Number.isFinite(toSec)) return null;
  return `${formatTimecode(fromSec)} - ${formatTimecode(toSec)}`;
}

/** Stitched visual storyboard sheet in the Film workspace. */
export function StoryboardView({
  stop,
  wish,
  chatWorking = false,
  busy,
  error,
  inspectingApproved = false,
  imageUrl,
  onSaveComment,
  onRevise,
  onApprove,
  onSkip,
  onRetry,
  onStopTeam,
  onInstead,
  onConnectMaker,
  onBackToFilm,
}: StoryboardViewProps) {
  const readOnly = useStudioReadOnly();
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  const commentedFrames = useMemo(
    () => stop.frames.filter((frame) => Boolean(frame.comment?.text.trim())),
    [stop.frames],
  );
  const pendingSet = useMemo(
    () => new Set(stop.state === "revising" ? (stop.pendingRevisionIds ?? []) : []),
    [stop.state, stop.pendingRevisionIds],
  );
  const staleSet = useMemo(
    () => new Set(stop.stale?.changed ? stop.stale.frameIds : []),
    [stop.stale],
  );
  const styleId = useMemo(() => styleReferenceFrameId(stop.frames), [stop.frames]);
  const makerHold = useMemo(() => findMakerHold(wish), [wish]);

  const teamActivelyWorking = useMemo(() => {
    if (!wish) return false;
    return [wish.lead, ...wish.jobs].some(
      (w) => w.state === "working" || (w.state === "waiting" && !w.alternatives),
    );
  }, [wish]);

  // Never claim "Drawing..." or spin when nothing is actively working on this film.
  const isActivelyWorking =
    stop.working === false
      ? false
      : stop.working === true || teamActivelyWorking || chatWorking;

  const isMakerHeld = Boolean(makerHold);
  const isDrawing = (stop.state === "drawing" || stop.state === "idle") && isActivelyWorking && !isMakerHeld;
  const isRevising = stop.state === "revising" && isActivelyWorking && !isMakerHeld;
  const isApproved = stop.state === "approved" && !isDrawing && !isRevising && !isMakerHeld;
  const isSkipped = stop.state === "skipped" && !isDrawing && !isRevising && !isMakerHeld;
  const isEmpty =
    stop.state === "idle" &&
    !isActivelyWorking &&
    !isMakerHeld &&
    stop.frames.length === 0 &&
    !stop.error;
  const isReview = (stop.state === "review" && !isDrawing && !isRevising && !isMakerHeld) || inspectingApproved;
  const isStopped =
    !isReview &&
    !isDrawing &&
    !isRevising &&
    !isMakerHeld &&
    !isApproved &&
    !isSkipped &&
    !isEmpty;
  const canComment = (isReview || isApproved) && !readOnly;
  const isTall = stop.format === "reel";

  const slots = useMemo(
    () =>
      buildStoryboardSlots({
        state: stop.state,
        frames: stop.frames,
        plannedCount: stop.plannedCount,
        plannedScenes: stop.plannedScenes,
        working: isActivelyWorking,
      }),
    [stop.state, stop.frames, stop.plannedCount, stop.plannedScenes, isActivelyWorking],
  );

  const frameIndexById = useMemo(
    () => new Map(stop.frames.map((frame, idx) => [frame.id, idx])),
    [stop.frames],
  );

  const safeCount = useMemo(
    () => slots.filter((slot) => slot.kind === "frame").length,
    [slots],
  );
  const missingCount = useMemo(
    () => slots.filter((slot) => slot.kind === "empty").length,
    [slots],
  );
  const totalPlanned = slots.length > 0 ? slots.length : (stop.plannedCount ?? stop.frames.length);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isDrawing && !isRevising) return;
    const tick = window.setInterval(() => setNowMs(Date.now()), 10_000);
    return () => window.clearInterval(tick);
  }, [isDrawing, isRevising]);

  const stallNotice = useMemo(
    () =>
      storyboardStallNotice({
        state: stop.state,
        working: isDrawing || isRevising,
        updatedAt: stop.updatedAt,
        nowMs,
        safeCount,
        totalPlanned,
      }),
    [stop.state, stop.updatedAt, isDrawing, isRevising, nowMs, safeCount, totalPlanned],
  );

  const commentCount = commentedFrames.length;
  const pendingCount = pendingSet.size;

  const retryLabel =
    stop.pendingRevisionIds?.length
      ? `Redraw ${stop.pendingRevisionIds.length} ${stop.pendingRevisionIds.length === 1 ? "picture" : "pictures"}`
      : safeCount > 0 && missingCount > 0
        ? `Draw ${missingCount} missing ${missingCount === 1 ? "picture" : "pictures"}`
        : safeCount > 0 && missingCount === 0
          ? "Finish storyboard"
          : "Try again";

  // Plain, direct headings and subtitles for every state.
  let heading = "Is this storyboard correct?";
  let subtitle = "Press a picture to ask for a change.";

  if (isEmpty) {
    heading = "No storyboard yet";
    subtitle = "";
  } else if (isMakerHeld && !isReview) {
    heading = "Drawing is paused";
    subtitle =
      safeCount > 0 && totalPlanned > safeCount
        ? `${safeCount} of ${totalPlanned} pictures are safe. ${makerHold!.reason}`
        : makerHold!.reason;
  } else if (isStopped) {
    const whatHappened = plainStoryboardError(stop.error);
    const whatIsSafe =
      safeCount > 0 && totalPlanned > safeCount
        ? `${safeCount} of ${totalPlanned} pictures are safe.`
        : safeCount > 0
          ? `${safeCount} ${safeCount === 1 ? "picture is" : "pictures are"} safe.`
          : "No pictures were saved yet.";
    const whatToPress = `Press ${retryLabel} to continue.`;
    heading = safeCount > 0 ? "Drawing stopped" : "The storyboard could not be drawn";
    subtitle = `${whatHappened} ${whatIsSafe} ${whatToPress}`;
  } else if (isRevising) {
    heading = `Redrawing ${pendingCount || 1} ${pendingCount === 1 ? "picture" : "pictures"}...`;
    subtitle = "Only the pictures you commented on are being drawn again. The rest stays untouched.";
  } else if (isDrawing) {
    heading = "Drawing your storyboard...";
    if (totalPlanned > 0) {
      subtitle = `${safeCount} of ${totalPlanned} pictures drawn.`;
    } else if (safeCount > 0) {
      subtitle = `${safeCount} ${safeCount === 1 ? "picture" : "pictures"} drawn so far.`;
    } else {
      subtitle = "Your maker is drawing the key moments of the film.";
    }
  } else if (isSkipped) {
    heading = "Storyboard skipped";
    subtitle = "You chose to make this film without a storyboard.";
  } else if (isApproved || inspectingApproved) {
    heading = commentCount > 0 ? "Send your changes?" : "Your approved storyboard";
    subtitle = commentCount > 0
      ? "Send your changes to redraw only those pictures."
      : "Press a picture to inspect or ask for a change.";
  } else if (commentCount > 0) {
    heading = "Send your changes?";
    subtitle = "Press a picture to edit or remove a comment.";
  } else if (stop.round > 1) {
    heading = "Is this storyboard correct now?";
    subtitle = "Press a picture to ask for a change.";
  }

  const visibleState = isStopped ? "failed" : stop.state;

  return (
    <div
      data-testid="storyboard-view"
      data-storyboard-state={visibleState}
      data-storyboard-format={stop.format}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-sunken font-sans text-ink"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-[18px]">
        <div className="flex min-h-full flex-col gap-3.5">
          {/* Header row: serif title + subtitle on the left, clear primary action on the right */}
          <div className="flex flex-wrap items-center justify-between gap-3.5">
            <div className="min-w-[240px] flex-1">
              <h2
                data-testid="storyboard-heading"
                className="m-0 font-brand text-[26px] font-normal leading-[1.2] tracking-[-0.02em] text-ink"
              >
                {heading}
              </h2>
              {subtitle ? (
                <p role="status" className="mt-0.5 text-[13px] text-ink-soft">
                  {subtitle}
                </p>
              ) : null}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {inspectingApproved && onBackToFilm ? (
                <Button size="lg" tone="default" onClick={onBackToFilm} data-testid="storyboard-back-to-film">
                  <ArrowLeft className="h-4 w-4" aria-hidden />
                  Back to film
                </Button>
              ) : null}

              {(isReview || isApproved) && commentCount > 0 ? (
                <Button
                  size="lg"
                  tone="primary"
                  disabled={readOnly || busy}
                  onClick={() => void onRevise()}
                  data-testid="storyboard-primary-action"
                >
                  {busy ? <Spinner /> : null}
                  {`Change ${commentCount} ${commentCount === 1 ? "picture" : "pictures"}`}
                </Button>
              ) : null}

              {isReview && commentCount === 0 && !inspectingApproved && !isApproved ? (
                <Button
                  size="lg"
                  tone="primary"
                  disabled={readOnly || busy || stop.frames.length === 0}
                  onClick={() => void onApprove()}
                  data-testid="storyboard-primary-action"
                >
                  {busy ? <Spinner /> : null}
                  Yes, make the film
                </Button>
              ) : null}

              {isSkipped && !readOnly ? (
                <Button
                  size="lg"
                  tone="default"
                  disabled={busy}
                  onClick={() => void onRetry()}
                  data-testid="storyboard-draw-empty"
                >
                  {busy ? <Spinner /> : null}
                  Draw storyboard
                </Button>
              ) : null}

              {isRevising ? (
                <Button size="lg" tone="primary" disabled data-testid="storyboard-primary-action">
                  <Spinner />
                  Drawing again...
                </Button>
              ) : null}

              {isDrawing ? (
                <>
                  <Button size="lg" tone="primary" disabled data-testid="storyboard-primary-action">
                    <Spinner />
                    Drawing...
                  </Button>
                  {wish && onStopTeam ? (
                    <Button
                      size="lg"
                      tone="default"
                      disabled={readOnly}
                      onClick={() => onStopTeam(wish.lead)}
                      data-testid="storyboard-stop"
                    >
                      <Square className="h-3.5 w-3.5" aria-hidden />
                      Stop
                    </Button>
                  ) : null}
                </>
              ) : null}

              {isStopped ? (
                <>
                  <Button
                    size="lg"
                    tone="primary"
                    disabled={readOnly || busy}
                    onClick={() => void onRetry()}
                    data-testid="storyboard-retry"
                  >
                    {busy ? <Spinner /> : <RotateCcw className="h-4 w-4" aria-hidden />}
                    {retryLabel}
                  </Button>
                  {stop.canSkip ? (
                    <Button
                      size="lg"
                      tone="default"
                      disabled={readOnly || busy}
                      onClick={() => void onSkip()}
                      data-testid="storyboard-skip"
                    >
                      Make the film without a storyboard
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>

          {/* Honest error message from an owner action */}
          {error ? (
            <Note tone="danger" role="alert" data-testid="storyboard-error">
              <span className="font-sans">{plainStoryboardError(error)}</span>
            </Note>
          ) : null}

          {/* Honest maker out-of-allowance / hold callout */}
          {makerHold ? (
            <div
              role="status"
              data-testid="storyboard-maker-hold"
              className="flex flex-col gap-2.5 rounded-lg border border-warn bg-paper-2 p-3.5 font-sans text-sm"
            >
              <p className="font-semibold text-ink">{makerHold.jobLabel} has to wait</p>
              <p className="text-ink-soft">{makerHold.reason}</p>
              <div className="flex flex-wrap gap-2">
                {makerHold.alternatives.map((alt) => (
                  <Button
                    key={`${alt.id}:${alt.model ?? ""}`}
                    size="sm"
                    tone="primary"
                    disabled={readOnly}
                    onClick={() => onInstead?.(makerHold.work.job, alt.id, alt.model)}
                  >
                    {alt.label ?? `Let ${alt.name} do it`}
                  </Button>
                ))}
                {onConnectMaker ? (
                  <Button size="sm" tone="default" disabled={readOnly} onClick={onConnectMaker}>
                    <Plug className="h-3.5 w-3.5" aria-hidden />
                    Manage makers
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Honest notice when a model stalls without saving pictures */}
          {stallNotice ? (
            <Note tone="warn" role="status" data-testid="storyboard-stall-notice">
              <span className="font-sans">{stallNotice}</span>
            </Note>
          ) : null}

          {/* Non-destructive warning when script or voice changed after drawing */}
          {stop.stale?.changed ? (
            <Note tone="warn" role="status" data-testid="storyboard-stale-banner">
              <span className="font-sans">{stop.stale.message}</span>
            </Note>
          ) : null}

          {/* Calm empty state when no storyboard has been drawn yet */}
          {isEmpty ? (
            <div
              data-testid="storyboard-empty-state"
              className="flex flex-col items-start gap-3.5 rounded-[10px] border border-line bg-paper-2 p-6"
            >
              <p className="max-w-xl text-sm leading-relaxed text-ink-soft">
                {readOnly
                  ? "Start a film of your own to draw a storyboard."
                  : "Draw the key pictures of your film before editing so you can check the flow and style first."}
              </p>
              {!readOnly ? (
                <Button
                  size="lg"
                  tone="primary"
                  disabled={busy}
                  onClick={() => void onRetry()}
                  data-testid="storyboard-draw-empty"
                >
                  {busy ? <Spinner /> : null}
                  Draw storyboard
                </Button>
              ) : null}
            </div>
          ) : null}

          {/* The stitched storyboard sheet */}
          {!isEmpty && slots.length > 0 ? (
            <div
              data-testid="storyboard-sheet"
              className={cn(
                "relative grid gap-[2px] overflow-hidden rounded-[10px] border-2 border-matte bg-matte",
                isTall
                  ? "grid-cols-2 @[520px]/film:grid-cols-3 @[760px]/film:grid-cols-4"
                  : "grid-cols-2 @[640px]/film:grid-cols-4",
              )}
            >
              {slots.map((slot) => {
                if (slot.kind === "empty") {
                  const range = formatRange(slot.fromSec, slot.toSec);
                  return (
                    <div
                      key={`empty-${slot.order}`}
                      data-testid={`storyboard-empty-${slot.order}`}
                      data-slot-order={slot.order}
                      className="flex flex-col overflow-hidden bg-paper-2 text-left"
                    >
                      <div
                        className={cn(
                          "relative flex w-full items-center justify-center bg-sunken-2 px-3 text-ink-soft",
                          isTall ? "aspect-[9/16]" : "aspect-video",
                        )}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
                          {isDrawing ? (
                            <>
                              <Spinner />
                              <span>Drawing...</span>
                            </>
                          ) : (
                            <span>Not drawn yet</span>
                          )}
                        </div>
                      </div>
                      <div className="flex min-h-[58px] flex-1 flex-col gap-1 border-t border-line/70 bg-paper-2 px-2.5 py-2">
                        <div className="flex items-center gap-1.5 text-[11px] leading-none">
                          <span
                            data-testid={`storyboard-order-${slot.order}`}
                            className="font-bold tabular-nums text-ink"
                          >
                            {slot.order}
                          </span>
                          {range ? (
                            <span className="tabular-nums text-ink-soft">{range}</span>
                          ) : null}
                        </div>
                        <p
                          className="line-clamp-2 text-[12px] leading-[1.35] text-ink-soft"
                          title={slot.scriptLine || undefined}
                        >
                          {slot.scriptLine || "Waiting for this moment"}
                        </p>
                      </div>
                    </div>
                  );
                }

                const frame = slot.frame;
                const frameIndex = frameIndexById.get(frame.id) ?? 0;
                const hasComment = Boolean(frame.comment?.text.trim());
                const waiting = isRevising && pendingSet.has(frame.id);
                const isStyle = styleId === frame.id;
                const isNew =
                  stop.round > 1 &&
                  frame.round === stop.round &&
                  !hasComment &&
                  !waiting &&
                  stop.state === "review";
                const isStale = staleSet.has(frame.id);
                const statusBadge =
                  frame.source === "owner"
                    ? "Yours"
                    : isNew
                      ? "New"
                      : isStale
                        ? "Changed"
                        : null;
                const range = formatRange(frame.fromSec, frame.toSec);

                return (
                  <button
                    key={frame.id}
                    type="button"
                    data-testid={`storyboard-tile-${frame.order}`}
                    data-slot-order={frame.order}
                    data-frame-id={frame.id}
                    data-frame-source={frame.source}
                    data-frame-style={isStyle ? "true" : undefined}
                    data-frame-waiting={waiting ? "true" : undefined}
                    aria-label={
                      hasComment
                        ? `Picture ${frame.order}: ${frame.comment!.text}`
                        : `Picture ${frame.order}: ${frame.scriptLine || "open"}`
                    }
                    onClick={() => setOpenIndex(frameIndex)}
                    className={cn(
                      "group relative flex flex-col overflow-hidden border-0 bg-paper-2 p-0 text-left focus-visible:z-10 focus-visible:outline-offset-[-3px]",
                      hasComment && !waiting && "ring-2 ring-inset ring-primary",
                    )}
                  >
                    <div
                      className={cn(
                        "relative w-full overflow-hidden",
                        frame.source === "owner" ? "bg-paper-2" : "bg-matte",
                        isTall ? "aspect-[9/16]" : "aspect-video",
                      )}
                    >
                      <img
                        src={imageUrl(frame)}
                        alt={`Picture ${frame.order}`}
                        className={cn(
                          "block h-full w-full object-contain transition-opacity duration-150 group-hover:opacity-85",
                          waiting && "blur-[7px] saturate-[0.3]",
                        )}
                        draggable={false}
                      />
                      {hasComment && frame.comment?.pin && !waiting ? (
                        <span
                          aria-hidden
                          className="pointer-events-none absolute -ml-1.5 -mt-1.5 h-3 w-3 rounded-full border-2 border-pin-ink bg-pin shadow-frame"
                          style={{ left: `${frame.comment.pin.x}%`, top: `${frame.comment.pin.y}%` }}
                        />
                      ) : null}
                      {hasComment && !waiting ? (
                        <span
                          data-testid={`storyboard-caption-${frame.order}`}
                          className="absolute inset-x-0 bottom-0 truncate bg-primary px-2.5 py-1 text-left text-[12px] font-semibold text-primary-ink"
                        >
                          {frame.comment!.text}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex min-h-[58px] flex-1 flex-col gap-1 border-t border-line/70 bg-paper-2 px-2.5 py-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] leading-none">
                        <span
                          data-testid={`storyboard-order-${frame.order}`}
                          className="font-bold tabular-nums text-ink"
                        >
                          {frame.order}
                        </span>
                        {range ? (
                          <span className="tabular-nums text-ink-soft">{range}</span>
                        ) : null}
                        <span className="flex-1" />
                        {isStyle ? (
                          <span
                            data-testid="storyboard-style-badge"
                            title="Fixes characters and look for the film"
                            className="rounded-full bg-select-tint px-2 py-0.5 text-[10.5px] font-semibold text-select"
                          >
                            Style
                          </span>
                        ) : null}
                        {statusBadge ? (
                          <span
                            data-testid={`storyboard-badge-${frame.order}`}
                            className="rounded-full bg-sunken px-2 py-0.5 text-[10.5px] font-semibold text-ink"
                          >
                            {statusBadge}
                          </span>
                        ) : null}
                      </div>
                      {frame.scriptLine ? (
                        <p
                          className="line-clamp-2 text-[12px] leading-[1.35] text-ink-soft"
                          title={frame.scriptLine}
                        >
                          {frame.scriptLine}
                        </p>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>

      {openIndex !== null && stop.frames[openIndex] ? (
        <StoryboardModal
          frames={stop.frames}
          index={openIndex}
          format={stop.format}
          styleFrameId={styleId}
          readOnly={readOnly}
          canComment={canComment}
          busy={busy}
          imageUrl={imageUrl}
          onIndexChange={setOpenIndex}
          onSaveComment={async (frameId, text, pin) => {
            const res = await onSaveComment(frameId, text, pin);
            return res.ok;
          }}
          onClose={() => setOpenIndex(null)}
        />
      ) : null}
    </div>
  );
}
