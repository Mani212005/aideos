/**
 * File Description: Check lens for Aideos Studio. One answer to "can this film go out": the state of the film (Draft, Fail, Pass, Old, OK), the measured safety gates and advisory judge status from acceptance.json, a fix list, and Export in the same lens (Export, Start, Cancel, Download). It replaces the Review charts, the Critique studio and the Export dialog. The fix list holds what refuses an export (footage, a hidden visual lane, missing music, sound effects or end card) and what a director can still fix (no voice, failed gates), so Export and the list never disagree.
 * Inputs and outputs: film, film on screen, format, validation and the export job -> the Check lens with the gate list, fix list and Export controls.
 * Used by: editor/src/App.tsx.
 */

import { filmHasTiming } from "../../../src/dl/productionControls";
import { useStudioReadOnly } from "../state/studioAccess";
import { useMemo } from "react";
import type { Film } from "../../../src/dl/schema";
import { holdsAnyClip } from "../../../src/dl/footageWiring";
import { deliveryFixItems } from "../../../backend/deliveryGate";
import type { CheckResult, CheckView } from "../../../backend/filmAcceptance/checkView";
import type { ProjectValidation } from "../state/useFilmProject";
import { useAcceptanceCheck } from "../state/useAcceptanceCheck";
import type { ExportJobApi } from "../state/useExportJob";
import { CheckExport } from "../components/CheckExport";
import { StateChip } from "../components/StateChip";
import { YouTubePanel } from "../components/YouTubePanel";
import { Button, Note, Panel, PanelBody, PanelHeader, Skeleton, SkeletonRows, cn } from "../components/ui";

/** The lens a fix item opens. */
export type CheckTarget = "script" | "look" | "cut";

export interface CheckStageProps {
  /** The open film, as the shots and the voice are read from it. */
  film: Film;
  /** The film the preview plays and the export renders; the verdict is read for exactly this film. */
  renderFilm: Film;
  format: "long" | "reel";
  /** Whether the selected format has its own voice or authored shot clock ready to export. */
  formatReady?: boolean;
  durationInFrames: number;
  validation: ProjectValidation;
  hasVisibleVisuals: boolean;
  exportJob: ExportJobApi;
  onGoTo: (target: CheckTarget) => void;
  onRecord?: () => void;
}

/** One line of the fix list. A blocking item refuses Export. */
interface FixItem {
  id: string;
  text: string;
  blocks: boolean;
  detail?: string;
  go?: { target: CheckTarget; label: string };
}

const RESULT_TEXT: Record<CheckResult, string> = {
  pass: "Pass",
  fail: "Fail",
  none: "Not run",
};
const RESULT_DOT: Record<CheckResult, string> = {
  pass: "bg-success",
  fail: "bg-danger",
  none: "bg-ink-mute",
};
const RESULT_TEXT_CLASS: Record<CheckResult, string> = {
  pass: "text-success",
  fail: "font-semibold text-danger",
  none: "text-ink-soft",
};

/** The shots that still wait for a clip: they need footage and hold no clip block with a source. */
export function shotsNeedingFootage(film: Film): number[] {
  const waiting: number[] = [];
  film.shots.forEach((s, i) => {
    if (s.needsFootage && !holdsAnyClip(s.blocks)) waiting.push(i + 1);
  });
  return waiting;
}

/** Plural of "shot" with its verb, for example "1 shot needs footage." */
function footageText(count: number): string {
  return count === 1 ? "1 shot needs footage." : `${count} shots need footage.`;
}

/** The short line beside the state chip. */
function verdictHint(view: CheckView): string {
  const failed = view.gates.filter((g) => g.result === "fail").length;
  switch (view.state) {
    case "draft":
      return "Not checked.";
    case "old":
      return "Film changed. Check again.";
    case "fail":
      if (failed > 0) return "Gates fail.";
      return "Check failed.";
    case "pass":
      return "Measured gates pass.";
    case "ok":
      return "Accepted.";
  }
}

/** The Check lens: verdict, gates, fix list and Export. */
export function CheckStage({ film, renderFilm, format, formatReady, durationInFrames, validation, hasVisibleVisuals, exportJob, onGoTo, onRecord }: CheckStageProps) {
  const readOnly = useStudioReadOnly();
  const load = useAcceptanceCheck(renderFilm, format);
  const view = load.status === "ready" ? load.view : null;
  const hasFormatVoice = formatReady ?? filmHasTiming(renderFilm);

  const items = useMemo<FixItem[]>(() => {
    const list: FixItem[] = [];
    if (!hasFormatVoice) {
      list.push({
        id: "voice",
        text: format === "long" ? "The wide film has no voice yet." : "The Short has no voice yet.",
        blocks: true,
        go: { target: "script", label: "Script" },
      });
    }
    if (!validation.ok)
      list.push({
        id: "valid",
        text: "Film is not valid.",
        blocks: false,
        detail: validation.message,
      });
    const waiting = shotsNeedingFootage(film);
    if (waiting.length > 0) {
      list.push({
        id: "footage",
        text: footageText(waiting.length),
        blocks: true,
        detail: waiting.join(", "),
        go: { target: "look", label: "Look" },
      });
    }
    if (!hasVisibleVisuals)
      list.push({
        id: "lane",
        text: "Show a visual lane.",
        blocks: true,
        go: { target: "cut", label: "Film" },
      });
    list.push(...deliveryFixItems(renderFilm, format));
    const failed = (view?.gates ?? []).filter((g) => g.result === "fail");
    if (failed.length > 0) {
      list.push({
        id: "gates",
        text: failed.length === 1 ? "1 gate fails." : `${failed.length} gates fail.`,
        blocks: false,
        detail: failed.map((g) => g.label).join(", "),
      });
    }
    if (renderFilm.voiceover?.src && view?.voice?.checked === false)
      list.push({ id: "voice-check", text: "Voice not checked against the script.", blocks: false, detail: view.voice.detail });
    if (renderFilm.voiceover?.src && view?.voice?.listenTo)
      list.push({ id: "voice-names", text: "Check this word in the voice.", blocks: false, detail: view.voice.listenTo });
    return list;
  }, [film, renderFilm, format, hasFormatVoice, hasVisibleVisuals, validation, view]);

  // Export is refused for the first blocking item, with its own words.
  const blocking = items.find((i) => i.blocks);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-workspace">
      <div className="flex w-full max-w-[1040px] flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2" data-testid="check-verdict">
          {view ? (
            <>
              <StateChip state={view.state} />
              <span className="font-sans text-sm text-ink">{verdictHint(view)}</span>
            </>
          ) : load.status === "unavailable" ? (
            <Note tone="warn">Check did not load. Reload the page.</Note>
          ) : (
            <Skeleton className="h-6 w-48" label="Loading checks..." />
          )}
          <span className="ml-auto font-mono text-xs text-ink-soft">{format === "long" ? "16:9" : "9:16"}</span>
        </div>

        <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
          <Panel>
            <PanelHeader title="Gates" />
            <PanelBody scroll={false} className="p-0">
              {load.status === "loading" && <div className="p-panel"><SkeletonRows rows={4} /></div>}
              <ul data-testid="check-gates">
                {(view?.gates ?? []).map((gate) => (
                  <li key={gate.key} className="flex items-center gap-3 border-b border-line px-panel py-2 last:border-b-0">
                    <span className={cn("h-2 w-2 shrink-0 rounded-full", RESULT_DOT[gate.result])} aria-hidden />
                    <span className="font-sans text-sm text-ink">{gate.label}</span>
                    <span className={cn("ml-auto font-mono text-xs", RESULT_TEXT_CLASS[gate.result])}>{RESULT_TEXT[gate.result]}</span>
                  </li>
                ))}
                {view ? (
                  <li className="flex items-center gap-3 border-b border-line px-panel py-2 last:border-b-0" data-testid="check-judge">
                    <span className={cn("h-2 w-2 shrink-0 rounded-full", RESULT_DOT.none)} aria-hidden />
                    <span className="font-sans text-sm text-ink">Judge</span>
                    <span className={cn("ml-auto font-mono text-xs", RESULT_TEXT_CLASS.none)}>
                      {view.judge.status === "judged" ? "Judged (advisory)" : "Not judged"}
                    </span>
                  </li>
                ) : null}
              </ul>
            </PanelBody>
          </Panel>

          <div className="flex min-w-0 flex-col gap-3">
            {items.length > 0 ? (
              <Panel>
                <PanelHeader title="Fix" />
                <PanelBody scroll={false} className="p-0">
                  <ul data-testid="check-fix">
                    {items.map((item) => (
                      <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-panel py-2 last:border-b-0">
                        <span className="font-sans text-sm font-semibold text-ink">{item.text}</span>
                        {item.detail ? <span className="min-w-0 break-words font-mono text-xs text-ink-soft">{item.detail}</span> : null}
                        {item.id === "voice" && onRecord && !readOnly ? (
                          <Button size="xs" className="ml-auto" onClick={onRecord}>
                            Record
                          </Button>
                        ) : item.go ? (
                          <Button size="xs" className="ml-auto" onClick={() => onGoTo(item.go!.target)}>
                            {item.go.label}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </PanelBody>
              </Panel>
            ) : null}

            <Panel>
              <PanelHeader title="Export" />
              <PanelBody scroll={false}>
                {readOnly ? (
                  <Note tone="info">Export is available in local Studio.</Note>
                ) : (
                  <CheckExport
                    exportJob={exportJob}
                    film={renderFilm}
                    format={format}
                    durationInFrames={durationInFrames}
                    blockedReason={blocking?.text ?? null}
                  />
                )}
              </PanelBody>
            </Panel>
          </div>
        </div>
        <YouTubePanel filmId={film.id} filmSeconds={film.shots.reduce((sum, shot) => sum + shot.dur, 0)} readOnly={readOnly} />
      </div>
    </div>
  );
}
