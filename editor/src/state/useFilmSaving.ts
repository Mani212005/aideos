/**
 * File Description: Film persistence, serialized saving, autosave scheduling and closing-tab save protection for Studio.
 * Inputs and outputs: open film, sync state and refs, access flag, commit and toast notifier -> save/saveFilm/settle/settleBeforeLeaving/retryFailedSave callbacks and lastSavedAt timestamp.
 * Used by: editor/src/state/useFilmProject.ts.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Film } from "../../../src/dl/schema";
import { persistFilm, saveBody } from "./filmRequests";
import {
  baseRevision,
  hasUnsavedEdits,
  type SyncEvent,
  type SyncState,
  type Transition,
} from "./filmSyncMachine";
import { sameFilmContent } from "./useFilmHistory";
import type { NotifyFn } from "./useToasts";

/** Quiet period after the last edit before the film is autosaved. */
const AUTOSAVE_DELAY_MS = 900;

/** The most a browser sends for a page that is already closing (64 KiB for all such requests together). */
const CLOSING_SAVE_MAX_BYTES = 60_000;

/** The result of asking the project to save a film: saved, or why not. */
export type SaveOutcome = { ok: true } | { ok: false; reason: string };

/** How saveFilm treats a film: `savedAs` names the revision a server route already wrote it at. */
export interface SaveFilmOptions {
  savedAs?: { rev: string; order: number };
}

interface UseFilmSavingInput {
  film: Film;
  initialFilm: Film;
  filmRef: RefObject<Film>;
  sync: SyncState<Film>;
  syncRef: RefObject<SyncState<Film>>;
  readOnly: boolean;
  dispatchSync: (event: SyncEvent<Film>) => Transition<Film>;
  commit: (next: Film, label: string) => void;
  notify: NotifyFn;
}

/** Owns serialized saving, autosave timers, reconnect retries and beforeunload save guards. */
export function useFilmSaving({
  film,
  initialFilm,
  filmRef,
  sync,
  syncRef,
  readOnly,
  dispatchSync,
  commit,
  notify,
}: UseFilmSavingInput) {
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const saveSeq = useRef(0);
  const inFlightSave = useRef<Promise<SaveOutcome> | null>(null);

  /** Send one film through the sync machine: one request in flight at a time, based on the revision it started from. */
  const runSave = useCallback(
    (announce: boolean, closing = false): Promise<SaveOutcome> => {
      const target = filmRef.current;
      const base = baseRevision(syncRef.current);
      const seq = ++saveSeq.current;
      const started = dispatchSync({ type: "save_started", seq });
      if (started.rejected) return Promise.resolve({ ok: false, reason: started.rejected });
      const run = (async (): Promise<SaveOutcome> => {
        const res = await persistFilm(target, base, closing);
        if (res.kind === "saved") {
          dispatchSync({ type: "save_succeeded", seq, rev: res.rev, order: res.order });
          setLastSavedAt(Date.now());
          if (announce) notify("success", `Saved ${target.id}`);
          return { ok: true };
        }
        if (res.kind === "conflict") {
          const remote = { ...res.remote, sameAsLocal: sameFilmContent(filmRef.current, res.remote.film) };
          dispatchSync({ type: "save_conflicted", seq, remote });
          return { ok: false, reason: "The film was changed somewhere else; choose Keep mine or Use theirs." };
        }
        dispatchSync({ type: "save_failed", seq });
        notify("danger", announce ? res.error : `Autosave failed: ${res.error}`);
        return { ok: false, reason: res.error };
      })();
      inFlightSave.current = run;
      void run.finally(() => {
        if (inFlightSave.current === run) inFlightSave.current = null;
      });
      return run;
    },
    [dispatchSync, filmRef, notify, syncRef],
  );

  /** Save the film the machine is ready to save, after any request in flight has settled. */
  const saveWhenReady = useCallback(
    async (announce: boolean): Promise<SaveOutcome> => {
      if (readOnly) return { ok: false, reason: "This Studio is read-only." };
      if (filmRef.current === initialFilm) return { ok: true };
      if (inFlightSave.current) await inFlightSave.current;
      if (filmRef.current === initialFilm) return { ok: true };
      const phase = syncRef.current.phase;
      if (phase === "conflict") {
        const reason = "The film was changed somewhere else; choose Keep mine or Use theirs before saving.";
        notify("danger", reason);
        return { ok: false, reason };
      }
      if (phase === "loading") return { ok: false, reason: "The film is still loading." };
      return runSave(announce);
    },
    [filmRef, initialFilm, notify, readOnly, runSave, syncRef],
  );

  /** Write the current film to disk through the dev server. */
  const save = useCallback(async () => {
    await saveWhenReady(true);
  }, [saveWhenReady]);

  /** Save edits whose last save failed, once the server can be reached again; a save refused for a conflict still needs the user's choice. */
  const retryFailedSave = useCallback(() => {
    if (syncRef.current.phase === "dirty" && syncRef.current.failed) void saveWhenReady(false);
  }, [saveWhenReady, syncRef]);

  /** Commit a film (unless it is already the open one) and save exactly that film, or follow the revision a server route wrote it at. */
  const saveFilm = useCallback(
    async (next: Film, label: string, options: SaveFilmOptions = {}): Promise<SaveOutcome> => {
      if (syncRef.current.phase === "loading") return { ok: false, reason: "The film is still loading." };
      if (next !== filmRef.current && JSON.stringify(next) !== JSON.stringify(filmRef.current)) commit(next, label);
      if (options.savedAs) {
        dispatchSync({ type: "server_wrote", rev: options.savedAs.rev, order: options.savedAs.order });
        setLastSavedAt(Date.now());
        return { ok: true };
      }
      return saveWhenReady(false);
    },
    [commit, dispatchSync, filmRef, saveWhenReady, syncRef],
  );

  /** Get every edit onto the disk; answers with why it is not there. */
  const settle = useCallback(async (): Promise<string | null> => {
    if (inFlightSave.current) await inFlightSave.current;
    if (!hasUnsavedEdits(syncRef.current)) return null;
    const saved = await saveWhenReady(false);
    return saved.ok ? null : saved.reason;
  }, [saveWhenReady, syncRef]);

  /** Get the open film into a state it can be left in: finish any save, save pending edits, and say why if it cannot. */
  const settleBeforeLeaving = useCallback(async (): Promise<boolean> => {
    if (inFlightSave.current) await inFlightSave.current;
    if (syncRef.current.phase === "dirty") await saveWhenReady(false);
    if (!hasUnsavedEdits(syncRef.current)) return true;
    notify(
      "danger",
      syncRef.current.phase === "conflict"
        ? "This film changed somewhere else: choose Keep mine or Use theirs before switching project."
        : "Your latest edits are not saved yet: fix the save problem before switching project.",
    );
    return false;
  }, [notify, saveWhenReady, syncRef]);

  // Autosave shortly after the film settles, so edits survive a reload without a manual save. A save
  // that failed is not retried on a timer: the next edit, a manual save or the connection's return retries it.
  useEffect(() => {
    if (sync.phase !== "dirty" || sync.failed) return;
    const timer = window.setTimeout(() => {
      void saveWhenReady(false);
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [sync, film, saveWhenReady]);

  // Edits not on disk yet exist only on this page. When it closes or reloads (Vite reloads it by itself when the Studio server
  // comes back) a fresh edit is saved on the way out, and the browser asks first when that is not certain to work: the last
  // save failed, one is still running, the film is in conflict or too large.
  useEffect(() => {
    if (readOnly) return;
    const saveBeforeLeaving = (event: BeforeUnloadEvent) => {
      const state = syncRef.current;
      if (state.phase === "clean" || state.phase === "loading") return;
      const fresh = state.phase === "dirty" && !state.failed;
      if (fresh && new Blob([saveBody(filmRef.current, baseRevision(state))]).size <= CLOSING_SAVE_MAX_BYTES) void runSave(false, true);
      else event.preventDefault();
    };
    window.addEventListener("online", retryFailedSave);
    window.addEventListener("beforeunload", saveBeforeLeaving);
    return () => {
      window.removeEventListener("online", retryFailedSave);
      window.removeEventListener("beforeunload", saveBeforeLeaving);
    };
  }, [filmRef, readOnly, retryFailedSave, runSave, syncRef]);

  return {
    lastSavedAt,
    save,
    retryFailedSave,
    saveFilm,
    settle,
    settleBeforeLeaving,
  };
}
