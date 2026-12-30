/**
 * File Description: The one line at the top of the Studio: the way to the films, the open film and its other pages, the shape of the film, undo, the state of saving, light or dark, and Export.
 * Inputs and outputs: the open film's project, the page on screen, the shape and the export -> the header.
 * Used by: editor/src/App.tsx.
 */

import { ChevronDown, Download, Loader2, MessageSquare, Save, Undo2 } from "lucide-react";
import type { ExportJobSnapshot } from "../../../../backend/exportJobTypes";
import type { FilmProject } from "../../state/useFilmProject";
import type { Undo } from "../../state/useUndo";
import { FORMATS, type Format } from "../../formats";
import { onArrows, usePopover } from "../team/usePopover";
import { Button, SegmentedTabs, Spinner, ThemeToggle, cn } from "../ui";
import { Brand } from "./Brand";
import type { Stage } from "./StudioPath";
import type { PaperScriptUndo } from "../paper/usePaperScripts";

/** What each shape is called. */
const SHAPES: Record<Format, { label: string; ariaLabel: string }> = {
  long: { label: "Wide", ariaLabel: "Wide" },
  reel: { label: "Tall", ariaLabel: "Tall, for Reels and Shorts" },
};
const PAGES: ReadonlyArray<{ id: Stage; label: string; note: string }> = [
  { id: "cut", label: "Film", note: "Watch, comment, change" },
  { id: "script", label: "Script", note: "The words and the voice" },
  { id: "look", label: "Look", note: "Colours, pictures, style" },
  { id: "review", label: "Check", note: "Is it ready to go out" },
];

export interface StudioHeaderProps {
  project: FilmProject;
  undo: Undo;
  scriptUndo?: PaperScriptUndo | null;
  stage: Stage | "films";
  readOnly: boolean;
  format: Format;
  /** True where the shape of the film can be chosen. */
  hasShape: boolean;
  onFormat: (format: Format) => void;
  /** Who works in the chat, shown where the chat itself is not on screen; null while it is. */
  talk: { name: string; tone: string; title: string; onOpen: () => void } | null;
  exportJob: ExportJobSnapshot | null;
  exporting: boolean;
  onOpen: (stage: Stage | "films") => void;
  onFrontPage: () => void;
}

// The open film by its title, with its pages.
function FilmMenu({ project, stage, onOpen }: Pick<StudioHeaderProps, "project" | "stage" | "onOpen">) {
  const { open, setOpen, close, root, button, pane, onKeyDown, onBlur } = usePopover();
  const { film } = project;
  return (
    <div ref={root} className="relative min-w-0" onKeyDown={onKeyDown} onBlur={onBlur}>
      <button ref={button} type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} className={cn("flex h-10 max-w-full items-center gap-1.5 rounded-lg px-2.5 text-ink hover:bg-sunken", open && "bg-sunken")}>
        <span className="min-w-0 truncate text-base font-semibold" title={film.id}>{film.title || film.id}</span>
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-ink-soft" />
      </button>
      {open ? (
        <div ref={pane} onKeyDown={onArrows} className="nb-card absolute left-0 top-full z-50 mt-1 w-64 rounded-lg border border-line bg-paper-2 p-1.5 shadow-float">
          <div data-column role="group" aria-label="Pages of this film" className="flex flex-col">
            {PAGES.map(({ id, label, note }) => (
              <button key={id} type="button" aria-current={stage === id ? "page" : undefined} onClick={() => { close(); onOpen(id); }} className={cn("flex min-h-11 flex-col justify-center rounded-md px-2.5 text-left font-sans text-sm hover:bg-sunken", stage === id ? "font-semibold text-select-text" : "text-ink")}>
                {label}
                <span className="text-xs font-normal text-ink-soft">{note}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The header. */
export function StudioHeader({ project, undo, scriptUndo, stage, readOnly, format, hasShape, onFormat, talk, exportJob, exporting, onOpen, onFrontPage }: StudioHeaderProps) {
  const home = stage === "films";
  const hasFilm = project.filmIds.length > 0 && project.filmIds.includes(project.film.id);
  const useScriptUndo = stage === "script" && Boolean(scriptUndo?.canUndo) && !readOnly;
  const canUndoNow = hasFilm && (useScriptUndo || Boolean(undo.next));
  const undoTitle = useScriptUndo
    ? scriptUndo?.label ? `Undo "${scriptUndo.label}"` : "Undo"
    : undo.next?.name ? `Undo "${undo.next.name}"` : "Undo";
  return (
    <header className="nb-sky relative z-40 flex min-h-14 shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-line bg-paper-2 px-2 py-1.5 sm:flex-nowrap sm:gap-x-2 sm:px-4">
      <Button tone="ghost" aria-label="Front page" title="Front page" className="h-10 px-1.5 text-ink" onClick={onFrontPage}><Brand /></Button>
      <div className="flex min-w-0 flex-1 items-center gap-0.5">
        <Button tone="ghost" size="md" className={cn("px-2.5 font-medium", home && "font-semibold text-ink")} aria-current={home ? "page" : undefined} onClick={() => onOpen("films")}>Films</Button>
        {hasFilm ? (
          <>
            <span aria-hidden className="text-ink-soft max-sm:hidden">/</span>
            <div className={cn("min-w-0", home && "max-sm:hidden")}><FilmMenu project={project} stage={stage} onOpen={onOpen} /></div>
          </>
        ) : null}
      </div>

      {hasShape && hasFilm ? (
        <SegmentedTabs ariaLabel="Output format" value={format} onChange={onFormat}
          items={(Object.keys(FORMATS) as Format[]).map((one) => ({ value: one, ...SHAPES[one], title: `${FORMATS[one].width} by ${FORMATS[one].height}` }))} />
      ) : null}

      <div tabIndex={-1} className="flex flex-1 items-center justify-end gap-0.5 outline-none sm:gap-1">
        {talk ? (
          <Button size="md" tone="ghost" className="px-2.5" onClick={talk.onOpen} title={talk.title}>
            <MessageSquare aria-hidden className="h-4 w-4 max-sm:hidden" />
            <span>{talk.name}</span>
            <span aria-hidden className={cn("h-2 w-2 rounded-full", talk.tone)} />
          </Button>
        ) : null}
        <Button tone="ghost" size="md" iconOnly onClick={() => (useScriptUndo ? scriptUndo?.undo() : undo.ask())} disabled={!canUndoNow} title={undoTitle} aria-label="Undo"><Undo2 className="h-4 w-4" /></Button>
        <Button size="md" tone="ghost" className="px-2.5 font-medium max-lg:px-2 max-sm:hidden" onClick={() => void project.save()} disabled={readOnly || project.saving || !hasFilm} title={readOnly ? "Editing requires local Studio" : "Save the project to disk (Cmd+S)"}>
          {project.saving ? <Spinner /> : <Save className={cn("h-4 w-4", !project.isDirty && "text-success")} />}
          <span className="max-lg:hidden">{project.saving ? "Saving" : project.isDirty ? "Save" : "Saved"}</span>
        </Button>
        <ThemeToggle />
        {!readOnly && exportJob && stage !== "review" ? (
          <Button size="md" tone={exportJob.status === "done" ? "success" : exportJob.status === "failed" ? "danger" : "select"} className="px-3" onClick={() => onOpen("review")} title="Export" aria-label="Export">
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            <span className="tabular-nums max-sm:hidden">
              {exporting ? `Exporting ${Math.round(exportJob.progress * 100)}%` : exportJob.status === "done" ? "Export ready" : exportJob.status === "failed" ? "Export failed" : "Export cancelled"}
            </span>
          </Button>
        ) : (
          <Button size="md" tone="primary" className="max-sm:px-2.5" disabled={readOnly || !hasFilm} onClick={() => onOpen("review")} title="Export">
            <Download className="h-4 w-4" />
            <span className="max-sm:hidden">Export</span>
          </Button>
        )}
      </div>
    </header>
  );
}
