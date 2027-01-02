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

import { useCallback, useMemo, useRef, useState } from "react";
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
import { fetchFilm } from "./filmRequests";
import { sameFilmContent, useFilmHistory, type ChatEdit, type HistoryEntry } from "./useFilmHistory";
import { useFilmLoader } from "./useFilmLoader";
import { useFilmSaving, type SaveFilmOptions, type SaveOutcome } from "./useFilmSaving";
import { useFilmStream, type FilmListChangePayload } from "./useFilmStream";
import { useToasts, type NotifyOptions } from "./useToasts";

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
  /** The derived Short manifest (reel/film.json) when this film has one of its own, else null. */
  reelFilm: Film | null;
  /** True when the wide film's voiceover is the owner's Voice Booth recording. */
  longOwnVoice: boolean;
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
  /** Re-reads the open film and its Short manifest from the server (for example after Voice Booth attaches a take). */
  refreshFilm: () => Promise<void>;
  /** Suppresses the generic "Live update" toast briefly for a server-side change initiated by this tab (such as restoring a saved version). */
  markOwnFilmChange: () => void;
  registerFilm: (film: Film) => Promise<boolean>;
  /** Applies an authoritative film list after delete/restore and switches away cleanly if the open film was removed. */
  syncFilmList: (nextIds: string[], opts?: { deletedId?: string; restoredId?: string }) => Promise<void>;
  /** Monotonic counter bumped on every films_changed SSE event so FilmsHome refreshes pending agent deletion requests. */
  filmListVersion: number;
  /** Monotonic counter bumped on every versions_changed SSE event so open tabs refresh saved versions. */
  versionsVersion: number;
  /** Conflict resolution: keep the studio's film and let the next save replace the disk version. */
  keepMine: () => void;
  /** Conflict resolution: take the film from disk as a new undoable step. */
  takeTheirs: () => void;
  /** Says which chat message the film updates that arrive now belong to; null when they are nobody's. */
  setChatEdit: (edit: ChatEdit | null) => void;
  /** Marks incoming server updates for the next `durationMs` as caused by the owner's own Studio action so no "Live update" toast covers the screen. */
  markOwnUpdate: (durationMs?: number) => void;
  notify: (tone: NoteTone, text: string, options?: NotifyOptions) => number;
  updateToast: (id: number, patch: Partial<Omit<ToastMessage, "id">>) => void;
  dismissToast: (id: number) => void;
}

/** Project-wide editor state: the open film, its history, persistence and status messages. */
export function useFilmProject(
  initialFilm: Film,
  knownFilmIds: string[],
  readOnly: boolean,
  onActiveFilmRemoved?: (deletedId: string, replacement: Film | null) => void,
): FilmProject {
  const { toasts, notify, updateToast, dismissToast } = useToasts();
  const { history, historyRef, film, filmRef, undoing, writeHistory, pushHistory, applyRemoteFilm, setChatEdit, markOwnUpdate } = useFilmHistory(initialFilm, notify);
  const [auxState, setAuxState] = useState<{ reelFilm: Film | null; longOwnVoice: boolean }>({ reelFilm: null, longOwnVoice: false });
  const [filmListVersion, setFilmListVersion] = useState(0);
  const [versionsVersion, setVersionsVersion] = useState(0);

  // The sync machine is the one owner of loading / clean / dirty / saving / conflict. The ref is
  // read and written synchronously by `dispatchSync`, so two events in one tick never see a stale state.
  const syncRef = useRef<SyncState<Film>>(initialSyncState<Film>());
  const [sync, setSync] = useState<SyncState<Film>>(syncRef.current);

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

  const { lastSavedAt, save, retryFailedSave, saveFilm, settle, settleBeforeLeaving } = useFilmSaving({
    film,
    initialFilm,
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

  const { filmIds, selectFilm, registerFilm, syncFilmList, currentListEpoch } = useFilmLoader({
    initialFilm,
    knownFilmIds,
    readOnly,
    filmRef,
    dispatchSync,
    writeHistory,
    settleBeforeLeaving,
    notify,
    onAuxState: setAuxState,
    onActiveFilmRemoved,
  });

  const handleFilmListChanged = useCallback(
    (change: FilmListChangePayload) => {
      setFilmListVersion((v) => v + 1);
      if (change.action === "deleted") {
        void syncFilmList(change.filmIds, { deletedId: change.filmId });
      } else if (change.action === "restored") {
        void syncFilmList(change.filmIds, { restoredId: change.filmId });
      } else if (change.action === "created") {
        void syncFilmList(change.filmIds);
      }
    },
    [syncFilmList],
  );

  const handleFilmListSynced = useCallback(
    (ids: string[], expectedEpoch: number) => {
      setFilmListVersion((v) => v + 1);
      void syncFilmList(ids, { expectedEpoch });
    },
    [syncFilmList],
  );

  const handleVersionsChanged = useCallback(() => {
    setVersionsVersion((v) => v + 1);
  }, []);

  useFilmStream({
    filmId: film.id,
    initialFilm,
    filmRef,
    dispatchSync,
    retryFailedSave,
    onAuxState: setAuxState,
    getListEpoch: currentListEpoch,
    onFilmListChanged: handleFilmListChanged,
    onFilmListSynced: handleFilmListSynced,
    onVersionsChanged: handleVersionsChanged,
  });

  const refreshFilm = useCallback(async () => {
    const id = filmRef.current.id;
    markOwnUpdate(4000);
    try {
      const remote = await fetchFilm(id);
      if (!remote || filmRef.current.id !== id) return;
      setAuxState({ reelFilm: remote.reelFilm, longOwnVoice: remote.longOwnVoice });
      const incoming = parseFilm(remote.film);
      dispatchSync({
        type: "external_update",
        remote: { rev: remote.rev, order: remote.order, film: incoming, sameAsLocal: sameFilmContent(filmRef.current, incoming) },
      });
    } catch (error) {
      console.warn(`[Studio] Could not refresh ${id}`, error);
    }
  }, [dispatchSync, filmRef, markOwnUpdate]);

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
    reelFilm: auxState.reelFilm,
    longOwnVoice: auxState.longOwnVoice,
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
    refreshFilm,
    markOwnFilmChange: () => markOwnUpdate(2500),
    registerFilm,
    syncFilmList,
    filmListVersion,
    versionsVersion,
    keepMine,
    takeTheirs,
    setChatEdit,
    markOwnUpdate,
    notify,
    updateToast,
    dismissToast,
  };
}
