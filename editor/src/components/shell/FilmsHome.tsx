/**
 * File Description: The start page: one field for a new film, any agent deletion requests waiting for the owner's yes, and below it every film by its title and a picture of it, with its state chip (Draft, Fail, Pass, Old, OK) and a delete cross on local Studio. The goldfish in the corner says what a film could be about.
 * Inputs and outputs: the film ids, the open film, callbacks to open/start/sync films and toast notifier -> the home screen; clicking the cross moves the film to videos/.deleted (or hides a built-in example) with an Undo toast.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Film as FilmIcon, X } from "lucide-react";
import {
  confirmFilmDeletionApi,
  deleteFilmRequest,
  dismissFilmDeletionApi,
  fetchFilmDeletionRequests,
  fetchFilmList,
  restoreFilmRequest,
  type DeleteFilmResult,
  type PendingFilmDeletion,
  type RestoreFilmToken,
} from "../../state/filmRequests";
import { useStudioReadOnly } from "../../state/studioAccess";
import { useFilmStates, type FilmStateLoad } from "../../state/useFilmStates";
import type { NotifyFn } from "../../state/useToasts";
import { Goldfish } from "../Goldfish";
import { PostCalendar } from "../posting/PostCalendar";
import { Button, Card, Panel, SegmentedTabs, Skeleton, cn } from "../ui";
import { FilmPicture } from "../FilmPicture";
import { StateChip } from "../StateChip";
import { StartBox, type StartBoxProps } from "./StartBox";
import { StartConversation, type StartConversationResultOptions } from "./StartConversation";

export interface FilmsHomeProps {
  view: "list" | "calendar";
  onView: (view: "list" | "calendar") => void;
  filmIds: readonly string[];
  openId: string;
  onOpen: (id: string) => void;
  onStarted: StartBoxProps["onStarted"];
  /** Applies an updated film list after a delete or Undo restore. */
  onSyncFilms: (nextIds: string[], opts?: { deletedId?: string; restoredId?: string }) => Promise<void>;
  /** Monotonic signal bumped on films_changed SSE events to refresh pending agent deletion requests. */
  filmListVersion: number;
  /** Bumped when the user presses Films in the header so an open start conversation returns to the Films list. */
  resetSeq?: number;
  notify: NotifyFn;
  /** The one agent by name, or null when nobody is connected. */
  agent: string | null;
  who: StartBoxProps["who"];
  teamPicked: boolean;
  seat: StartBoxProps["seat"];
  team: StartBoxProps["team"];
  trouble: StartBoxProps["trouble"];
  connections: StartBoxProps["connections"];
  onOpenTeam: StartBoxProps["onOpenTeam"];
}

const PICTURE_BOX = "aspect-video w-20 shrink-0 overflow-hidden rounded-md";
/** Matches the 200 ms CSS row fold-away in motion.css with a tiny buffer so unmounting never jumps. */
const ROW_FOLD_MS = 210;
/** How long the "<title> deleted" Undo toast stays before auto-dismissing when not hovered or focused. */
const UNDO_TOAST_MS = 10_000;

/** What the goldfish offers to write about, one after the other. */
const IDEAS = ["Why do cats land on their feet?", "How does a rainbow get its colours?", "Why is the sea salty, but rivers are not?", "What happens to a letter after you post it?", "Why do we yawn when others yawn?", "How do planes stay in the air?"];

interface RemovingRow {
  id: string;
  index: number;
  title: string;
  load?: FilmStateLoad;
}

// True when the user prefers reduced motion so deletions skip the fold-away delay.
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/** The field for a new film over the list of the real film packages. */
export function FilmsHome({
  view,
  onView,
  filmIds,
  openId,
  onOpen,
  onStarted,
  onSyncFilms,
  filmListVersion,
  resetSeq = 0,
  notify,
  agent,
  who,
  teamPicked,
  seat,
  team,
  trouble,
  connections,
  onOpenTeam,
}: FilmsHomeProps) {
  const readOnly = useStudioReadOnly();
  const states = useFilmStates(filmIds, true);
  const [idea, setIdea] = useState<number | null>(null);
  const [conversation, setConversation] = useState<{ text: string; storyboardFiles: readonly File[] } | null>(null);
  const [startBoxResetKey, setStartBoxResetKey] = useState(0);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [removingRows, setRemovingRows] = useState<Record<string, RemovingRow>>({});
  const [deletionRequests, setDeletionRequests] = useState<PendingFilmDeletion[]>([]);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const pendingRef = useRef<Set<string>>(new Set());
  const foldTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const filmIdsRef = useRef(filmIds);
  useLayoutEffect(() => {
    filmIdsRef.current = filmIds;
  }, [filmIds]);

  useEffect(() => {
    const timers = foldTimersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (resetSeq > 0) setConversation(null);
  }, [resetSeq]);

  const handleConversationStarted = useCallback(
    async (
      newFilm: Parameters<StartBoxProps["onStarted"]>[0],
      forTeam: string | null,
      source: "clip" | "story",
      options?: StartConversationResultOptions,
    ) => {
      const opened = await onStarted(newFilm, forTeam, source, options);
      if (opened) {
        setConversation(null);
        setStartBoxResetKey((n) => n + 1);
      }
      return opened;
    },
    [onStarted],
  );

  // Load any pending agent deletion requests on mount and whenever the server broadcasts a change.
  useEffect(() => {
    if (readOnly) {
      setDeletionRequests([]);
      return;
    }
    let live = true;
    void fetchFilmDeletionRequests().then((list) => {
      if (live) setDeletionRequests(list);
    });
    return () => {
      live = false;
    };
  }, [readOnly, filmListVersion]);

  const clearRemovingRow = useCallback((id: string) => {
    const timer = foldTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      foldTimersRef.current.delete(id);
    }
    setRemovingRows((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const undoDelete = useCallback(
    async (id: string, title: string, restore: RestoreFilmToken) => {
      const restored = await restoreFilmRequest(id, restore);
      if (restored.kind === "failed") {
        notify("danger", restored.error);
        return;
      }
      clearRemovingRow(id);
      await onSyncFilms(restored.filmIds, { restoredId: restored.id });
      notify("success", `${restored.title || title} restored`);
    },
    [clearRemovingRow, notify, onSyncFilms],
  );

  // Handles the outcome of deleting a film (from the row cross or an agent deletion request card).
  const finishDelete = useCallback(
    async (id: string, fallbackTitle: string, rowIndex: number, result: DeleteFilmResult) => {
      if (result.kind === "failed") {
        notify("danger", result.error);
        return;
      }
      if (result.kind === "not_found") {
        const latest = await fetchFilmList();
        if (latest) await onSyncFilms(latest, { deletedId: id });
        return;
      }

      const displayTitle = result.title || fallbackTitle;
      const shortLocation =
        result.trashLocation.length > 44
          ? `.../${result.trashLocation.split("/").slice(-2).join("/")}`
          : result.trashLocation;
      const detail =
        result.filmKind === "personal"
          ? `Kept in ${shortLocation}`
          : "Built-in example hidden from your list.";

      notify("quiet", `${displayTitle} deleted`, {
        detail,
        durationMs: UNDO_TOAST_MS,
        action: {
          label: "Undo",
          onClick: () => undoDelete(result.id, displayTitle, result.restore),
        },
      });

      // If the live SSE delete event already removed this film from the rendered list before the HTTP reply
      // arrived, keep the list as is so the deleted row never flashes back and a delayed reply cannot
      // overwrite a newer film list.
      if (!filmIdsRef.current.includes(id)) {
        clearRemovingRow(id);
        return;
      }

      if (prefersReducedMotion() || rowIndex < 0) {
        clearRemovingRow(id);
        await onSyncFilms(result.filmIds, { deletedId: id });
        return;
      }

      const prevTimer = foldTimersRef.current.get(id);
      if (prevTimer) clearTimeout(prevTimer);
      setRemovingRows((prev) => ({
        ...prev,
        [id]: { id, index: rowIndex, title: displayTitle, load: states[id] },
      }));
      const timer = setTimeout(() => {
        foldTimersRef.current.delete(id);
        setRemovingRows((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, ROW_FOLD_MS);
      foldTimersRef.current.set(id, timer);
      await onSyncFilms(result.filmIds, { deletedId: id });
    },
    [clearRemovingRow, notify, onSyncFilms, states, undoDelete],
  );

  const handleDelete = useCallback(
    async (id: string, title: string, rowIndex: number) => {
      if (readOnly || pendingRef.current.has(id)) return;
      pendingRef.current.add(id);
      setPendingIds(new Set(pendingRef.current));
      try {
        const result = await deleteFilmRequest(id);
        await finishDelete(id, title, rowIndex, result);
      } finally {
        pendingRef.current.delete(id);
        setPendingIds(new Set(pendingRef.current));
      }
    },
    [finishDelete, readOnly],
  );

  const handleConfirmRequest = useCallback(
    async (request: PendingFilmDeletion) => {
      if (busyRequestId) return;
      setBusyRequestId(request.film);
      try {
        const rowIndex = filmIds.indexOf(request.film);
        const result = await confirmFilmDeletionApi(request.film, request.revision);
        if (result.kind !== "failed") {
          setDeletionRequests((prev) => prev.filter((item) => item.film !== request.film));
        }
        await finishDelete(request.film, request.title, rowIndex, result);
      } finally {
        setBusyRequestId(null);
      }
    },
    [busyRequestId, filmIds, finishDelete],
  );

  const handleDismissRequest = useCallback(
    async (slug: string) => {
      if (busyRequestId) return;
      setBusyRequestId(slug);
      try {
        if (await dismissFilmDeletionApi(slug)) {
          setDeletionRequests((prev) => prev.filter((item) => item.film !== slug));
        }
      } finally {
        setBusyRequestId(null);
      }
    },
    [busyRequestId],
  );

  // Merge active filmIds with any rows currently finishing their 200 ms fold-away so nothing jumps.
  const renderedRows = useMemo(() => {
    const rows: Array<{ id: string; removing: boolean; snapshot?: RemovingRow }> = filmIds.map((id) => ({
      id,
      removing: Boolean(removingRows[id]),
      snapshot: removingRows[id],
    }));
    const extras = Object.values(removingRows)
      .filter((row) => !filmIds.includes(row.id))
      .sort((a, b) => a.index - b.index);
    for (const extra of extras) {
      const insertAt = Math.max(0, Math.min(extra.index, rows.length));
      rows.splice(insertAt, 0, { id: extra.id, removing: true, snapshot: extra });
    }
    return rows;
  }, [filmIds, removingRows]);

  return (
    <div className="nb-night relative flex min-h-0 flex-1 flex-col" data-testid="films-home">
      {!readOnly && conversation ? (
        <StartConversation
          initialText={conversation.text}
          storyboardFiles={conversation.storyboardFiles}
          filmIds={filmIds}
          agent={agent}
          who={who}
          teamPicked={teamPicked}
          seat={seat}
          team={team}
          trouble={trouble}
          connections={connections}
          onOpenTeam={onOpenTeam}
          onExit={() => setConversation(null)}
          onStarted={handleConversationStarted}
        />
      ) : null}
      <div className={cn("relative flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-10 sm:px-workspace", !readOnly && conversation && "hidden")}>
      <div className="mx-auto w-full max-w-[760px]">
        {!readOnly ? (
          <section className="pb-12 pt-[clamp(104px,8vh,120px)] lg:pt-[clamp(24px,8vh,88px)]">
            <h1 className="text-balance text-center font-brand text-[clamp(36px,4.4vw,56px)] font-normal leading-[1.05] tracking-[-0.03em]">From an idea to a film</h1>
            <Panel className="mt-8 overflow-visible p-4 shadow-float focus-within:border-select">
              <StartBox
                key={startBoxResetKey}
                filmIds={filmIds}
                agent={agent}
                who={who}
                teamPicked={teamPicked}
                seat={seat}
                team={team}
                trouble={trouble}
                connections={connections}
                onStarted={onStarted}
                onBeginConversation={(text, storyboardFiles) => setConversation({ text, storyboardFiles })}
                onOpenTeam={onOpenTeam}
              />
            </Panel>
          </section>
        ) : <div className="h-8" />}

        {!readOnly && deletionRequests.length > 0 ? (
          <section aria-label="Deletion requests" className="mb-6 flex flex-col gap-2" data-testid="film-deletion-requests">
            {deletionRequests.map((req) => (
              <Panel key={req.revision} className="flex flex-col gap-3 border-danger/30 bg-paper-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <p className="font-sans text-sm font-semibold text-ink">
                    An agent asked to delete <q className="break-words">{req.title}</q>
                  </p>
                  <p className="mt-1 font-sans text-xs leading-relaxed text-ink-soft">{req.reason}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    size="sm"
                    tone="danger"
                    disabled={busyRequestId === req.film}
                    onClick={() => void handleConfirmRequest(req)}
                  >
                    Delete
                  </Button>
                  <Button
                    size="sm"
                    tone="default"
                    disabled={busyRequestId === req.film}
                    onClick={() => void handleDismissRequest(req.film)}
                  >
                    Keep
                  </Button>
                </div>
              </Panel>
            ))}
          </section>
        ) : null}

        <div className={cn("flex flex-wrap items-baseline justify-between gap-2", view === "calendar" && "relative z-10 pb-2 max-lg:bg-paper")}>
          <h2 className="mb-2 font-sans text-sm font-semibold tracking-normal text-ink-soft">Your films</h2>
          {!readOnly && (
            <SegmentedTabs ariaLabel="Films view" items={[{ value: "list", label: "List" }, { value: "calendar", label: "Calendar" }]} value={view} onChange={onView} />
          )}
        </div>
        <span role="status" className="sr-only">
          {filmIds.some((id) => !states[id] || states[id].status === "loading") ? "Loading film statuses..." : ""}
        </span>

        {!readOnly && view === "calendar" ? (
          <PostCalendar states={states} onOpen={onOpen} filmListVersion={filmListVersion} />
        ) : renderedRows.length === 0 ? (
          <div className="border-t border-line py-8 text-center font-sans text-sm text-ink-soft" data-testid="films-empty">
            {readOnly ? "No films available." : "No films yet. Write an idea above to start one."}
          </div>
        ) : (
          <ul className="flex flex-col" aria-label="Films">
            {renderedRows.map(({ id, removing, snapshot }, rowIndex) => {
              const load = states[id] ?? snapshot?.load;
              const title = load?.title || snapshot?.title || id;
              const selected = id === openId && !removing;
              const isPending = pendingIds.has(id) || removing;
              return (
                <li
                  key={id}
                  data-film-row={id}
                  data-removing={removing ? "true" : undefined}
                  className={cn("nb-film-row min-w-0", removing && "nb-film-row-removing")}
                >
                  <div className="nb-film-row-inner border-t border-line">
                    <div className="nb-film-row-card flex items-center gap-1 rounded-lg transition-colors duration-nb ease-nb hover:bg-sunken">
                      <Card
                        interactive
                        selected={selected}
                        role="button"
                        tabIndex={removing ? -1 : 0}
                        data-film={id}
                        aria-label={title}
                        aria-current={selected ? "true" : undefined}
                        onClick={() => {
                          if (!removing) onOpen(id);
                        }}
                        onKeyDown={(e) => {
                          if (removing) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onOpen(id);
                          }
                        }}
                        className="group flex min-w-0 flex-1 items-center gap-4 border-transparent bg-transparent px-2 py-2 hover:bg-transparent"
                      >
                        <FilmPicture
                          filmId={id}
                          version={load?.rev}
                          alt=""
                          className={PICTURE_BOX}
                          fallback={
                            <span aria-hidden className={cn(PICTURE_BOX, "grid place-items-center", selected ? "bg-select text-select-ink" : "bg-sunken text-ink-soft group-hover:text-select")}>
                              <FilmIcon className="h-5 w-5" />
                            </span>
                          }
                        />
                        <span className="line-clamp-2 min-w-0 flex-1 text-base font-semibold" title={id}>{title}</span>
                        {!load || load.status === "loading" ? <Skeleton className="h-5 w-14" /> : null}
                        {load?.status === "ready" ? <StateChip state={load.state} /> : null}
                        <ChevronRight aria-hidden size={16} className="shrink-0 text-ink-soft motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
                      </Card>
                      {!readOnly ? (
                        <button
                          type="button"
                          data-delete-film={id}
                          aria-label={`Delete ${title}`}
                          title={`Delete ${title}`}
                          disabled={isPending}
                          tabIndex={removing ? -1 : 0}
                          onClick={() => void handleDelete(id, title, rowIndex)}
                          className="nb-film-delete mr-1.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg disabled:pointer-events-none disabled:opacity-40"
                        >
                          <X aria-hidden className="nb-film-delete-icon h-4 w-4" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      </div>
      {!readOnly && !conversation ? (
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
