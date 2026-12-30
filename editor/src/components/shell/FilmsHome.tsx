/**
 * File Description: The start page: one field for a new film, and below it every film by its title and a picture of it, with its state chip (Draft, Fail, Pass, Old, OK). The goldfish in the corner says what a film could be about.
 * Inputs and outputs: the film ids, the open film and two callbacks -> the home screen; picking a film calls onOpen, starting a film calls onStarted.
 * Used by: editor/src/App.tsx.
 */

import { useState } from "react";
import { ChevronRight, Film as FilmIcon } from "lucide-react";
import { useStudioReadOnly } from "../../state/studioAccess";
import { useFilmStates } from "../../state/useFilmStates";
import { Goldfish } from "../Goldfish";
import { Card, Panel, Skeleton, cn } from "../ui";
import { FilmPicture } from "../FilmPicture";
import { StateChip } from "../StateChip";
import { StartBox, type StartBoxProps } from "./StartBox";

export interface FilmsHomeProps {
  filmIds: readonly string[];
  openId: string;
  onOpen: (id: string) => void;
  onStarted: StartBoxProps["onStarted"];
  /** The one agent by name, or null when nobody is connected. */
  agent: string | null;
  who: StartBoxProps["who"];
  seat: StartBoxProps["seat"];
  trouble: StartBoxProps["trouble"];
  connections: StartBoxProps["connections"];
  onOpenTeam: StartBoxProps["onOpenTeam"];
}

const PICTURE_BOX = "aspect-video w-20 shrink-0 overflow-hidden rounded-md";

/** What the goldfish offers to write about, one after the other. */
const IDEAS = ["Why do cats land on their feet?", "How does a rainbow get its colours?", "Why is the sea salty, but rivers are not?", "What happens to a letter after you post it?", "Why do we yawn when others yawn?", "How do planes stay in the air?"];

/** The field for a new film over the list of the real film packages. */
export function FilmsHome({ filmIds, openId, onOpen, onStarted, agent, who, seat, trouble, connections, onOpenTeam }: FilmsHomeProps) {
  const readOnly = useStudioReadOnly();
  const states = useFilmStates(filmIds, true);
  const [idea, setIdea] = useState<number | null>(null);

  return (
    <div className="nb-night relative flex min-h-0 flex-1 flex-col" data-testid="films-home">
      <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-10 sm:px-workspace">
      <div className="mx-auto w-full max-w-[760px]">
        {!readOnly ? (
          <section className="pb-12 pt-[clamp(104px,8vh,120px)] lg:pt-[clamp(24px,8vh,88px)]">
            <h1 className="text-balance text-center font-brand text-[clamp(36px,4.4vw,56px)] font-normal leading-[1.05] tracking-[-0.03em]">From an idea to a film</h1>
            <Panel className="mt-8 overflow-visible p-4 shadow-float focus-within:border-select">
              <StartBox filmIds={filmIds} agent={agent} who={who} seat={seat} trouble={trouble} connections={connections} onStarted={onStarted} onOpenTeam={onOpenTeam} />
            </Panel>
          </section>
        ) : <div className="h-8" />}
        <h2 className="mb-2 font-sans text-sm font-semibold tracking-normal text-ink-soft">Your films</h2>
        <span role="status" className="sr-only">
          {filmIds.some((id) => !states[id] || states[id].status === "loading") ? "Loading film statuses..." : ""}
        </span>
        <ul className="flex flex-col" aria-label="Films">
          {filmIds.map((id) => {
            const load = states[id];
            const title = load?.title || id;
            return (
              <li key={id} className="min-w-0 border-t border-line">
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
                  className="group flex items-center gap-4 border-transparent bg-transparent px-2 py-2 hover:bg-sunken"
                >
                  <FilmPicture
                    filmId={id}
                    version={load?.rev}
                    alt=""
                    className={PICTURE_BOX}
                    fallback={
                      <span aria-hidden className={cn(PICTURE_BOX, "grid place-items-center", id === openId ? "bg-select text-select-ink" : "bg-sunken text-ink-soft group-hover:text-select")}>
                        <FilmIcon className="h-5 w-5" />
                      </span>
                    }
                  />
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
      {!readOnly ? (
        <div className="absolute bottom-6 right-7 max-lg:bottom-auto max-lg:left-1/2 max-lg:right-auto max-lg:top-6 max-lg:-translate-x-1/2">
          <button type="button" onClick={() => setIdea((held) => (held === null ? 0 : (held + 1) % IDEAS.length))} className="group relative block rounded-full">
            <Goldfish looksAround className="h-[116px] w-[116px] motion-safe:transition-transform motion-safe:group-hover:scale-105 max-lg:h-16 max-lg:w-16" />
            <span role="status" className={cn("absolute right-full top-1/2 mr-3 w-max max-w-56 -translate-y-1/2 rounded-lg border border-line bg-paper-2 px-3 py-1.5 text-left font-sans text-sm text-ink transition-opacity max-lg:left-full max-lg:right-auto max-lg:ml-3 max-lg:mr-0 max-lg:max-w-36", idea === null && "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100")}>{idea === null ? "Need an idea?" : IDEAS[idea]}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
