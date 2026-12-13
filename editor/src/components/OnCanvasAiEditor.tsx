/**
 * File Description: Model-Driven AI Video Editor Panel Component (Phase 2).
 * Replaces hardcoded regex heuristics with a model-driven planning and execution workflow.
 * Allows users to request edits in natural language, reviews the generated natural-language
 * plan and discrete EditOp checklist (dry-run-then-apply), and commits changes as a single undo step.
 * Inputs and outputs: user prompt and selected element -> AI editing prompt popover.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import React, { useState, useMemo, useRef, useLayoutEffect } from "react";
import { Sparkles, Check, X, Loader2, ArrowRight, Wand2 } from "lucide-react";
import { readableInkOn } from "../../../src/dl/endCardLayout";
import type { Film } from "../../../src/dl/schema";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../../src/dl/convertFilm";
import { applyEditProgram } from "../../../backend/editPlanner/interpreter";
import type { EditOp } from "../../../backend/editPlanner/schema";
import type { EditContext } from "../../../backend/editContext/buildEditContext";
import { useFilmSave } from "../state/FilmSaveContext";

interface OnCanvasAiEditorProps {
  film: Film;
  onUpdateFilm: (updatedFilm: Film) => void;
  accent?: string;
  folded?: boolean;
  /** Caption box in preview-host pixels, used to tell whether the open panel would sit on the caption. */
  avoidRect?: { left: number; top: number; width: number; height: number } | null;
  /** True while the pointer or keyboard focus is on the caption: the panel then yields by collapsing to its header. */
  yieldToCaption?: boolean;
}

/** Corner inset of the anchored panel and breathing room kept around the caption, in pixels. */
const PANEL_INSET = 16;
const CAPTION_CLEARANCE = 8;
/** Expanded height assumed until the panel has been measured open once. */
const EXPANDED_HEIGHT_ESTIMATE = 170;

interface PlannedState {
  request: string;
  plan: string;
  ops: EditOp[];
  warnings: string[];
  context?: EditContext;
}

/** Formats an EditOp into a readable summary for the operations checklist. */
function describeEditOp(op: EditOp): string {
  switch (op.op) {
    case "add_text_overlay":
      return `Text Overlay: "${op.text}" at ${op.startSec.toFixed(1)}s - ${op.endSec.toFixed(1)}s (${op.position || "bottom"})`;
    case "add_lower_third":
      return `Lower Third: "${op.title}"${op.subtitle ? ` / "${op.subtitle}"` : ""} at ${op.startSec.toFixed(1)}s - ${op.endSec.toFixed(1)}s`;
    case "add_slide":
      return `Slide: ${op.visualDirection || "Visual graphic"} at ${op.startSec.toFixed(1)}s - ${op.endSec.toFixed(1)}s`;
    case "add_caption_track":
      return `Caption Track: ${op.style || "kinetic"} style${op.fromSec !== undefined ? ` from ${op.fromSec}s` : ""}`;
    case "remove_fillers":
      return `Remove Fillers: scope=${typeof op.scope === "object" ? "custom range" : op.scope || "all"}`;
    case "remove_dead_air":
      return `Remove Dead Air: minSilence=${op.minSilenceSec ?? 0.6}s, gap=${op.targetGapSec ?? 0.1}s`;
    case "trim_range":
      return `Trim Range: ${op.fromSec.toFixed(1)}s - ${op.toSec.toFixed(1)}s`;
    case "split_at":
      return `Split: at ${op.atSec.toFixed(1)}s${op.clipId ? ` on ${op.clipId}` : ""}`;
    case "move_clip":
      return `Move Clip: "${op.clipId}" to ${op.toSec.toFixed(1)}s`;
    case "set_clip_speed":
      return `Set Speed: "${op.clipId}" factor=${op.factor}x`;
    case "set_volume":
      return `Set Volume: ${op.clipId ? `clip "${op.clipId}"` : `lane "${op.laneId}"`} = ${(op.volume * 100).toFixed(0)}%`;
    case "mute_lane":
      return `${op.muted !== false ? "Mute" : "Unmute"} Lane: "${op.laneId}"`;
    case "hide_lane":
      return `${op.hidden !== false ? "Hide" : "Show"} Lane: "${op.laneId}"`;
    case "set_caption_placement":
      return `Place ${op.format === "long" ? "Wide" : "Reel"} captions (${op.scope.kind === "film" ? "whole film" : op.scope.shotId})`;
    case "set_accent":
      return `Set Accent Color: ${op.hex}`;
    case "set_theme":
      return `Update Theme Configuration`;
    case "reorder_segments":
      return `Reorder Segments: ${op.order.length} clips`;
    default: {
      // Every EditOp kind has a case above, so this only runs for a kind added without one.
      const unhandled: never = op;
      return (unhandled as { op: string }).op;
    }
  }
}

export const OnCanvasAiEditor: React.FC<OnCanvasAiEditorProps> = ({
  film,
  onUpdateFilm,
  accent,
  folded = false,
  avoidRect = null,
  yieldToCaption = false,
}) => {
  const saveFilm = useFilmSave();
  // The film supplies the Plan fill. Pick its most legible ink independently of the chrome theme.
  const planStyle = useMemo(() => {
    if (!accent) return undefined;
    const tokens = getComputedStyle(document.documentElement);
    const inks = ["--nb-primary-ink", "--nb-on-bright"].map((key) => tokens.getPropertyValue(key).trim());
    return { backgroundColor: accent, color: readableInkOn(accent, inks) };
  }, [accent]);
  const [promptInput, setPromptInput] = useState<string>("");
  const [isPlanning, setIsPlanning] = useState<boolean>(false);
  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [plannedState, setPlannedState] = useState<PlannedState | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ text: string; isError?: boolean } | null>(null);
  const [isExpanded, setIsExpanded] = useState<boolean>(true);
  const panelRef = useRef<HTMLDivElement>(null);
  const openSize = useRef({ w: 0, h: 0 });
  const [coversCaption, setCoversCaption] = useState(false);
  // A review in progress outranks yielding, so Apply never disappears mid-plan.
  const reviewing = plannedState !== null || isPlanning;
  const expanded = isExpanded && !folded && !(coversCaption && yieldToCaption && !reviewing);

  // Judges overlap by the open footprint, so collapsing to yield to the caption cannot change the answer and flip back and forth.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const parent = panel?.offsetParent;
    if (!panel || !parent || folded) return;
    if (expanded) openSize.current = { w: panel.offsetWidth, h: panel.offsetHeight };
    const w = openSize.current.w || panel.offsetWidth;
    const h = openSize.current.h || EXPANDED_HEIGHT_ESTIMATE;
    const right = parent.clientWidth - PANEL_INSET;
    const bottom = parent.clientHeight - PANEL_INSET;
    const covers =
      !!avoidRect &&
      right - w < avoidRect.left + avoidRect.width + CAPTION_CLEARANCE &&
      right > avoidRect.left - CAPTION_CLEARANCE &&
      bottom - h < avoidRect.top + avoidRect.height + CAPTION_CLEARANCE &&
      bottom > avoidRect.top - CAPTION_CLEARANCE;
    setCoversCaption(covers);
  }, [avoidRect, folded, expanded, plannedState, statusMessage]);

  // Suggested prompt chips for quick actions
  const suggestionChips = useMemo(() => [
    "Remove filler words",
    "Trim dead air",
    "Add title overlay at start",
    "Mute footage audio",
  ], []);

  /** Requests an edit plan from the server endpoint /api/ai-edit. */
  const handlePlanEdits = async (requestText?: string) => {
    const query = (requestText || promptInput).trim();
    if (!query || isPlanning) return;

    setIsPlanning(true);
    setStatusMessage(null);
    setPlannedState(null);

    try {
      const res = await fetch("/api/ai-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          film,
          request: query,
          dryRun: true,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to plan edits");
      }

      setPlannedState({
        request: query,
        plan: data.plan,
        ops: data.ops || [],
        warnings: data.warnings || [],
        context: data.context,
      });
    } catch (err: unknown) {
      setStatusMessage({
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      setIsPlanning(false);
    }
  };

  /** Applies the approved edit plan via the pure interpreter, commits a single undo step, and confirms once it is saved and logged. */
  const handleApplyPlan = async () => {
    if (!plannedState || isApplying) return;

    setIsApplying(true);
    setStatusMessage(null);

    try {
      const layered = convertFilmToLayeredFilm(film);
      const result = applyEditProgram(layered, plannedState.ops, plannedState.context);

      if (result.rejected.length > 0) {
        const firstRej = result.rejected[0];
        setStatusMessage({
          text: `Application rejected: ${firstRej.reason}`,
          isError: true,
        });
        return;
      }

      const updatedFilm = convertLayeredFilmToFilm(result.film, film);
      onUpdateFilm(updatedFilm);

      // The save and the provenance record both finish before the edit is reported as applied, so the
      // confirmation never runs ahead of what is on disk.
      const [saved, logFailure] = await Promise.all([
        saveFilm(updatedFilm, "On-canvas AI edit"),
        fetch("/api/edit-log", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filmId: film.id,
            request: plannedState.request || promptInput || "Applied AI edit",
            plan: plannedState.plan,
            ops: plannedState.ops,
            attempts: 1,
            dryRun: false,
            source: "studio",
            warnings: plannedState.warnings,
          }),
        }).then(
          (res) => (res.ok ? null : `edit log returned ${res.status}`),
          (err: unknown) => (err instanceof Error ? err.message : String(err)),
        ),
      ]);

      setStatusMessage(
        !saved.ok
          ? { text: `Applied AI edit, but it is not saved yet: ${saved.reason}`, isError: true }
          : logFailure
            ? { text: `Applied AI edit, but it was not recorded in the edit log: ${logFailure}`, isError: true }
            : { text: "Applied AI edit successfully!", isError: false },
      );
      setPlannedState(null);
      setPromptInput("");
    } catch (err: unknown) {
      setStatusMessage({
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      setIsApplying(false);
    }
  };

  /** Cancels and discards the current planned edit state. */
  const handleDiscardPlan = () => {
    setPlannedState(null);
    setStatusMessage(null);
  };

  return (
    <div ref={panelRef} data-ai-editor-panel className={folded ? "hidden" : "absolute bottom-4 right-4 z-40 max-w-lg w-full flex flex-col font-sans"}>
      {/* Container Box */}
      <div className="bg-paper-2 border border-line rounded-lg overflow-hidden flex flex-col">
        {/* Header Bar */}
        <div className="flex items-center justify-between px-3 py-2 bg-sunken border-b border-line">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-ink" style={{ color: accent || "var(--nb-select)" }} />
            <span className="font-mono text-xs font-semibold text-ink tracking-tight">
              AI Video Editor
            </span>
          </div>
          <button
            type="button"
            aria-label={expanded ? "Fold AI editor" : "Expand AI editor"}
            disabled={folded}
            onClick={() => setIsExpanded(!isExpanded)}
            className="font-mono text-xs text-ink hover:underline font-semibold"
          >
            {expanded ? "Minimize" : "Expand"}
          </button>
        </div>

        {expanded && (
          <div className="p-3 flex flex-col gap-3 bg-paper-2">
            {/* Suggestion Chips */}
            {!plannedState && (
              <div className="flex flex-wrap gap-1.5">
                {suggestionChips.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => {
                      setPromptInput(chip);
                      void handlePlanEdits(chip);
                    }}
                    disabled={isPlanning}
                    className="text-xs font-mono px-2 py-1 bg-paper border border-line rounded hover:bg-sunken text-ink transition-colors disabled:opacity-50"
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            )}

            {/* Prompt Input Form */}
            {!plannedState && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handlePlanEdits();
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  placeholder="Ask AI to edit (e.g. 'remove filler words and trim dead air')..."
                  disabled={isPlanning}
                  className="flex-1 px-3 py-1.5 bg-paper-3 border border-line rounded font-mono text-xs text-ink placeholder:text-ink-mute focus:outline-none focus:ring-2 focus:ring-select"
                />
                <button
                  type="submit"
                  disabled={isPlanning || !promptInput.trim()}
                  className="px-3 py-1.5 bg-select text-select-ink border border-line rounded font-mono text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50 transition-opacity"
                  style={planStyle}
                >
                  {isPlanning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <>
                      Plan <ArrowRight className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              </form>
            )}

            {/* Generated Plan Review Surface (Dry-run-then-apply) */}
            {plannedState && (
              <div className="flex flex-col gap-2.5 p-3 bg-paper border border-line rounded">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold text-ink flex items-center gap-1.5">
                    <Wand2 className="w-3.5 h-3.5" /> Planned Changes ({plannedState.ops.length} ops)
                  </span>
                  <button
                    type="button"
                    onClick={handleDiscardPlan}
                    className="p-1 text-ink hover:bg-sunken rounded"
                    title="Discard Plan"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Natural language summary paragraph */}
                <p className="text-xs text-ink font-sans leading-relaxed bg-paper-2 p-2 border border-line rounded">
                  {plannedState.plan}
                </p>

                {/* Checklist of operations */}
                <div className="max-h-36 overflow-y-auto flex flex-col gap-1 pr-1">
                  {plannedState.ops.map((op, idx) => (
                    <div
                      key={idx}
                      className="text-xs font-mono px-2 py-1 bg-paper-3 border border-line rounded flex items-center gap-2 text-ink"
                    >
                      <Check className="w-3 h-3 text-success shrink-0" />
                      <span className="truncate">{describeEditOp(op)}</span>
                    </div>
                  ))}
                </div>

                {/* Action Controls */}
                <div className="flex items-center justify-end gap-2 pt-1 border-t border-line">
                  <button
                    type="button"
                    onClick={handleDiscardPlan}
                    disabled={isApplying}
                    className="px-3 py-1 bg-paper border border-line rounded font-mono text-xs font-semibold text-ink hover:bg-sunken"
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApplyPlan()}
                    disabled={isApplying}
                    className="px-3 py-1 bg-success text-select-ink border border-line rounded font-mono text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
                  >
                    {isApplying ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" /> Apply Edits
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Status Message Notification */}
            {statusMessage && (
              <div
                className={`text-xs font-mono px-2.5 py-1.5 border border-line rounded flex items-center justify-between ${
                  statusMessage.isError ? "bg-danger text-select-ink" : "bg-success text-select-ink"
                }`}
              >
                <span>{statusMessage.text}</span>
                <button
                  type="button"
                  onClick={() => setStatusMessage(null)}
                  className="ml-2 hover:opacity-75 font-semibold"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
