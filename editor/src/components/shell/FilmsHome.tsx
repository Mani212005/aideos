/**
 * File Description: The Films home. It lists every film by its title and a picture of it, with its state chip (Draft, Fail, Pass, Old, OK), and holds the Start box. Pick a film to open it. It replaces the project select and the New project button of the old header.
 * Inputs and outputs: the film ids, the open film and two callbacks -> the home screen; picking a film calls onOpen, starting a film calls onStarted.
 * Used by: editor/src/App.tsx.
 */

import { useState } from "react";
import { ChevronRight, Film as FilmIcon } from "lucide-react";
import { useStudioReadOnly } from "../../state/studioAccess";
import type { Film } from "../../../../src/dl/schema";
import { useFilmStates } from "../../state/useFilmStates";
import { Card, Panel, Skeleton, cn } from "../ui";
import { StateChip } from "../StateChip";
import { StartBox } from "./StartBox";

export interface FilmsHomeProps {
  filmIds: readonly string[];
  openId: string;
  onOpen: (id: string) => void;
  onStarted: (film: Film) => Promise<boolean>;
}

/** A small still of the film; its plain icon where no picture can be made. The revision asks again when the film changed. */
function FilmPicture({ id, rev, open }: { id: string; rev?: string; open: boolean }) {
  const [missing, setMissing] = useState<string | null>(null);
  const readOnly = useStudioReadOnly();
  const box = "aspect-video w-24 shrink-0 overflow-hidden rounded-md min-[1161px]:w-32";
  if (readOnly || !rev || missing === rev) {
    return (
      <span aria-hidden className={cn(box, "grid place-items-center", open ? "bg-select text-select-ink" : "bg-sunken text-ink-soft group-hover:text-select")}>
        <FilmIcon className="h-5 w-5" />
      </span>
    );
  }
  return (
    <img
      src={`/api/preview/picture?film=${encodeURIComponent(id)}&rev=${encodeURIComponent(rev)}`}
      alt=""
      loading="lazy"
      onError={() => setMissing(rev)}
      className={cn(box, "bg-sunken object-cover")}
    />
  );
}

/** Pair the story composer with a responsive library of the real film packages. */
export function FilmsHome({ filmIds, openId, onOpen, onStarted }: FilmsHomeProps) {
  const readOnly = useStudioReadOnly();
  const states = useFilmStates(filmIds, true);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3 sm:p-workspace" data-testid="films-home">
      <div className="mx-auto w-full max-w-[1096px]">
        {!readOnly ? (
          <section className="mb-workspace grid items-start gap-4 md:grid-cols-[28%_1fr] md:gap-6">
            <div>
              <p className="font-mono text-xs font-bold uppercase tracking-[0.12em] text-select">New project</p>
              <h1 className="mt-2 text-[clamp(36px,3.45vw,52px)] font-bold leading-[1.05] tracking-[-0.055em]">Start a film</h1>
            </div>
            <Panel className="p-panel focus-within:border-select">
              <StartBox filmIds={filmIds} onStarted={onStarted} />
            </Panel>
          </section>
        ) : null}
        <h2 className="mb-4 text-lg font-semibold">Films</h2>
        <span role="status" className="sr-only">
          {filmIds.some((id) => !states[id] || states[id].status === "loading") ? "Loading film statuses..." : ""}
        </span>
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2" aria-label="Films">
          {filmIds.map((id) => {
            const load = states[id];
            const title = load?.title || id;
            return (
              <li key={id} className="min-w-0">
                <Card
                  interactive
                  selected={id === openId}
                  role="button"
                  tabIndex={0}
                  data-film={id}
                  aria-label={title}
                  aria-current={id === openId ? "true" : undefined}
                  onClick={() => onOpen(id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpen(id);
                    }
                  }}
                  className="group flex items-center gap-2 p-3 hover:border-select hover:bg-select-tint min-[1161px]:gap-3 min-[1161px]:p-4"
                >
                  <FilmPicture id={id} rev={load?.rev} open={id === openId} />
                  <span className="line-clamp-2 min-w-0 flex-1 text-base font-semibold" title={id}>{title}</span>
                  {!load || load.status === "loading" ? <Skeleton className="h-5 w-14" /> : null}
                  {load?.status === "ready" ? <StateChip state={load.state} /> : null}
                  <ChevronRight aria-hidden size={16} className="shrink-0 text-ink-soft motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
                </Card>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
