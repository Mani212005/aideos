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
  baseRevision,
  hasUnsavedEdits,
  initialSyncState,
  transition,
  type RemoteFilm,
  type SyncEffect,
  type SyncEvent,
  type SyncState,
  type Transition,
} from "./filmSyncMachine";
import { readResponseJson } from "./readResponseJson";

/** How many past states the editor keeps. Deep enough for a long session, bounded for memory. */
const HISTORY_LIMIT = 80;

/** Quiet period after the last edit before the film is autosaved. */
const AUTOSAVE_DELAY_MS = 900;

/** Wait before the live-update stream reconnects after it drops. */
const RECONNECT_DELAY_MS = 4000;

export interface HistoryEntry {
  film: Film;
  /** What the step did, in the owner's words; null for one that was made elsewhere and so has no name. */
  label: string | null;
  at: number;
  /** The chat message this step came from; all its film updates are one step. */
  chatMessage?: string;
}

export interface ProjectValidation {
  ok: boolean;
  message: string;
}

/** The result of asking the project to save a film: saved, or why not. */
export type SaveOutcome = { ok: true } | { ok: false; reason: string };

/** How saveFilm treats a film: `savedAs` names the revision a server route already wrote it at. */
export interface SaveFilmOptions {
  savedAs?: { rev: string; order: number };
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

type PersistResult =
  | { kind: "saved"; rev: string; order: number }
  | { kind: "conflict"; remote: RemoteFilm<Film> }
  | { kind: "failed"; error: string };

/** The artwork of a film with a new voice is built within this time. */
const NEW_VOICE_MS = 10_000;

/** The most a browser sends for a page that is already closing (64 KiB for all such requests together). */
const CLOSING_SAVE_MAX_BYTES = 60_000;

/** The request body that saves a film, naming the revision it started from. */
function saveBody(film: Film, baseRev: string | null): string {
  return JSON.stringify(baseRev ? { film, baseRev } : { film });
}

/** Persist a film to the dev server; a stale base revision comes back as a conflict. A `closing` save is finished by the browser after the page is gone. */
async function persistFilm(film: Film, baseRev: string | null, closing: boolean): Promise<PersistResult> {
  try {
    const res = await fetch(`/api/films/${film.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: saveBody(film, baseRev),
      keepalive: closing,
    });
    const payload = (await readResponseJson(res)) as
      | { ok?: boolean; error?: string; issues?: string[]; rev?: string; order?: number; film?: Film; code?: string }
      | null;
    if (res.status === 409 && payload?.code === "stale_revision" && payload.film) {
      return { kind: "conflict", remote: { rev: payload.rev ?? null, order: payload.order ?? 0, film: parseFilm(payload.film), sameAsLocal: false } };
    }
    if (!res.ok) {
      return { kind: "failed", error: payload?.issues?.join("\n") ?? payload?.error ?? `Save failed (${res.status})` };
    }
    if (payload?.ok !== true || typeof payload.rev !== "string" || !payload.rev.trim()) {
      return { kind: "failed", error: payload?.error || "The server did not confirm a saved revision." };
    }
    return { kind: "saved", rev: payload.rev, order: payload.order ?? 0 };
  } catch (err) {
    return { kind: "failed", error: err instanceof Error ? err.message : String(err) };
  }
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

/** The server has the film but cannot read it, and says why (for example a corrupt film.json). */
class FilmReadError extends Error {
  readonly filmId: string;

  // Keeps the film id apart from the server's reason so each caller can phrase its own message.
  constructor(filmId: string, reason: string) {
    super(reason);
    this.name = "FilmReadError";
    this.filmId = filmId;
  }
}

/** Fetch a film and the revision it has on disk, or null when there is none; throws FilmReadError when the server cannot read it. */
async function fetchFilm(id: string): Promise<{ rev: string | null; order: number; film: Film } | null> {
  const res = await fetch(`/api/films/${id}`);
  const data = (await readResponseJson(res)) as { ok?: boolean; film?: Film; rev?: string; order?: number; error?: string } | null;
  if (res.status >= 500) throw new FilmReadError(id, data?.error || `the server answered ${res.status}`);
  if (!data?.ok || !data.film) return null;
  return { rev: data.rev ?? null, order: data.order ?? 0, film: data.film };
}

/** True when two films hold the same content, or differ only by the measurements the backend adds when it writes one. */
function sameFilmContent(local: Film, remote: Film): boolean {
  const incoming = parseFilm(remote);
  return (
    JSON.stringify(incoming) === JSON.stringify(parseFilm(local)) ||
    JSON.stringify(parseFilm(withMeasurements(local, incoming))) === JSON.stringify(incoming)
  );
}

/** Fold the backend's soundtrack measurements from `incoming` into `current` without touching anything else. */
function withMeasurements(current: Film, incoming: Film): Film {
  if (!current.soundtrack || !incoming.soundtrack) return current;
  return {
    ...current,
    soundtrack: {
      ...current.soundtrack,
      speech: incoming.soundtrack.speech,
      speechSource: incoming.soundtrack.speechSource,
      narrationPeakDb: incoming.soundtrack.narrationPeakDb,
      sections: current.soundtrack.sections.map((section, i) => ({
        ...section,
        sourceChannels: incoming.soundtrack?.sections[i]?.sourceChannels,
      })),
    },
  };
}

/** A chat message that is changing the film. */
interface ChatEdit {
  messageId: string;
  label: string;
}

/** Project-wide editor state: the open film, its history, persistence and status messages. */
export function useFilmProject(initialFilm: Film, knownFilmIds: string[], readOnly: boolean): FilmProject {
  // The chat message whose changes arrive now, and what Undo calls them.
  const chatEdit = useRef<ChatEdit | null>(null);
  // The chat message that is being taken back: the film that arrives now is the one from before it.
  const undoing = useRef<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([
    { film: initialFilm, label: "Opened project", at: Date.now() },
  ]);
  const [filmIds, setFilmIds] = useState<string[]>(knownFilmIds);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeq = useRef(1);

  // The sync machine is the one owner of loading / clean / dirty / saving / conflict. The ref is
  // read and written synchronously by `dispatchSync`, so two events in one tick never see a stale state.
  const syncRef = useRef<SyncState<Film>>(initialSyncState<Film>());
  const [sync, setSync] = useState<SyncState<Film>>(syncRef.current);
  const loadSeq = useRef(0);
  const saveSeq = useRef(0);
  const inFlightSave = useRef<Promise<SaveOutcome> | null>(null);

  const historyRef = useRef(history);
  historyRef.current = history;

  const film = history[history.length - 1].film;
  const filmRef = useRef(film);
  filmRef.current = film;

  /** Queue a non-blocking status message and return its id so it can be updated later. */
  const notify = useCallback(
    (tone: NoteTone, text: string, options?: { sticky?: boolean }) => {
      const id = toastSeq.current++;
      setToasts((prev) => [...prev.slice(-3), { id, tone, text, ...options }]);
      return id;
    },
    [],
  );

  /** Update a queued message in place, used to drive long-running job progress. */
  const updateToast = useCallback((id: number, patch: Partial<Omit<ToastMessage, "id">>) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  /** Remove a queued message. */
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  /** Replace the whole history, whose last step is the open film, keeping the refs in step with the rendered state. */
  const writeHistory = useCallback((entries: HistoryEntry[]) => {
    historyRef.current = entries;
    filmRef.current = entries[entries.length - 1].film;
    setHistory(entries);
  }, []);

  /** Append a film as one labelled history step without telling the sync machine (callers do that). */
  const pushHistory = useCallback(
    (next: Film, label: string | null) => {
      writeHistory([...historyRef.current, { film: next, label, at: Date.now() }].slice(-HISTORY_LIMIT));
    },
    [writeHistory],
  );

  /** Put another writer's film (or the backend's measurements of our own write) into the open film. */
  const applyRemoteFilm = useCallback(
    (effect: Extract<SyncEffect<Film>, { kind: "adopt" | "absorb" }>) => {
      const current = filmRef.current;
      const incoming = parseFilm(effect.film);
      if (effect.kind === "absorb") {
        // Our own write came back with the backend's measurements: fold those in, keep every newer edit.
        const merged = withMeasurements(current, incoming);
        if (JSON.stringify(parseFilm(merged)) === JSON.stringify(parseFilm(current))) return;
        writeHistory(historyRef.current.map((entry) => (entry.film === current ? { ...entry, film: merged } : entry)));
        return;
      }
      if (effect.source === "resolved") {
        pushHistory(incoming, null);
        return;
      }
      const steps = historyRef.current, last = steps[steps.length - 1], previous = steps[steps.length - 2];
      const isPrevious = previous !== undefined && JSON.stringify(parseFilm(previous.film)) === JSON.stringify(incoming);
      if (undoing.current) {
        // The step goes, and nothing takes its place: a new step here would be a way to bring back what was undone.
        const kept = steps.length > 1 && (last.chatMessage === undoing.current || isPrevious) ? steps.slice(0, -1) : steps;
        writeHistory(kept.map((entry, i) => (i === kept.length - 1 ? { ...entry, film: incoming } : entry)));
        undoing.current = null;
        return;
      }
      if (JSON.stringify(incoming) === JSON.stringify(parseFilm(current))) return;
      // Backend measurements update the current gesture without adding a second Undo step.
      if (JSON.stringify(parseFilm(withMeasurements(current, incoming))) === JSON.stringify(incoming)) {
        writeHistory(historyRef.current.map((entry) => (entry.film === current ? { ...entry, film: incoming } : entry)));
        return;
      }
      // The same message was taken back in another window of the Studio.
      if (last.chatMessage && isPrevious && (!chatEdit.current || chatEdit.current.messageId === last.chatMessage)) {
        writeHistory(steps.slice(0, -1));
        return;
      }
      if (chatEdit.current) {
        // The agent may write the film several times for one message; for the owner that is one change and one Undo.
        const { messageId, label } = chatEdit.current;
        const kept = last.chatMessage === messageId ? steps.slice(0, -1) : steps.slice(-(HISTORY_LIMIT - 1));
        writeHistory([...kept, { film: incoming, label, at: Date.now(), chatMessage: messageId }]);
        return;
      }
      // A new voice arrives as two films, first timed to it and then with its artwork built again; for the owner that is one step.
      const [had, has, gets] = [previous?.film, current, incoming].map((one) => one?.voiceover?.version);
      if (last.label === null && has === gets && had !== has && Date.now() - last.at < NEW_VOICE_MS) {
        writeHistory([...steps.slice(0, -1), { ...last, film: incoming }]);
        return;
      }
      pushHistory(incoming, null);
      notify("info", `⚡ Live update: ${incoming.title || incoming.id} updated`);
    },
    [notify, pushHistory, writeHistory],
  );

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
    [dispatchSync, notify],
  );

  /** Save the film the machine is ready to save, after any request in flight has settled. */
  const saveWhenReady = useCallback(
    async (announce: boolean): Promise<SaveOutcome> => {
      if (readOnly) return { ok: false, reason: "This Studio is read-only." };
      if (inFlightSave.current) await inFlightSave.current;
      const phase = syncRef.current.phase;
      if (phase === "conflict") {
        const reason = "The film was changed somewhere else; choose Keep mine or Use theirs before saving.";
        notify("danger", reason);
        return { ok: false, reason };
      }
      if (phase === "loading") return { ok: false, reason: "The film is still loading." };
      return runSave(announce);
    },
    [notify, readOnly, runSave],
  );

  /** Write the current film to disk through the dev server. */
  const save = useCallback(async () => {
    await saveWhenReady(true);
  }, [saveWhenReady]);

  /** Save edits whose last save failed, once the server can be reached again; a save refused for a conflict still needs the user's choice. */
  const retryFailedSave = useCallback(() => {
    if (syncRef.current.phase === "dirty" && syncRef.current.failed) void saveWhenReady(false);
  }, [saveWhenReady]);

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
    [commit, dispatchSync, saveWhenReady],
  );

  /** Take the film from disk after the studio and another writer both changed it. */
  const takeTheirs = useCallback(() => {
    dispatchSync({ type: "take_theirs" });
  }, [dispatchSync]);

  /** Keep the studio's film after a conflict; the next save replaces the disk version on purpose. */
  const keepMine = useCallback(() => {
    dispatchSync({ type: "keep_mine" });
  }, [dispatchSync]);

  /** Get every edit onto the disk; answers with why it is not there. */
  const settle = useCallback(async (): Promise<string | null> => {
    if (inFlightSave.current) await inFlightSave.current;
    if (!hasUnsavedEdits(syncRef.current)) return null;
    const saved = await saveWhenReady(false);
    return saved.ok ? null : saved.reason;
  }, [saveWhenReady]);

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
    [dispatchSync, settle, writeHistory],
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
    [dispatchSync, settle, writeHistory],
  );

  const setChatEdit = useCallback((edit: ChatEdit | null) => {
    chatEdit.current = edit;
  }, []);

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
  }, [notify, saveWhenReady]);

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
    [loadFilm, readOnly, settleBeforeLeaving],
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
  }, [readOnly, retryFailedSave, runSave]);

  // Live studio hot-reload: subscribe to film_updated events over the SSE trace transport. Every
  // (re)connection also reads the film from disk, because events missed while disconnected are not replayed.
  useEffect(() => {
    const activeId = film.id;

    let eventSource: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let isMounted = true;

    /** Hand a film written by anyone to the sync machine, which decides whether it is ours, new, or a conflict. */
    const deliver = (rev: string | null, order: number, incoming: Film) => {
      if (!isMounted) return;
      const remote: RemoteFilm<Film> = {
        rev,
        order,
        film: incoming,
        sameAsLocal: sameFilmContent(filmRef.current, incoming),
      };
      dispatchSync({ type: "external_update", remote });
    };

    /** Connect to the SSE endpoint to stream live film updates. */
    const connect = () => {
      if (!isMounted) return;
      try {
        const es = new EventSource(`/api/agent/trace?filmId=${encodeURIComponent(activeId)}`);
        eventSource = es;

        es.addEventListener("connected", () => {
          // On entry the temporary film has no package to refresh. Real films can also be named "untitled".
          if (filmRef.current === initialFilm) return;
          void fetchFilm(activeId)
            .then((remote) => {
              if (remote) deliver(remote.rev, remote.order, parseFilm(remote.film));
              if (isMounted) retryFailedSave();
            })
            .catch((error) => {
              if (isMounted) console.warn(`[Studio] Could not refresh ${activeId} after reconnecting`, error);
            });
        });

        es.addEventListener("film_updated", (event) => {
          if (!isMounted) return;
          try {
            const data = JSON.parse(event.data);
            if (data.filmId === activeId && data.film) {
              deliver(typeof data.rev === "string" ? data.rev : null, typeof data.order === "number" ? data.order : 0, parseFilm(data.film));
            }
          } catch (err) {
            console.warn("[useFilmProject] Error parsing live film update:", err);
          }
        });

        es.onerror = () => {
          if (!isMounted) return;
          es.close();
          reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
        };
      } catch (error) {
        console.warn("[Studio] Could not open the live film stream", error);
        reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
      }
    };

    connect();

    return () => {
      isMounted = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (eventSource) eventSource.close();
    };
  }, [dispatchSync, film.id, initialFilm, retryFailedSave]);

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
