/**
 * File Description: The one line at the top of the Studio: Films link, the open film title with always-visible Film and Script tabs, the shape of the film, undo, saving, Settings gear, Test swim button with live status, and Export.
 * Inputs and outputs: the open film's project, active stage, format, Test Swim state, Settings handler, and Export job -> the header.
 * Used by: editor/src/App.tsx.
 */

import { Download, History, Loader2, MessageSquare, Save, Settings, Undo2 } from "lucide-react";
import type { ExportJobSnapshot } from "../../../../backend/exportJobTypes";
import type { TestSwimSnapshot } from "../../../../backend/filmCheck/testSwimTypes";
import type { FilmProject } from "../../state/useFilmProject";
import type { Undo } from "../../state/useUndo";
import { FORMATS, type Format } from "../../formats";
import { describeTestSwim } from "../../../../backend/filmCheck/testSwimVerdict";
import { GoldfishMini } from "../Goldfish";
import { Button, SegmentedTabs, Spinner, cn } from "../ui";
import { Brand } from "./Brand";
import type { Stage } from "./StudioPath";
import type { PaperScriptUndo } from "../paper/usePaperScripts";

/** What each shape is called. */
const SHAPES: Record<Format, { label: string; ariaLabel: string }> = {
  long: { label: "Wide", ariaLabel: "Wide" },
  reel: { label: "Tall", ariaLabel: "Tall, for Reels and Shorts" },
};

const FILM_TABS: ReadonlyArray<{ value: Stage; label: string; title: string }> = [
  { value: "script", label: "Script", title: "The words and the voice" },
  { value: "storyboard", label: "Storyboard", title: "Key pictures before the film" },
  { value: "cut", label: "Film", title: "Watch, comment, change" },
];

export interface StudioHeaderProps {
  project: FilmProject;
  undo: Undo;
  scriptUndo?: PaperScriptUndo | null;
  stage: Stage | "films";
  readOnly: boolean;
  format: Format;
  /** True once the film can be watched. */
  made: boolean;
  /** True where the shape of the film can be chosen. */
  hasShape: boolean;
  onFormat: (format: Format) => void;
  /** Who works in the chat, shown where the chat itself is not on screen; null while it is. */
  talk: { name: string; tone: string; title: string; onOpen: () => void } | null;
  /** The chat has its own button on the left of this screen; only a phone keeps the one up here. */
  chatAside?: boolean;
  swimSnapshot: TestSwimSnapshot | null;
  swimActive: boolean;
  swimOpen: boolean;
  onTestSwim: () => void;
  settingsOpen: boolean;
  onSettings: () => void;
  /** Saved Versions Side Shelf toggle shown on the Film page. */
  versionsOpen?: boolean;
  versionsCount?: number;
  onVersions?: () => void;
  exportJob: ExportJobSnapshot | null;
  exporting: boolean;
  /** Plain reason why Export is disabled right now (for example no voice yet or script awaiting approval), or null when allowed. */
  exportDisabledReason?: string | null;
  /** Quiet mark on the Storyboard tab when something is new while the owner is on another tab. */
  storyboardHasNew?: boolean;
  onExport: () => void;
  onOpen: (stage: Stage | "films") => void;
  onFrontPage: () => void;
}

/** The header. */
export function StudioHeader({
  project,
  undo,
  scriptUndo,
  stage,
  readOnly,
  format,
  made,
  hasShape,
  onFormat,
  talk,
  chatAside,
  swimSnapshot,
  swimActive,
  swimOpen,
  onTestSwim,
  settingsOpen,
  onSettings,
  versionsOpen = false,
  versionsCount = 0,
  onVersions,
  exportJob,
  exporting,
  exportDisabledReason = null,
  storyboardHasNew = false,
  onExport,
  onOpen,
  onFrontPage,
}: StudioHeaderProps) {
  const home = stage === "films";
  const hasFilm = project.filmIds.length > 0 && project.filmIds.includes(project.film.id);
  const useScriptUndo = stage === "script" && Boolean(scriptUndo?.canUndo) && !readOnly;
  const canUndoNow = hasFilm && (useScriptUndo || Boolean(undo.next));
  const undoTitle = useScriptUndo
    ? scriptUndo?.label ? `Undo "${scriptUndo.label}"` : "Undo"
    : undo.next?.name ? `Undo "${undo.next.name}"` : "Undo";

  const verdict = describeTestSwim(swimSnapshot);
  const swimTone = verdict.headerTone === "active"
    ? "select"
    : verdict.headerTone === "ok"
      ? "success"
      : swimOpen
        ? "select"
        : "ghost";
  const swimBadgeClass = verdict.headerTone === "danger"
    ? "border border-danger/35 bg-danger/10 text-danger-text hover:bg-danger/15"
    : verdict.headerTone === "warn"
      ? "border border-warn/40 bg-warn/10 text-warn hover:bg-warn/15"
      : "";
  const exportDisabled = readOnly || !hasFilm || Boolean(exportDisabledReason);
  const exportTitle = readOnly ? "Export requires local Studio" : (exportDisabledReason || "Export");

  return (
    <header className="nb-sky relative z-40 flex min-h-14 shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-line bg-paper-2 px-2 py-1.5 sm:flex-nowrap sm:gap-x-2 sm:px-3 lg:px-4">
      <Button tone="ghost" aria-label="Front page" title="Front page" className="h-10 shrink-0 px-1.5 text-ink" onClick={onFrontPage}><Brand /></Button>
      <div className="flex min-w-0 items-center gap-1 max-sm:shrink-0 sm:flex-1 lg:gap-1.5">
        <Button tone="ghost" size="md" className={cn("shrink-0 px-2 font-medium lg:px-2.5", home && "font-semibold text-ink")} aria-current={home ? "page" : undefined} onClick={() => onOpen("films")}>Films</Button>
        {hasFilm ? (
          <>
            <span aria-hidden className="shrink-0 text-ink-soft max-sm:hidden">/</span>
            {home ? (
              <Button
                tone="ghost"
                size="md"
                className="min-w-0 max-w-[180px] truncate px-2 font-semibold text-ink max-sm:hidden"
                title={project.film.id}
                onClick={() => onOpen(made ? "cut" : "script")}
              >
                <span className="truncate">{project.film.title || project.film.id}</span>
              </Button>
            ) : (
              <>
                <span className="min-w-0 max-w-[120px] truncate px-1 text-sm font-semibold text-ink max-md:hidden lg:max-w-[150px] xl:max-w-[180px]" title={project.film.id}>
                  {project.film.title || project.film.id}
                </span>
                <div className="flex shrink-0">
                  <SegmentedTabs
                    ariaLabel="Pages of this film"
                    value={stage}
                    onChange={(next) => onOpen(next)}
                    items={FILM_TABS.map((tab) => ({
                      value: tab.value,
                      label: tab.label,
                      title: tab.title,
                      testId: `tab-${tab.value}`,
                      suffix:
                        tab.value === "storyboard" && storyboardHasNew ? (
                          <span
                            data-testid="tab-mark-storyboard"
                            aria-label="Something new on the storyboard"
                            className="inline-block h-2 w-2 rounded-full bg-select"
                          />
                        ) : undefined,
                    }))}
                  />
                </div>
              </>
            )}
          </>
        ) : null}
      </div>

      {hasShape && hasFilm ? (
        <div className="flex shrink-0">
          <SegmentedTabs
            ariaLabel="Output format"
            value={format}
            onChange={onFormat}
            items={(Object.keys(FORMATS) as Format[]).map((one) => ({ value: one, ...SHAPES[one], title: `${FORMATS[one].width} by ${FORMATS[one].height}` }))}
          />
        </div>
      ) : null}

      <div tabIndex={-1} className="flex shrink-0 items-center justify-end gap-0.5 outline-hidden max-sm:ml-auto max-sm:flex-wrap sm:gap-1">
        {talk ? (
          <Button size="md" tone="ghost" className={cn("px-2.5", chatAside && "md:hidden")} onClick={talk.onOpen} title={talk.title}>
            <MessageSquare aria-hidden className="h-4 w-4 max-sm:hidden" />
            <span>{talk.name}</span>
            <span aria-hidden className={cn("h-2 w-2 rounded-full", talk.tone)} />
          </Button>
        ) : null}
        {!readOnly && hasFilm && !home && onVersions ? (
          <Button
            size="md"
            tone={versionsOpen ? "select" : "ghost"}
            active={versionsOpen}
            aria-pressed={versionsOpen}
            className="gap-1 px-2 xl:gap-1.5 xl:px-2.5"
            data-testid="header-versions-btn"
            title={versionsCount > 0 ? `Saved versions (${versionsCount})` : "Saved versions"}
            aria-label={versionsCount > 0 ? `Saved versions (${versionsCount})` : "Saved versions"}
            onClick={onVersions}
          >
            <History className="h-4 w-4 shrink-0" />
            <span className="tabular-nums max-xl:hidden">{versionsCount > 0 ? `Versions (${versionsCount})` : "Versions"}</span>
            {versionsCount > 0 ? <span className="tabular-nums xl:hidden">{versionsCount}</span> : null}
          </Button>
        ) : null}
        <Button tone="ghost" size="md" iconOnly onClick={() => (useScriptUndo ? scriptUndo?.undo() : undo.ask())} disabled={!canUndoNow} title={undoTitle} aria-label="Undo"><Undo2 className="h-4 w-4" /></Button>
        <Button size="md" tone="ghost" className="px-2 font-medium max-sm:hidden xl:px-2.5" onClick={() => void project.save()} disabled={readOnly || project.saving || !hasFilm} title={readOnly ? "Editing requires local Studio" : "Save the project to disk (Cmd+S)"}>
          {project.saving ? <Spinner /> : <Save className={cn("h-4 w-4", !project.isDirty && "text-success")} />}
          <span className="max-xl:hidden">{project.saving ? "Saving" : project.isDirty ? "Save" : "Saved"}</span>
        </Button>
        <Button
          tone={settingsOpen ? "select" : "ghost"}
          size="md"
          iconOnly
          aria-label="Settings"
          aria-pressed={settingsOpen}
          title="Settings"
          onClick={onSettings}
        >
          <Settings className="h-4 w-4" />
        </Button>
        {hasFilm && made && !home ? (
          <Button
            size="md"
            tone={swimTone}
            className={cn("gap-1 px-2 xl:gap-1.5 xl:px-2.5", swimBadgeClass)}
            onClick={onTestSwim}
            data-testid="header-test-swim"
            title={swimActive ? "Open running test swim" : "Check this film before export"}
          >
            <GoldfishMini job={verdict.fullyClean ? "flow" : "review"} className={cn("h-5 w-5 shrink-0", swimActive && "motion-safe:animate-pulse")} />
            <span className="tabular-nums max-sm:hidden">{verdict.headerLabel}</span>
          </Button>
        ) : null}
        {!readOnly && exportJob ? (
          <Button size="md" tone={exportJob.status === "done" ? "success" : exportJob.status === "failed" ? "danger" : "select"} className="px-2.5 xl:px-3" onClick={onExport} title="Export" aria-label="Export">
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            <span className="tabular-nums max-sm:hidden">
              {exporting ? `Exporting ${Math.round(exportJob.progress * 100)}%` : exportJob.status === "done" ? "Export ready" : exportJob.status === "failed" ? "Export failed" : "Export cancelled"}
            </span>
          </Button>
        ) : (
          <Button size="md" tone="primary" className="max-sm:px-2.5" disabled={exportDisabled} onClick={onExport} title={exportTitle}>
            <Download className="h-4 w-4" />
            <span className="max-sm:hidden">Export</span>
          </Button>
        )}
      </div>
    </header>
  );
}
