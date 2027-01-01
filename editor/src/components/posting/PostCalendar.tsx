/**
 * File Description: A month of reminders and posted films with a tray of finished exports.
 * Inputs and outputs: Film names and stills -> a chosen film and day, or an opened film.
 * Used by: FilmsHome.
 */
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Film, Plus } from "lucide-react";
import type { FilmStateLoad } from "../../state/useFilmStates";
import { FilmPicture } from "../FilmPicture";
import { Button, Note, Panel, cn } from "../ui";
import { PostEditor, Sheet } from "./PostEditor";
import { localTime, request, shapes, sites, stateNames, when, type CalendarData, type Draft, type FilmPosts } from "./posts";

interface CalendarProps {
  states: Record<string, FilmStateLoad>;
  onOpen: (id: string) => void;
  filmListVersion: number;
}

const dragType = "application/x-aideos-film";
const dayKey = (date: Date) => localTime(date).slice(0, 10);

export function PostCalendar({ states, onOpen, filmListVersion }: CalendarProps) {
  const [today, setToday] = useState(() => dayKey(new Date()));
  const [month, setMonth] = useState(() => new Date());
  const [data, setData] = useState<CalendarData>();
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [over, setOver] = useState("");
  const [choosing, setChoosing] = useState<Date>();
  const choice = useRef(0);
  const [plan, setPlan] = useState<{ film: string; initial: Draft }>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    let sequence = 0;
    const read = () => {
      const current = ++sequence;
      void request<CalendarData>("").then(result => {
        if (live && sequence === current) {
          setToday(dayKey(new Date()));
          setData(result);
          setError("");
        }
      }).catch(() => { if (live && sequence === current) setError("Couldn't load the calendar. Try opening it again."); });
    };
    read();
    window.addEventListener("focus", read);
    return () => { live = false; window.removeEventListener("focus", read); };
  }, [refresh, filmListVersion]);

  const year = month.getFullYear();
  const index = month.getMonth();
  const start = (new Date(year, index, 1).getDay() + 6) % 7;
  const days = new Date(year, index + 1, 0).getDate();
  const films = data?.films ?? [];
  const title = (id: string) => states[id]?.title || id;
  const picture = (id: string) => (
    <FilmPicture filmId={id} alt="" version={states[id]?.rev} className="aspect-video w-full rounded-md"
      fallback={<span className="grid aspect-video w-full place-items-center rounded-md bg-sunken"><Film size={16} /></span>} />
  );
  const entries = data?.entries.flatMap(post => {
    const date = post.postedAt ?? post.at;
    return date ? [{ ...post, day: dayKey(new Date(date)), time: new Date(date).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) }] : [];
  }) ?? [];

  async function choose(date: Date, film: string) {
    const current = ++choice.current;
    const item = films.find(f => f.film === film);
    if (!item) return setChoosing(date);
    setChoosing(undefined);
    try {
      const { defaults } = await request<FilmPosts>("/" + film);
      if (current !== choice.current) return;
      setPlan({ film, initial: { ...defaults, at: date.toISOString(), format: item.formats[0], platform: "youtube" } });
    } catch {
      if (current === choice.current) setError(`Couldn't read the posts for “${title(film)}”.`);
    }
  }

  return (
    <section aria-label="Posting calendar" className="relative z-10 space-y-3 pb-12 max-lg:bg-paper">
      {error && <Note tone="danger">{error}</Note>}
      {!data && !error && <p role="status">Loading calendar...</p>}
      {data?.unavailable.map(id => <Note key={id} tone="warn" className="font-sans">Couldn't read the posts for “{title(id)}”. Its calendar entries are hidden.</Note>)}
      {data && (films.length ? (
        <>
          <p className="text-sm font-semibold" role="status">{selected ? `Choose a day for “${title(selected)}”.` : "Drag a film onto a day, or choose a film and then a day."}</p>
          <div className="flex gap-2 overflow-x-auto p-1">
            {films.map(({ film, formats }) => (
              <button key={film} type="button" draggable aria-label={`Choose ${title(film)}`} aria-pressed={selected === film}
                className={cn("w-36 shrink-0 cursor-grab rounded-xl border bg-paper-2 p-1.5 text-left text-xs active:cursor-grabbing", selected === film ? "border-select ring-2 ring-select" : "border-line hover:border-select")}
                onClick={() => setSelected(selected === film ? "" : film)}
                onDragStart={e => { e.dataTransfer.setData(dragType, film); e.dataTransfer.effectAllowed = "copy"; }}
                onDragEnd={() => setOver("")}>
                <span className="pointer-events-none block">{picture(film)}</span>
                <strong className="mt-1 block truncate">{title(film)}</strong>
                <span className="text-ink-soft">{formats.map(key => shapes[key]).join(" · ")}</span>
              </button>
            ))}
          </div>
        </>
      ) : <p className="text-sm text-ink-soft">Export a finished film to add it to a day.</p>)}
      <Panel className="rounded-2xl">
        <div className="flex flex-wrap items-center gap-1 p-2 sm:p-3">
          <h3 aria-live="polite" className="mr-auto pl-1 text-sm font-semibold">{month.toLocaleString(undefined, { month: "long", year: "numeric" })}</h3>
          <Button tone="ghost" iconOnly aria-label="Previous month" onClick={() => setMonth(new Date(year, index - 1, 1))}><ChevronLeft size={16} /></Button>
          <Button onClick={() => setMonth(new Date())}>Today</Button>
          <Button tone="ghost" iconOnly aria-label="Next month" onClick={() => setMonth(new Date(year, index + 1, 1))}><ChevronRight size={16} /></Button>
        </div>
        <div className="grid grid-cols-7 gap-px border-t border-line bg-line text-xs">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(day => <span key={day} className="bg-sunken py-2 text-center font-semibold text-ink-soft">{day}</span>)}
          {Array.from({ length: Math.ceil((days + start) / 7) * 7 }, (_, cell) => {
            const num = cell + 1 - start;
            if (num < 1 || num > days) return <div key={cell} className="bg-paper" />;
            const date = new Date(year, index, num, 16);
            const day = dayKey(date);
            const label = date.toLocaleDateString(undefined, { dateStyle: "long" });
            return (
              <div key={cell} className={cn("relative min-h-14 min-w-0 p-0.5 sm:min-h-24 sm:p-1", day === today ? "bg-select-tint" : "bg-paper-2", over === day && "ring-2 ring-inset ring-select")}
                onDragOver={e => {
                  if (!e.dataTransfer.types.includes(dragType)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  setOver(day);
                }}
                onDragLeave={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver(""); }}
                onDrop={e => {
                  e.preventDefault();
                  setOver("");
                  const id = e.dataTransfer.getData(dragType);
                  if (films.some(f => f.film === id)) void choose(date, id);
                }}>
                <button type="button" aria-label={`Plan a post for ${label}`} aria-current={day === today ? "date" : undefined}
                  disabled={!films.length} onClick={() => void choose(date, selected)}
                  className="absolute inset-0 flex items-start justify-between rounded p-1 font-semibold tabular-nums enabled:hover:bg-select-tint">
                  <span className={cn("grid size-5 place-items-center rounded-full", day === today && "bg-primary text-primary-ink")}>{num}</span>
                  {films.length > 0 && <Plus aria-hidden className="mt-1 hidden text-ink-soft sm:block" size={13} />}
                </button>
                <div className="mt-7 space-y-1">
                  {entries.filter(post => post.day === day).map(post => {
                    const name = `${title(post.film)} · ${sites[post.platform].name} · ${stateNames[post.state]} ${when(post)}`;
                    return (
                      <button key={post.id} type="button" aria-label={name} title={name} onClick={() => onOpen(post.film)}
                        className="relative block w-full rounded-md text-left hover:ring-2 hover:ring-select">
                        {picture(post.film)}
                        <span className="mt-1 hidden truncate font-semibold sm:block">{sites[post.platform].name}</span>
                        <span className="hidden sm:block">{post.time}</span>
                        <span className="hidden text-ink-soft sm:block">{stateNames[post.state]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </Panel>
      <div className="sm:hidden">
        {entries.filter(p => p.day.startsWith(dayKey(month).slice(0, 7))).map(p => (
          <button type="button" className="block w-full border-b border-line py-2 text-left text-xs" key={p.id} onClick={() => onOpen(p.film)}>
            <strong>{title(p.film)}</strong> · {sites[p.platform].name} · {stateNames[p.state]} {when(p)}
          </button>
        ))}
      </div>
      {choosing && <Sheet title="Choose a film" close={() => setChoosing(undefined)}>
        {films.map(({ film }) => <Button block className="mb-2" key={film} onClick={() => void choose(choosing, film)}>{title(film)}</Button>)}
      </Sheet>}
      {plan && <PostEditor key={plan.film + plan.initial.at} {...plan} planning onSaved={post => {
        if (post.at) setMonth(new Date(post.at));
        setSelected("");
        setRefresh(n => n + 1);
      }} close={() => setPlan(undefined)} />}
    </section>
  );
}
