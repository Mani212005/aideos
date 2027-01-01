/**
 * File Description: The Test Swim overlay over the Studio film workspace: start/changed hero with Export without checking, calm swimming fish in its time ring beside the sharp live film preview at the real checked moment, click-the-fish "See the checks" single-hero breakdown, honest signed-in agent stills chat, one-by-one problems with real pictures and team fix / jump actions, and celebration + Export + post-publish YouTube link when passed.
 * Inputs and outputs: film, renderFilm, format, preview, exportJob, testSwim hook and navigation callbacks -> interactive Test Swim overlay.
 * Used by: editor/src/App.tsx.
 */

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Eye, Flag, X } from "lucide-react";
import { deliveryFixItems } from "../../../../backend/deliveryGate";
import type { CheckStepKey, TestSwimProblem, TestSwimSnapshot } from "../../../../backend/filmCheck/testSwimTypes";
import { describeTestSwim, formatAboutTime } from "../../../../backend/filmCheck/testSwimVerdict";
import { DEFAULT_FPS } from "../../../../src/dl/defaults";
import { holdsAnyClip } from "../../../../src/dl/footageWiring";
import { filmHasTiming } from "../../../../src/dl/productionControls";
import type { Film } from "../../../../src/dl/schema";
import type { Format } from "../../formats";
import { FilmPreviewCanvas } from "../../preview/FilmPreviewCanvas";
import type { PreviewController } from "../../preview/previewController";
import type { ExportJobApi } from "../../state/useExportJob";
import type { ProjectValidation } from "../../state/useFilmProject";
import { useStudioReadOnly } from "../../state/studioAccess";
import type { TestSwimApi } from "../../state/useTestSwim";
import { formatTimecode } from "../../utils/time";
import { CheckExport } from "../CheckExport";
import { Goldfish } from "../Goldfish";
import { PostPanel } from "../posting/PostPanel";
import { YouTubePanel } from "../YouTubePanel";
import { Button, Note, cn } from "../ui";
import "./testSwim.css";

export interface TestSwimOverlayProps {
  film: Film;
  renderFilm: Film;
  format: Format;
  durationInFrames: number;
  validation: ProjectValidation;
  hasVisibleVisuals: boolean;
  preview: PreviewController;
  exportJob: ExportJobApi;
  testSwim: TestSwimApi;
  /** Starts the overlay directly with Export open (when the user clicked Export in the header). */
  exportFirst?: boolean;
  /** Increments on each header Test Swim / Export click so repeated clicks re-open the requested view. */
  exportRequestSeq?: number;
  onSeekToSec: (sec: number) => void;
  onSendFixToTeam: (problem: TestSwimProblem, prompt: string) => void;
  onOpenSettings: () => void;
  /** Sends a message to the film's chat and shows it. */
  onAsk: (text: string) => void;
  onOpenScript: () => void;
  onCalendar: () => void;
}

const STEP_TITLE: Record<CheckStepKey, string> = {
  render: "Drawing a quick preview copy",
  layout: "Watching the background stay steady",
  camera: "Checking camera moves",
  captions: "Reading captions",
  overlaps: "Checking overlaps",
  voice: "Matching voice to words",
  gate: "Checking pace and sound",
  stills: "Pulling 24 stills",
  agent: "Looking at 24 stills",
};

const VOICE_WAVE_HEIGHTS = [7, 14, 10, 18, 12, 16, 8, 15, 11, 17, 9, 13];

/** Displays skipped measured checks, failed steps, and "nobody looked at the pictures" cleanly on both Passed and Problems views. */
function CheckCaveats({ snapshot, align = "center" }: { snapshot: TestSwimSnapshot | null; align?: "center" | "left" }) {
  if (!snapshot) return null;
  const skippedMeasured = snapshot.steps.filter((s) => s.key !== "agent" && s.state === "skipped");
  const failedSteps = snapshot.steps.filter((s) => s.state === "failed");
  const noAgent = snapshot.agent.status === "no-agent";
  const agentFailed = snapshot.agent.status === "failed";
  if (!noAgent && !agentFailed && skippedMeasured.length === 0 && failedSteps.length === 0) return null;
  return (
    <div className={cn("flex w-full max-w-md flex-col gap-1.5", align === "left" ? "items-start text-left" : "items-center text-center")}>
      {noAgent ? (
        <p className="text-xs text-ink-soft" data-testid="test-swim-no-agent">
          Nobody looked at the pictures (no signed-in agent).
        </p>
      ) : agentFailed && snapshot.agent.note ? (
        <p className="text-xs text-warn" data-testid="test-swim-agent-failed">
          Pictures were not looked at: {snapshot.agent.note}
        </p>
      ) : null}
      {skippedMeasured.length > 0 || failedSteps.length > 0 ? (
        <ul className="w-full space-y-1 rounded-xl border border-line bg-paper-2 px-3.5 py-2.5 text-left text-xs text-ink-soft" data-testid="test-swim-skipped-list">
          {skippedMeasured.map((s) => (
            <li key={s.key}><strong className="text-ink">{s.label} skipped:</strong> {s.detail || "Could not run on this Mac"}</li>
          ))}
          {failedSteps.map((s) => (
            <li key={s.key}><strong className="text-danger-text">{s.label} did not finish:</strong> {s.detail || "Check failed"}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** True when the grey detail line only repeats the problem heading word for word. */
function detailRepeatsTitle(title: string, detail: string): boolean {
  const norm = (text: string) => text.trim().replace(/[.!?]+$/, "").toLowerCase();
  return !detail.trim() || norm(detail) === norm(title);
}

/** Shots that still need a clip wired before export/check can render. */
function shotsNeedingFootage(film: Film): number[] {
  const waiting: number[] = [];
  film.shots.forEach((shot, i) => {
    if (shot.needsFootage && !holdsAnyClip(shot.blocks)) waiting.push(i + 1);
  });
  return waiting;
}

/** Subtle honest overlay mark drawn on the live film ONLY when the active step has a real moment. */
function LiveStepMark({ step, hasMoment }: { step: CheckStepKey | null; hasMoment: boolean }) {
  if (!hasMoment || !step) return null;
  if (step === "captions") return <div className="ts-overlay-mark"><span className="ts-mark-caption" /></div>;
  if (step === "overlaps") return <div className="ts-overlay-mark"><span className="ts-mark-overlap" /></div>;
  if (step === "camera") return <div className="ts-overlay-mark"><span className="ts-mark-camera" /></div>;
  if (step === "voice") {
    return (
      <div className="ts-overlay-mark">
        <span className="ts-mark-voice">
          {VOICE_WAVE_HEIGHTS.map((h, i) => <i key={i} style={{ height: `${h}px` }} />)}
        </span>
      </div>
    );
  }
  return null;
}

/** The Test Swim overlay over the Studio film workspace. */
export function TestSwimOverlay({
  film,
  renderFilm,
  format,
  durationInFrames,
  validation,
  hasVisibleVisuals,
  preview,
  exportJob,
  testSwim,
  exportFirst = false,
  exportRequestSeq = 0,
  onSeekToSec,
  onSendFixToTeam,
  onOpenSettings,
  onAsk,
  onOpenScript,
  onCalendar,
}: TestSwimOverlayProps) {
  const readOnly = useStudioReadOnly();
  const { snapshot, open, minimized, setOpen, setMinimized, busyError } = testSwim;
  const [fishPop, setFishPop] = useState(false);
  const [insideOpen, setInsideOpen] = useState(false);
  const [problemIndex, setProblemIndex] = useState(0);
  const [showExportPanel, setShowExportPanel] = useState(exportFirst);
  const [showYouTube, setShowYouTube] = useState(false);

  const fps = renderFilm.fps || DEFAULT_FPS;
  const phase = snapshot?.phase ?? "idle";
  const verdict = describeTestSwim(snapshot);

  useEffect(() => {
    setShowExportPanel(exportFirst);
  }, [exportFirst, exportRequestSeq, open]);

  useEffect(() => {
    if (phase !== "running" && phase !== "waiting") setFishPop(false);
    if (phase !== "running" && phase !== "agent" && phase !== "waiting") setInsideOpen(false);
    if (phase !== "problems") setProblemIndex(0);
  }, [phase]);

  // Close with Escape when open.
  useEffect(() => {
    if (!open || minimized) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (fishPop) setFishPop(false);
      else if (insideOpen) setInsideOpen(false);
      else if (testSwim.active) setMinimized(true);
      else setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, minimized, fishPop, insideOpen, testSwim.active, setMinimized, setOpen]);

  // Keep the live sharp film preview synced to the REAL moment being checked or inspected.
  const activeMomentSec = useMemo(() => {
    if (phase === "problems") {
      const item = snapshot?.problems[Math.min(problemIndex, Math.max(0, (snapshot?.problems.length ?? 1) - 1))];
      return item?.momentSec ?? null;
    }
    return snapshot?.momentSec ?? null;
  }, [phase, snapshot, problemIndex]);

  useEffect(() => {
    if (!open || minimized || activeMomentSec === null) return;
    preview.seekToFrame(Math.max(0, Math.round(activeMomentSec * fps)));
  }, [open, minimized, activeMomentSec, fps, preview]);

  // Blocking readiness issues (footage, hidden visuals, delivery rules) checked before starting.
  const blockers = useMemo(() => {
    const list: Array<{ id: string; text: string; action?: { label: string; run: () => void } }> = [];
    if (!validation.ok) list.push({ id: "valid", text: validation.message || "Film has an invalid setting." });
    const missingClips = shotsNeedingFootage(film);
    if (missingClips.length > 0) {
      list.push({
        id: "footage",
        text: missingClips.length === 1 ? `Shot ${missingClips[0]} still needs footage.` : `${missingClips.length} shots still need footage (${missingClips.join(", ")}).`,
        action: { label: "Back to film", run: () => setOpen(false) },
      });
    }
    if (!hasVisibleVisuals) {
      list.push({ id: "lane", text: "Show a visual lane before exporting.", action: { label: "Back to film", run: () => setOpen(false) } });
    }
    for (const gap of deliveryFixItems(renderFilm, format)) {
      const { ask } = gap;
      const action = ask && !readOnly ? { label: "Ask in the chat", run: () => onAsk(ask) } : { label: "Back to film", run: () => setOpen(false) };
      list.push({ id: gap.id, text: gap.text, action });
    }
    return list;
  }, [film, renderFilm, format, validation, hasVisibleVisuals, setOpen, readOnly, onAsk]);

  const noVoice = !filmHasTiming(film);
  const firstBlocker = blockers[0] ?? null;

  if (!open || minimized) return null;

  const isWide = format === "long";
  const boxClass = cn("ts-film-box", isWide ? "wide" : "tall");
  const percent = snapshot?.percent ?? 0;
  const ringOffset = Math.round(478 * (1 - Math.max(2, percent) / 100));
  const rawEstLeft = formatAboutTime(snapshot?.estimate.seconds ?? null, " left");
  const estLeft = rawEstLeft ? capitalize(rawEstLeft) : "Working out the time";
  const estStart = formatAboutTime(snapshot?.estimate.seconds ?? null);

  const renderLiveFilm = (showStepMark: boolean) => (
    <div className={boxClass}>
      <FilmPreviewCanvas
        controller={preview}
        film={renderFilm}
        format={format}
        controls={false}
        clickToPlay={false}
        overlay={showStepMark ? <LiveStepMark step={snapshot?.activeStep ?? null} hasMoment={snapshot?.momentSec !== null} /> : undefined}
      />
      {activeMomentSec !== null ? (
        <span className="ts-film-badge">
          {formatTimecode(activeMomentSec)}
        </span>
      ) : null}
    </div>
  );

  const closeOverlay = () => {
    if (testSwim.active) setMinimized(true);
    else setOpen(false);
  };

  // 1. Missing footage / blocking delivery gaps before start or export
  if (firstBlocker && !testSwim.active && phase !== "problems") {
    return (
      <div className="ts-veil" role="dialog" aria-label="Test swim" data-testid="test-swim-overlay" onPointerDown={(e) => e.stopPropagation()}>
        <Button tone="ghost" iconOnly className="absolute right-4 top-4" aria-label="Close" onClick={closeOverlay}><X className="h-4 w-4" /></Button>
        <div className="ts-halo" data-tone="danger">
          <Goldfish job="pictures" paused className="h-24 w-24" />
          <span className="rounded-full bg-danger/15 px-3 py-1 text-xs font-semibold text-danger-text">Not finished yet</span>
          <h1 className="ts-title">Finish this before testing</h1>
          <p className="ts-sub">{firstBlocker.text}</p>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
            {firstBlocker.action ? <Button tone="primary" size="md" onClick={firstBlocker.action.run}>{firstBlocker.action.label}</Button> : null}
            <Button tone="ghost" size="md" onClick={closeOverlay}>Back to film</Button>
          </div>
        </div>
      </div>
    );
  }

  // 2. Direct Export panel (opens even while a test swim is running so owner export always goes first)
  if (showExportPanel) {
    return (
      <div className="ts-veil" role="dialog" aria-label="Export film" data-testid="test-swim-export" onPointerDown={(e) => e.stopPropagation()}>
        <Button tone="ghost" iconOnly className="absolute right-4 top-4" aria-label="Close" onClick={closeOverlay}><X className="h-4 w-4" /></Button>
        <div className="post-layout my-auto flex w-full max-w-6xl shrink-0 flex-wrap items-center justify-center gap-5 py-6 [&>.ts-halo]:order-none [&>.ts-halo]:min-w-0 [&>.ts-halo]:flex-[1_1_340px]">
        <div className="ts-halo" data-tone={verdict.fullyClean ? "ok" : undefined}>
          <Goldfish job={verdict.fullyClean ? "flow" : "review"} celebrating={verdict.fullyClean} className="h-24 w-24" />
          <h1 className="ts-title">{verdict.exportHeading}</h1>
          {testSwim.active ? (
            <p className="ts-sub">Starting an export pauses the running test swim until the export finishes.</p>
          ) : noVoice ? (
            <p className="ts-sub">
              This film has no voice yet. <button type="button" className="underline text-select-text" onClick={() => { setOpen(false); onOpenScript(); }}>Add voice in Script</button>
            </p>
          ) : (
            <p className="ts-sub">{format === "long" ? "Wide 16:9" : "Tall 9:16"} · {formatTimecode(Math.round(durationInFrames / fps))}</p>
          )}
          {readOnly ? (
            <div className="mt-2 w-full max-w-md text-left">
              <Note tone="info">Export is available in local Studio.</Note>
            </div>
          ) : (
            <CheckExport exportJob={exportJob} film={renderFilm} format={format} durationInFrames={durationInFrames} blockedReason={null} onAsk={readOnly ? undefined : onAsk} />
          )}
          <div className="mt-1 flex flex-wrap items-center justify-center gap-3 border-t border-line pt-3">
            {testSwim.active ? (
              <Button tone="ghost" size="sm" onClick={() => setShowExportPanel(false)}>Back to test swim</Button>
            ) : phase !== "passed" && !readOnly ? (
              <Button tone="ghost" size="sm" onClick={() => { setShowExportPanel(false); void testSwim.start(); }}>Run test swim first</Button>
            ) : null}
            <Button tone="ghost" size="sm" onClick={() => setShowYouTube((v) => !v)}>{showYouTube ? "Hide YouTube link" : "Link YouTube video"}</Button>
          </div>
          {showYouTube ? (
            <div className="w-full max-w-xl text-left">
              <YouTubePanel filmId={film.id} filmSeconds={Math.round(durationInFrames / fps)} readOnly={readOnly} onOpenSettings={onOpenSettings} />
            </div>
          ) : null}
        </div>
          {!readOnly && <PostPanel key={film.id} film={film.id} format={format} onCalendar={() => { closeOverlay(); onCalendar(); }} />}
        </div>
      </div>
    );
  }

  // 3. Running -> "See the checks" (measured Mac hero) OR "Agent looking" (real Gemini/Claude stills chat)
  if ((phase === "running" && insideOpen) || phase === "agent") {
    const isAgent = phase === "agent";
    const steps = snapshot?.steps ?? [];
    const doneSteps = steps.filter((s) => s.state === "done");
    const skippedSteps = steps.filter((s) => s.state === "skipped");
    const activeStep = steps.find((s) => s.state === "active");
    const pendingSteps = steps.filter((s) => s.state === "pending");

    return (
      <div className="ts-veil" role="dialog" aria-label="Checks running" data-testid="test-swim-inside" onPointerDown={(e) => e.stopPropagation()}>
        <div className="ts-shell">
          <div className="ts-top">
            <Goldfish job="review" working look={{ x: -0.65, y: 0.1 }} className="h-11 w-11" />
            <div className="font-brand text-2xl tabular-nums text-ink" data-testid="test-swim-inside-heading">
              {isAgent ? "Looking at the pictures" : estLeft}
            </div>
            <div className="ml-auto flex items-center gap-2">
              {!isAgent ? <Button tone="ghost" size="sm" onClick={() => setInsideOpen(false)}>Hide</Button> : <Button tone="ghost" size="sm" onClick={() => setMinimized(true)}>Keep editing</Button>}
              <Button size="sm" onClick={() => void testSwim.stop()}>Stop</Button>
            </div>
          </div>

          {isAgent ? (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-line bg-paper-2 px-3.5 py-2 text-xs text-ink-soft">
                {doneSteps.map((s) => (
                  <span key={s.key} className="inline-flex items-center gap-1.5">
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden />
                    <span>{s.detail || s.label}</span>
                  </span>
                ))}
                {skippedSteps.map((s) => (
                  <span key={s.key} className="inline-flex items-center gap-1.5 text-warn">
                    <span>{s.label} skipped{s.detail ? `: ${s.detail}` : ""}</span>
                  </span>
                ))}
              </div>
              <div className="ts-agent-grid">
                <div className="flex w-full flex-col items-center gap-2">
                  {snapshot?.stillsSheetUrl ? (
                    <img
                      src={snapshot.stillsSheetUrl}
                      alt="24 stills from this film"
                      className="max-h-80 w-full rounded-xl border border-line bg-matte object-contain shadow-float"
                    />
                  ) : (
                    renderLiveFilm(false)
                  )}
                  <span className="text-xs text-ink-soft">24 stills from this cut</span>
                </div>
                <div className="ts-agent-card" data-testid="test-swim-agent-chat">
                  <div className="flex items-center gap-3 border-b border-line pb-3">
                    <Goldfish job="review" working look={{ x: -0.7, y: 0 }} className="h-10 w-10 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-ink">
                        Check <span className="font-normal text-ink-soft">· {snapshot?.agent.name ?? "Agent"}{snapshot?.agent.model && snapshot.agent.model !== snapshot.agent.name ? ` (${snapshot.agent.model})` : ""}</span>
                      </div>
                      <div className="text-xs text-ink-soft">Looking at 24 stills · uses your plan</div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    {(snapshot?.agent.messages ?? []).length === 0 ? (
                      <p className="text-sm text-ink-soft">Looking over the 24 stills now...</p>
                    ) : (
                      (snapshot?.agent.messages ?? []).map((msg) => (
                        <div key={msg.id} className="ts-agent-msg">
                          <span className="font-mono text-xs text-select-text">
                            {msg.momentSec !== null ? formatTimecode(msg.momentSec) : "Note"}
                          </span>
                          <span className="flex items-center justify-between gap-2">
                            <span>{msg.text}</span>
                            {msg.kind === "flag" ? <Flag className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden /> : msg.kind === "ok" ? <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden /> : null}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="ts-hero-grid">
                {renderLiveFilm(true)}
                <div className="flex flex-col items-start gap-2.5 text-left">
                  <span className="text-xs font-semibold uppercase tracking-wider text-ink-soft">Checking now · on this Mac</span>
                  <h1 className="ts-title">{STEP_TITLE[snapshot?.activeStep ?? "render"]}</h1>
                  {snapshot?.activeDetail ? <p className="text-sm font-medium text-ink">{snapshot.activeDetail}</p> : null}
                </div>
              </div>
              <div className="ts-rail" aria-label="Check steps">
                {doneSteps.map((s) => (
                  <span key={s.key} className="inline-flex items-center gap-1.5 text-ink-soft">
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden />
                    <span>{s.label}</span>
                  </span>
                ))}
                {skippedSteps.map((s) => (
                  <span key={s.key} className="inline-flex items-center gap-1.5 text-warn" title={s.detail}>
                    <span>{s.label} skipped{s.detail ? `: ${s.detail}` : ""}</span>
                  </span>
                ))}
                {activeStep ? (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-select-text">
                    <span className="h-2 w-2 rounded-full bg-select" aria-hidden />
                    <span>{activeStep.label}</span>
                  </span>
                ) : null}
                {pendingSteps.map((s) => (
                  <span key={s.key} className="text-ink-soft/55">{s.label}</span>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  // 4. Waiting behind an active Export or another film's swim
  if (phase === "waiting") {
    return (
      <div className="ts-veil" role="dialog" aria-label="Test swim waiting" data-testid="test-swim-overlay" onPointerDown={(e) => e.stopPropagation()}>
        <div className="ts-halo" data-tone="warn">
          <Goldfish job="review" paused className="h-24 w-24" />
          <span className="rounded-full bg-warn/15 px-3 py-1 text-xs font-semibold text-warn">Waiting</span>
          <h1 className="ts-title">{snapshot?.waitReason || "Waiting to start"}</h1>
          <p className="ts-sub">An export always goes first. Test swim begins right after.</p>
          <div className="mt-2 flex items-center gap-3">
            <Button size="md" onClick={() => setMinimized(true)}>Keep editing</Button>
            <Button tone="ghost" size="md" onClick={() => void testSwim.stop()}>Stop</Button>
          </div>
        </div>
      </div>
    );
  }

  // 5. Running (Fish stays centered, sharp live film beside it without ever clipping, click fish -> "See the checks")
  if (phase === "running") {
    return (
      <div className="ts-veil" role="dialog" aria-label="Test swim running" data-testid="test-swim-running" onPointerDown={(e) => e.stopPropagation()}>
        <div className="ts-running-scene">
          <div className="ts-live-wing" aria-label="Film being checked">
            {renderLiveFilm(true)}
            <span className="text-xs font-medium text-ink-soft">{STEP_TITLE[snapshot?.activeStep ?? "render"]}</span>
          </div>

          <div className="ts-halo" style={{ maxWidth: 360 }}>
            <div className="ts-ring-wrap">
              <svg className="ts-ring" viewBox="0 0 164 164" aria-hidden>
                <circle className="ts-ring-track" cx="82" cy="82" r="76" />
                <circle className="ts-ring-prog" cx="82" cy="82" r="76" strokeDasharray="478" strokeDashoffset={ringOffset} />
              </svg>
              <div className="relative inline-flex flex-col items-center">
                {fishPop ? (
                  <div className="ts-see-pop" role="dialog" aria-label="Inspect checks">
                    <Button size="sm" onClick={() => { setFishPop(false); setInsideOpen(true); }}>
                      <Eye className="h-4 w-4" aria-hidden /> See the checks
                    </Button>
                  </div>
                ) : null}
                <button
                  type="button"
                  className="ts-fish-btn"
                  aria-expanded={fishPop}
                  aria-label="Click the fish to see the checks"
                  onClick={() => setFishPop((v) => !v)}
                >
                  <Goldfish job="review" working look={{ x: -0.75, y: 0.1 }} className="h-28 w-28" />
                </button>
              </div>
            </div>
            <h1 className="ts-title tabular-nums">{estLeft}</h1>
            <p className="ts-sub">{snapshot?.activeDetail ? `${snapshot.activeDetail} · click the fish to see inside` : "Click the fish to see what is running"}</p>
            <div className="mt-2 flex items-center gap-3">
              <Button size="md" onClick={() => setMinimized(true)}>Keep editing</Button>
              <Button tone="ghost" size="md" onClick={() => void testSwim.stop()}>Stop</Button>
            </div>
          </div>

          <div className="ts-running-spacer" aria-hidden />
        </div>
      </div>
    );
  }

  // 6. Problems (one at a time with real picture + moment, Let ... fix it, Go to m:ss)
  if (phase === "problems" && snapshot && snapshot.problems.length > 0) {
    const list = snapshot.problems;
    const idx = Math.min(problemIndex, list.length - 1);
    const problem: TestSwimProblem = list[idx];
    const blockingCount = list.filter((p) => p.blocks).length;
    const adviceCount = list.length - blockingCount;

    const handleFix = () => {
      const at = problem.momentSec !== null ? ` at ${formatTimecode(problem.momentSec)}` : "";
      const detail = problem.detail && problem.detail !== problem.title ? ` ${problem.detail}` : "";
      onSendFixToTeam(problem, `Fix this from the test swim: ${problem.title}${at}.${detail}`);
      setOpen(false);
    };

    const handleJump = () => {
      if (problem.momentSec !== null) onSeekToSec(problem.momentSec);
      setOpen(false);
    };

    return (
      <div className="ts-veil" role="dialog" aria-label="Test swim findings" data-testid="test-swim-problems" onPointerDown={(e) => e.stopPropagation()}>
        <Button tone="ghost" iconOnly className="absolute right-4 top-4" aria-label="Close" onClick={() => setOpen(false)}><X className="h-4 w-4" /></Button>
        <div className="ts-shell">
          <div className="ts-hero-grid">
            {problem.stillUrl ? (
              <div className={boxClass}>
                <img src={problem.stillUrl} alt={problem.title} className="h-full w-full object-contain" />
                {problem.momentSec !== null ? <span className="ts-film-badge">{formatTimecode(problem.momentSec)}</span> : null}
              </div>
            ) : (
              renderLiveFilm(false)
            )}
            <div className="flex flex-col items-start gap-3 text-left">
              <div className="flex items-center gap-3">
                <Goldfish job={problem.fixJob} look={{ x: -0.6, y: 0 }} className="h-14 w-14" />
                <span className={cn("rounded-full px-3 py-1 text-xs font-semibold", problem.blocks ? "bg-danger/15 text-danger-text" : "bg-warn/15 text-warn")}>
                  {problem.blocks ? "Fix before export" : "Advice · won't stop export"}
                </span>
              </div>
              <h1 className="ts-title" style={{ fontSize: "clamp(24px, 2.4vw, 34px)" }}>{problem.title}</h1>
              {detailRepeatsTitle(problem.title, problem.detail) ? null : <p className="ts-sub">{problem.detail}</p>}
              <div className="mt-1 flex flex-wrap items-center gap-2.5">
                {!readOnly ? <Button tone="primary" size="md" onClick={handleFix}>{problem.fixLabel}</Button> : null}
                {problem.momentSec !== null ? <Button size="md" onClick={handleJump}>Go to {formatTimecode(problem.momentSec)}</Button> : null}
                {blockingCount === 0 ? <Button tone="ghost" size="md" onClick={() => setShowExportPanel(true)}>Export anyway</Button> : null}
              </div>
              {list.length > 1 ? (
                <div className="mt-2 flex w-full items-center justify-between border-t border-line pt-3">
                  <span className="text-xs tabular-nums text-ink-soft">
                    {idx + 1} of {list.length} · {blockingCount} to fix{adviceCount > 0 ? `, ${adviceCount} advice` : ""}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button tone="ghost" size="xs" iconOnly aria-label="Previous problem" onClick={() => setProblemIndex((idx - 1 + list.length) % list.length)}><ChevronLeft className="h-4 w-4" /></Button>
                    <Button tone="ghost" size="xs" iconOnly aria-label="Next problem" onClick={() => setProblemIndex((idx + 1) % list.length)}><ChevronRight className="h-4 w-4" /></Button>
                  </div>
                </div>
              ) : null}
              <CheckCaveats snapshot={snapshot} align="left" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 7. Passed (uses the same single verdict as header and export panel; never says "Ready" beside skipped/failed checks)
  if (phase === "passed") {
    return (
      <div className="ts-veil" role="dialog" aria-label="Test swim passed" data-testid="test-swim-passed" onPointerDown={(e) => e.stopPropagation()}>
        <Button tone="ghost" iconOnly className="absolute right-4 top-4" aria-label="Close" onClick={() => setOpen(false)}><X className="h-4 w-4" /></Button>
        <div className="ts-halo" data-tone={verdict.headerTone === "warn" ? "warn" : "ok"}>
          <Goldfish job={verdict.fullyClean ? "flow" : "review"} celebrating={verdict.fullyClean} className="h-28 w-28" />
          <span className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold", verdict.headerTone === "warn" ? "bg-warn/15 text-warn" : "bg-success/15 text-success")}>
            {verdict.headerTone === "ok" ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
            {verdict.pill}
          </span>
          <h1 className="ts-title">{verdict.heading}</h1>
          <p className="ts-sub">
            {format === "long" ? "Wide 16:9" : "Tall 9:16"} · {verdict.fullyClean ? "every measured check and stills look passed." : "measured checks ran on this Mac."}
          </p>
          <CheckCaveats snapshot={snapshot} />
          {readOnly ? (
            <div className="mt-2 w-full max-w-md text-left">
              <Note tone="info">Export is available in local Studio.</Note>
            </div>
          ) : (
            <CheckExport exportJob={exportJob} film={renderFilm} format={format} durationInFrames={durationInFrames} blockedReason={null} onAsk={readOnly ? undefined : onAsk} />
          )}
          <div className="mt-1 flex w-full max-w-xs justify-center border-t border-line pt-3">
            <Button tone="ghost" size="sm" onClick={() => setShowYouTube((v) => !v)}>
              {showYouTube ? "Hide YouTube link" : "Published? Link YouTube video"}
            </Button>
          </div>
          {showYouTube ? (
            <div className="w-full max-w-xl text-left">
              <YouTubePanel filmId={film.id} filmSeconds={Math.round(durationInFrames / fps)} readOnly={readOnly} onOpenSettings={onOpenSettings} />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // 8. Stopped / Mac slept / Failed (low disk, etc.)
  if (phase === "stopped" || phase === "slept" || phase === "failed") {
    const title = phase === "slept" ? "Stopped because your Mac slept" : phase === "stopped" ? "Test swim stopped" : "Could not run test swim";
    const sub = phase === "stopped"
      ? "Stopped cleanly. Nothing in your film changed."
      : snapshot?.error || "Temporary files were cleaned up. Start again whenever you are ready.";
    return (
      <div className="ts-veil" role="dialog" aria-label="Test swim status" data-testid="test-swim-overlay" onPointerDown={(e) => e.stopPropagation()}>
        <Button tone="ghost" iconOnly className="absolute right-4 top-4" aria-label="Close" onClick={() => setOpen(false)}><X className="h-4 w-4" /></Button>
        <div className="ts-halo" data-tone={phase === "failed" ? "danger" : "warn"}>
          <Goldfish job="review" paused className="h-24 w-24" />
          <h1 className="ts-title">{title}</h1>
          <p className="ts-sub">{sub}</p>
          <div className="mt-2 flex items-center gap-3">
            {!readOnly ? <Button tone="primary" size="md" onClick={() => void testSwim.start()}>Run test swim</Button> : null}
            <Button tone="ghost" size="md" onClick={() => setOpen(false)}>Back to film</Button>
          </div>
        </div>
      </div>
    );
  }

  // 9. Ready / Changed since check (default entry)
  const stale = phase === "stale";
  const staleNote = stale ? (snapshot?.error || "Changed since the check. Take a fresh test swim before exporting.") : null;
  return (
    <div className="ts-veil" role="dialog" aria-label="Test swim" data-testid="test-swim-overlay" onPointerDown={(e) => e.stopPropagation()}>
      <Button tone="ghost" iconOnly className="absolute right-4 top-4" aria-label="Close" onClick={() => setOpen(false)}><X className="h-4 w-4" /></Button>
      <div className="ts-halo" data-tone={stale ? "warn" : undefined}>
        <Goldfish job="review" className="h-28 w-28" />
        {stale ? <span className="rounded-full bg-warn/15 px-3 py-1 text-xs font-semibold text-warn" data-testid="test-swim-stale-badge">Changed since the check</span> : null}
        <h1 className="ts-title">{stale ? "Take a fresh test swim?" : "Ready for a test swim?"}</h1>
        <p className="ts-sub">
          {staleNote
            ? (estStart ? `${staleNote} (${estStart})` : staleNote)
            : (estStart ? <>Checks every cut, caption, and still · <strong>{estStart}</strong>.</> : "Checks every cut, caption, and still.")}
        </p>
        {busyError ? <Note tone="warn">{busyError}</Note> : null}
        <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
          {!readOnly ? (
            <Button tone="primary" size="md" className="rounded-full px-6" onClick={() => void testSwim.start()} data-testid="start-test-swim">
              {stale ? "Run test swim again" : "Start test swim"}
            </Button>
          ) : null}
          <Button tone="ghost" size="md" onClick={() => setShowExportPanel(true)} data-testid="export-without-checking">
            Export without checking
          </Button>
        </div>
      </div>
    </div>
  );
}
