/**
 * File Description: Project state for the Aideos editor.
 * Owns the single source of truth for the open film: its contents, the one labelled undo
 * history every screen commits through, the project list and active-project persistence, the
 * autosave round trip to the dev server (ordered and revision-checked through the film sync state
 * machine in filmSyncMachine.ts), and the non-blocking toast queue. Screens never mutate the
 * film directly; they call `commit` with a label so one user gesture is always one undo step and
 * the history surface can name what happened.
 * Inputs and outputs: storage key and initial film -> reactive film project state with its undo history.
 * Used by: editor/src/App.tsx.
 */

import { DEFAULT_FPS } from "../../../src/dl/defaults";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseFilm, type Film } from "../../../src/dl/schema";
import { buildTimeline, totalFrames } from "../../../src/dl/camera";
import { validateFilmAudioAndAssets } from "../../../src/dl/validateFilm";
import type { NoteTone, ToastMessage } from "../components/ui";
import {
  hasUnsavedEdits,
  initialSyncState,
  transition,
  type SyncEffect,
  type SyncEvent,
  type SyncState,
  type Transition,
} from "./filmSyncMachine";
import { FilmReadError, fetchFilm } from "./filmRequests";
import { sameFilmContent, useFilmHistory, type ChatEdit, type HistoryEntry } from "./useFilmHistory";
import { useFilmSaving, type SaveFilmOptions, type SaveOutcome } from "./useFilmSaving";
import { useFilmStream } from "./useFilmStream";
import { useToasts } from "./useToasts";

export type { HistoryEntry, SaveFilmOptions, SaveOutcome };

export interface ProjectValidation {
  ok: boolean;
  message: string;
}

/** A film that changed on disk while the studio held edits of its own, kept beside the studio's version. */
export interface FilmConflict {
  remoteFilm: Film;
}

export interface FilmProject {
  film: Film;
  filmIds: string[];
  isLoading: boolean;
  saving: boolean;
  lastSavedAt: number | null;
  isDirty: boolean;
  /** Set while the disk film and the studio's film both changed; resolve with keepMine or takeTheirs. */
  conflict: FilmConflict | null;
  /** The newest step of this session, which Undo takes back; null when there is none. */
  lastStep: Omit<HistoryEntry, "film"> | null;
  /** The revision on disk while it holds exactly the open film, otherwise null. */
  cleanRev: string | null;
  validation: ProjectValidation;
  durationFrames: number;
  durationSec: number;
  audioDurationSec: number | undefined;
  timeline: ReturnType<typeof buildTimeline> | null;
  toasts: ToastMessage[];
  commit: (next: Film, label: string) => void;
  /**
   * Commit a film (if it is not already the open one) and save it through the sync machine. With `savedAs`, a server
   * route already wrote exactly this film at that revision: it is committed and the revision followed, not saved again.
   */
  saveFilm: (next: Film, label: string, options?: SaveFilmOptions) => Promise<SaveOutcome>;
  /** Takes back one step made by hand and saves it, if it is still the newest one; answers with why not. */
  undoStep: (step: Pick<HistoryEntry, "at">) => Promise<string | null>;
  /** Lets the chat take a message back on disk, and follows it: that film becomes the open one without a new step. Answers with why not. */
  undoMessage: (messageId: string, request: () => Promise<string | null>) => Promise<string | null>;
  save: () => Promise<void>;
  /** Saves open edits before the film is left; false, with a message on screen, when it cannot. */
  settleBeforeLeaving: () => Promise<boolean>;
  /** Opens another film and answers with it, or null when the open film could not be left or the other not read. */
  selectFilm: (id: string) => Promise<Film | null>;
  registerFilm: (film: Film) => Promise<boolean>;
  /** Conflict resolution: keep the studio's film and let the next save replace the disk version. */
  keepMine: () => void;
  /** Conflict resolution: take the film from disk as a new undoable step. */
  takeTheirs: () => void;
  /** Says which chat message the film updates that arrive now belong to; null when they are nobody's. */
  setChatEdit: (edit: ChatEdit | null) => void;
  notify: (tone: NoteTone, text: string, options?: { sticky?: boolean }) => number;
  updateToast: (id: number, patch: Partial<Omit<ToastMessage, "id">>) => void;
  dismissToast: (id: number) => void;
}

/** The film a link names (`?film=<id>`), or null. */
function linkedFilm(): string | null {
  return new URLSearchParams(window.location.search).get("film");
}

/** Puts the open film in the address, so the address can be kept, reloaded or sent. The lens after the # stays. */
function linkFilm(id: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set("film", id);
  window.history.replaceState(null, "", url);
}

// The pointer is a convenience. A failed update must not discard a successfully opened project.
async function rememberActiveFilm(id: string, readOnly: boolean): Promise<void> {
  linkFilm(id);
  try {
    localStorage.setItem("aideos_active_film_id", id);
  } catch (error) {
    console.warn("[Studio] Could not remember the film in this browser", error);
  }
  if (readOnly) return;
  try {
    const response = await fetch("/api/active-film", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    console.warn(`[Studio] Could not remember ${id} on the server`, error);
  }
}

/** Project-wide editor state: the open film, its history, persistence and status messages. */
export function useFilmProject(initialFilm: Film, knownFilmIds: string[], readOnly: boolean): FilmProject {
  const [filmIds, setFilmIds] = useState<string[]>(knownFilmIds);
  const { toasts, notify, updateToast, dismissToast } = useToasts();
  const { history, historyRef, film, filmRef, undoing, writeHistory, pushHistory, applyRemoteFilm, setChatEdit } = useFilmHistory(initialFilm, notify);

  // The sync machine is the one owner of loading / clean / dirty / saving / conflict. The ref is
  // read and written synchronously by `dispatchSync`, so two events in one tick never see a stale state.
  const syncRef = useRef<SyncState<Film>>(initialSyncState<Film>());
  const [sync, setSync] = useState<SyncState<Film>>(syncRef.current);
  const loadSeq = useRef(0);

  /** Run what a transition asks for: update the open film, or tell the user about a conflict. */
  const runEffects = useCallback(
    (effects: SyncEffect<Film>[]) => {
      for (const effect of effects) {
        if (effect.kind === "conflict") {
          notify(
            "warn",
            "This film was changed somewhere else while you had edits. Your version is kept: choose Keep mine or Use theirs.",
            { sticky: true },
          );
          continue;
        }
        try {
          applyRemoteFilm(effect);
        } catch (err) {
          console.warn("[useFilmProject] Error applying live film update:", err);
        }
      }
    },
    [applyRemoteFilm, notify],
  );

  /** Feed one event to the sync machine, publish the new state and run its effects. */
  const dispatchSync = useCallback(
    (event: SyncEvent<Film>): Transition<Film> => {
      const result = transition(syncRef.current, event);
      if (result.state !== syncRef.current) {
        syncRef.current = result.state;
        setSync(result.state);
      }
      runEffects(result.effects);
      return result;
    },
    [runEffects],
  );

  /** Record a new film state as one labelled, undoable step and schedule an autosave. */
  const commit = useCallback(
    (next: Film, label: string) => {
      if (readOnly || syncRef.current.phase === "loading") return; // Input is disabled while the film loads.
      pushHistory(next, label);
      dispatchSync({ type: "edited" });
    },
    [dispatchSync, pushHistory, readOnly],
  );

  /** Make the open film another writer's film (project switch or registration): history restarts, the machine is told the revision. */
  const openFilmState = useCallback(
    (next: Film, rev: string | null, order: number, seq: number) => {
      const result = dispatchSync({ type: "loaded", seq, rev, order });
      if (result.rejected) return false;
      writeHistory([{ film: next, label: "Opened project", at: Date.now() }]);
      return true;
    },
    [dispatchSync, writeHistory],
  );

  const { lastSavedAt, save, retryFailedSave, saveFilm, settle, settleBeforeLeaving } = useFilmSaving({
    film,
    filmRef,
    sync,
    syncRef,
    readOnly,
    dispatchSync,
    commit,
    notify,
  });

  /** Take the film from disk after the studio and another writer both changed it. */
  const takeTheirs = useCallback(() => {
    dispatchSync({ type: "take_theirs" });
  }, [dispatchSync]);

  /** Keep the studio's film after a conflict; the next save replaces the disk version on purpose. */
  const keepMine = useCallback(() => {
    dispatchSync({ type: "keep_mine" });
  }, [dispatchSync]);

  const undoStep = useCallback<FilmProject["undoStep"]>(
    async (step) => {
      if (syncRef.current.phase === "loading") return "The film is still loading.";
      const steps = historyRef.current;
      if (steps.length < 2 || steps[steps.length - 1].at !== step.at) return "The film was changed again meanwhile.";
      writeHistory(steps.slice(0, -1));
      dispatchSync({ type: "edited" });
      // On disk before the next Undo is asked for, which may be one that the chat has to take back there.
      if (syncRef.current.phase !== "conflict") await settle();
      return null;
    },
    [dispatchSync, historyRef, settle, writeHistory],
  );

  const undoMessage = useCallback<FilmProject["undoMessage"]>(
    async (messageId, request) => {
      const unsaved = await settle();
      if (unsaved) return unsaved;
      const id = filmRef.current.id;
      undoing.current = messageId;
      try {
        const refusal = await request();
        if (refusal) return refusal;
        const remote = await fetchFilm(id);
        if (!remote || filmRef.current.id !== id) return null;
        const film = parseFilm(remote.film);
        dispatchSync({ type: "external_update", remote: { rev: remote.rev, order: remote.order, film, sameAsLocal: sameFilmContent(filmRef.current, film) } });
        // A change of a drawing leaves film.json as it was, so no film arrives for it.
        const steps = historyRef.current;
        if (steps.length > 1 && steps[steps.length - 1].chatMessage === messageId) writeHistory(steps.slice(0, -1));
        return null;
      } finally {
        undoing.current = null;
      }
    },
    [dispatchSync, historyRef, filmRef, settle, undoing, writeHistory],
  );

  /** Load a project from the server into the open film, with the revision it has on disk. */
  const loadFilm = useCallback(
    async (id: string, fallback: Film | null): Promise<boolean> => {
      const seq = ++loadSeq.current;
      const started = dispatchSync({ type: "load_started", seq });
      if (started.rejected) return false;
      try {
        const loaded = await fetchFilm(id);
        if (loaded) return openFilmState(loaded.film, loaded.rev, loaded.order, seq);
        if (fallback) return openFilmState(fallback, null, 0, seq);
        dispatchSync({ type: "load_failed", seq });
        notify("danger", `Could not open ${id}`);
      } catch (err) {
        if (fallback) return openFilmState(fallback, null, 0, seq);
        dispatchSync({ type: "load_failed", seq });
        notify("danger", `Could not open ${id}: ${err instanceof Error ? err.message : String(err)}`);
      }
      return false;
    },
    [dispatchSync, notify, openFilmState],
  );

  /** Load another project, replacing the open film and its history; unsaved edits are saved first, never dropped. */
  const selectFilm = useCallback(
    async (id: string): Promise<Film | null> => {
      if (id === filmRef.current.id) {
        linkFilm(id);
        return filmRef.current;
      }
      if (!(await settleBeforeLeaving())) return null;
      if (!(await loadFilm(id, null))) return null;
      await rememberActiveFilm(id, readOnly);
      return filmRef.current;
    },
    [filmRef, loadFilm, readOnly, settleBeforeLeaving],
  );

  /** Add a newly created project to the switcher and open it. */
  const registerFilm = useCallback(
    async (next: Film): Promise<boolean> => {
      setFilmIds((prev) => Array.from(new Set([next.id, ...prev])));
      if (!(await settleBeforeLeaving())) return false;
      if (!(await loadFilm(next.id, next))) return false;
      await rememberActiveFilm(next.id, readOnly);
      return true;
    },
    [loadFilm, readOnly, settleBeforeLeaving],
  );

  // Restore the project list and the last active project on mount.
  useEffect(() => {
    let live = true;
    const seq = ++loadSeq.current;
    dispatchSync({ type: "load_started", seq });
    (async () => {
      let opened = false;
      try {
        const res = await fetch("/api/films");
        if (!res.ok) throw new Error(`Film list request failed (${res.status})`);
        const ids = (await res.json()) as string[];
        if (!live || !Array.isArray(ids) || ids.length === 0) return;
        setFilmIds(ids);

        // A link to one film wins over the film that was open last.
        let activeId = linkedFilm();
        const unknown = activeId !== null && !ids.includes(activeId);
        if (unknown) {
          notify("warn", `There is no film "${activeId}" here. The film you had open last is shown.`, { sticky: true });
          activeId = null;
        }
        if (!activeId) {
          try {
            activeId = localStorage.getItem("aideos_active_film_id");
          } catch (error) {
            console.warn("[Studio] Could not read the last film from this browser", error);
          }
        }
        if (!activeId || !ids.includes(activeId)) {
          try {
            const activeRes = await fetch("/api/active-film");
            if (!activeRes.ok) throw new Error(`HTTP ${activeRes.status}`);
            const activeData = await activeRes.json();
            if (activeData.activeId && ids.includes(activeData.activeId)) activeId = activeData.activeId;
          } catch (error) {
            console.warn("[Studio] Could not restore the active film", error);
          }
        }
        if (!activeId || !ids.includes(activeId)) {
          activeId = ids[0];
        }

        const loaded = await fetchFilm(activeId);
        if (live && loaded) {
          if (unknown) linkFilm(activeId);
          // Only a user pick (selectFilm, registerFilm) writes the pointer: a late write here would
          // overwrite a pointer set while this load was in flight.
          opened = openFilmState(loaded.film, loaded.rev, loaded.order, seq);
        }
      } catch (err) {
        // A film the server cannot read is named with its reason; offline or server-less, the bundled film stays open.
        if (!live) return;
        if (err instanceof FilmReadError) notify("danger", `Could not open ${err.filmId}: ${err.message}`);
        else console.warn("[Studio] Could not restore the project", err);
      } finally {
        if (live && !opened) dispatchSync({ type: "load_failed", seq });
      }
    })();
    return () => {
      live = false;
    };
  }, [dispatchSync, notify, openFilmState]);

  useFilmStream({
    filmId: film.id,
    initialFilm,
    filmRef,
    dispatchSync,
    retryFailedSave,
  });

  const timeline = useMemo(() => {
    try {
      return buildTimeline(film, film.voiceover?.durationSec);
    } catch (err) {
      console.warn("[timeline] could not be built", err);
      return null;
    }
  }, [film]);

  const durationFrames = timeline ? totalFrames(timeline) : 300;

  const validation = useMemo<ProjectValidation>(() => {
    try {
      validateFilmAudioAndAssets(film);
      return { ok: true, message: "Schema rules healthy" };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Validation error" };
    }
  }, [film]);

  const audioDurationSec = useMemo(() => {
    if (film.voiceover?.durationSec && film.voiceover.durationSec > 0) return film.voiceover.durationSec;
    if (!film.shots || film.shots.length === 0) return undefined;
    const total = film.shots.reduce((acc, s) => acc + (s.dur || 3), 0);
    return total > 0 ? total : undefined;
  }, [film]);

  return {
    film,
    filmIds,
    isLoading: sync.phase === "loading",
    saving: sync.phase === "saving",
    lastSavedAt,
    isDirty: hasUnsavedEdits(sync),
    conflict: sync.phase === "conflict" ? { remoteFilm: sync.remote.film } : null,
    lastStep: history.length > 1 ? history[history.length - 1] : null,
    cleanRev: sync.phase === "clean" ? sync.rev : null,
    validation,
    durationFrames,
    durationSec: durationFrames / (film.fps || DEFAULT_FPS),
    audioDurationSec,
    timeline,
    toasts,
    commit,
    saveFilm,
    undoStep,
    undoMessage,
    save,
    settleBeforeLeaving,
    selectFilm,
    registerFilm,
    keepMine,
    takeTheirs,
    setChatEdit,
    notify,
    updateToast,
    dismissToast,
  };
}
