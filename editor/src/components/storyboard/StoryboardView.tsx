/**
 * File Description: The visual storyboard step shown in the place of the film between accepted voice and filming. Renders one stitched sheet of wide (16:9) or tall (9:16) pictures matching the approved Studio layout, handles drawing progress, maker allowance holds, failure retry and skip after 2 failures, stale script/voice notices, targeted redraws with blurred pending tiles and "New" badges, and owner-only approval.
 * Inputs and outputs: StoryboardStop, live team wish state, owner action callbacks -> stitched storyboard sheet and single-picture modal.
 * Used by: editor/src/App.tsx.
 */

import { useMemo, useState } from "react";
import { ArrowLeft, Plug, RotateCcw, Square } from "lucide-react";
import type { AgentAlternative, AgentId, Job } from "../../../../backend/agentRun/connectionTypes";
import { JOB_LABEL, type Work } from "../../../../backend/team/types";
import type {
  StoryboardFrame,
  StoryboardPin,
  StoryboardStop,
} from "../../../../src/storyboard/storyboardTypes";
import type { Wish } from "../../state/useFilmTeam";
import { useStudioReadOnly } from "../../state/studioAccess";
import { Button, Note, Spinner, cn } from "../ui";
import { StoryboardModal } from "./StoryboardModal";

export interface StoryboardViewProps {
  stop: StoryboardStop;
  wish: Wish | null;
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

/** Stitched visual storyboard sheet in the Film workspace. */
export function StoryboardView({
  stop,
  wish,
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
  const makerHold = useMemo(() => findMakerHold(wish), [wish]);

  const isDrawing = stop.state === "drawing" || stop.state === "idle";
  const isRevising = stop.state === "revising";
  const isFailed = stop.state === "failed";
  const isReview = stop.state === "review" || inspectingApproved;
  const canComment = (stop.state === "review" || inspectingApproved) && !readOnly;
  const isTall = stop.format === "reel";

  const commentCount = commentedFrames.length;
  const pendingCount = pendingSet.size;

  // Headline and subtitle matching the approved prototype wording and honest states.
  let heading = "Here is your film. Anything to change?";
  let subtitle = "Press a picture to say what should change.";

  if (isFailed) {
    heading = "The storyboard could not be drawn";
    subtitle = stop.error || "Something stopped the drawing before the storyboard finished.";
  } else if (isRevising) {
    heading = `Redrawing ${pendingCount || 1} ${pendingCount === 1 ? "picture" : "pictures"}...`;
    subtitle = "Only the pictures you commented on are being drawn again. The rest stays untouched.";
  } else if (isDrawing) {
    heading = "Drawing your storyboard...";
    if (stop.plannedCount && stop.plannedCount > 0) {
      subtitle = `${stop.drawnCount} of ${stop.plannedCount} pictures drawn.`;
    } else if (stop.drawnCount > 0) {
      subtitle = `${stop.drawnCount} ${stop.drawnCount === 1 ? "picture" : "pictures"} drawn so far.`;
    } else {
      subtitle = "Your maker is drawing one picture for each moment of the script.";
    }
  } else if (inspectingApproved) {
    heading = "Your approved storyboard";
    subtitle = commentCount > 0
      ? "Send your changes to redraw only those pictures."
      : "Press a picture to inspect or request a change.";
  } else if (commentCount > 0) {
    heading = "Send your changes?";
    subtitle = "Press a picture to say what should change.";
  } else if (stop.round > 1) {
    heading = "Changed. Is it right now?";
    subtitle = "Press a picture to say what should change.";
  }

  // Placeholder slots while drawing when plannedCount is known.
  const emptySlots =
    isDrawing && stop.plannedCount && stop.plannedCount > stop.frames.length
      ? Math.min(24, stop.plannedCount) - stop.frames.length
      : isDrawing && stop.frames.length === 0
        ? 4
        : 0;

  return (
    <div
      data-testid="storyboard-view"
      data-storyboard-state={stop.state}
      data-storyboard-format={stop.format}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-sunken font-sans text-ink"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-[18px]">
        <div className="flex min-h-full flex-col gap-3.5">
          {/* Header row: serif title + subtitle on the left, single clear primary action on the right */}
          <div className="flex flex-wrap items-center gap-3.5">
            <div className="min-w-0">
              <h2
                data-testid="storyboard-heading"
                className="m-0 font-brand text-[26px] font-normal leading-[1.2] tracking-[-0.02em] text-ink"
              >
                {heading}
              </h2>
              <p role="status" className="mt-0.5 text-[13px] text-ink-soft">
                {subtitle}
              </p>
            </div>
            <span className="flex-1" />

            <div className="flex flex-wrap items-center gap-2">
              {inspectingApproved && onBackToFilm ? (
                <Button size="lg" tone="default" onClick={onBackToFilm} data-testid="storyboard-back-to-film">
                  <ArrowLeft className="h-4 w-4" aria-hidden />
                  Back to film
                </Button>
              ) : null}

              {isReview && commentCount > 0 ? (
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

              {isReview && commentCount === 0 && !inspectingApproved ? (
                <Button
                  size="lg"
                  tone="primary"
                  disabled={readOnly || busy || stop.frames.length === 0}
                  onClick={() => void onApprove()}
                  data-testid="storyboard-primary-action"
                >
                  {busy ? <Spinner /> : null}
                  No changes, make the film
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

              {isFailed ? (
                <>
                  <Button
                    size="lg"
                    tone="primary"
                    disabled={readOnly || busy}
                    onClick={() => void onRetry()}
                    data-testid="storyboard-retry"
                  >
                    {busy ? <Spinner /> : <RotateCcw className="h-4 w-4" aria-hidden />}
                    Try again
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

          {/* Honest error message from an owner action or failed draw */}
          {error ? (
            <Note tone="danger" role="alert" data-testid="storyboard-error">
              <span className="font-sans">{error}</span>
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

          {/* Non-destructive warning when script or voice changed after drawing */}
          {stop.stale?.changed ? (
            <Note tone="warn" role="status" data-testid="storyboard-stale-banner">
              <span className="font-sans">{stop.stale.message}</span>
            </Note>
          ) : null}

          {/* The stitched storyboard sheet */}
          {stop.frames.length > 0 || emptySlots > 0 ? (
            <div
              data-testid="storyboard-sheet"
              className={cn(
                "relative grid gap-[3px] overflow-hidden rounded-[10px] border-[3px] border-matte bg-matte",
                isTall
                  ? "grid-cols-2 @[520px]/film:grid-cols-3 @[760px]/film:grid-cols-4"
                  : "grid-cols-2 @[640px]/film:grid-cols-4",
              )}
            >
              {stop.frames.map((frame, index) => {
                const hasComment = Boolean(frame.comment?.text.trim());
                const waiting = pendingSet.has(frame.id);
                const isNew =
                  stop.round > 1 &&
                  frame.round === stop.round &&
                  !hasComment &&
                  !waiting &&
                  stop.state === "review";
                const isStale = staleSet.has(frame.id);
                const badgeText =
                  frame.source === "owner"
                    ? "Yours"
                    : isNew
                      ? "New"
                      : isStale
                        ? "Changed"
                        : null;

                return (
                  <button
                    key={frame.id}
                    type="button"
                    data-testid={`storyboard-tile-${frame.order}`}
                    data-frame-id={frame.id}
                    data-frame-source={frame.source}
                    data-frame-waiting={waiting ? "true" : undefined}
                    aria-label={
                      hasComment
                        ? `Picture ${frame.order}: ${frame.comment!.text}`
                        : `Picture ${frame.order}: ${frame.scriptLine || "open"}`
                    }
                    onClick={() => setOpenIndex(index)}
                    className={cn(
                      "group relative block overflow-hidden border-0 bg-matte p-0 text-left focus-visible:z-10 focus-visible:outline-offset-[-3px]",
                      isTall ? "aspect-[9/16]" : "aspect-video",
                    )}
                  >
                    <img
                      src={imageUrl(frame)}
                      alt={`Picture ${frame.order}`}
                      className={cn(
                        "block h-full w-full object-cover transition-opacity duration-150 group-hover:opacity-85",
                        waiting && "blur-[7px] saturate-[0.3]",
                      )}
                      draggable={false}
                    />
                    <span
                      aria-hidden
                      className="absolute left-1.5 top-1.5 grid h-[22px] min-w-[22px] place-items-center rounded-full bg-paper-2 px-1.5 text-xs font-bold tabular-nums text-ink shadow-frame"
                    >
                      {frame.order}
                    </span>
                    {badgeText ? (
                      <span
                        data-testid={`storyboard-badge-${frame.order}`}
                        className="absolute right-1.5 top-1.5 rounded-full bg-paper-2 px-2.5 py-0.5 text-xs font-bold text-ink shadow-frame"
                      >
                        {badgeText}
                      </span>
                    ) : null}
                    {hasComment && frame.comment?.pin && !waiting ? (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute -ml-1.5 -mt-1.5 h-3 w-3 rounded-full border-2 border-pin-ink bg-pin shadow-frame"
                        style={{ left: `${frame.comment.pin.x}%`, top: `${frame.comment.pin.y}%` }}
                      />
                    ) : null}
                    {hasComment && !waiting ? (
                      <>
                        <span
                          aria-hidden
                          className="pointer-events-none absolute inset-0 ring-4 ring-inset ring-primary"
                        />
                        <span
                          data-testid={`storyboard-caption-${frame.order}`}
                          className="absolute inset-x-0 bottom-0 truncate bg-primary px-2.5 py-1.5 text-left text-[12.5px] font-semibold text-primary-ink"
                        >
                          {frame.comment!.text}
                        </span>
                      </>
                    ) : null}
                  </button>
                );
              })}

              {Array.from({ length: emptySlots }, (_, idx) => (
                <div
                  key={`pending-${idx}`}
                  aria-hidden
                  className={cn(
                    "relative flex items-center justify-center bg-sunken-2 text-ink-soft",
                    isTall ? "aspect-[9/16]" : "aspect-video",
                  )}
                >
                  <span className="absolute left-1.5 top-1.5 grid h-[22px] min-w-[22px] place-items-center rounded-full bg-paper-2/80 px-1.5 text-xs font-bold tabular-nums text-ink shadow-frame">
                    {stop.frames.length + idx + 1}
                  </span>
                  <Spinner />
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {openIndex !== null && stop.frames[openIndex] ? (
        <StoryboardModal
          frames={stop.frames}
          index={openIndex}
          format={stop.format}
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
