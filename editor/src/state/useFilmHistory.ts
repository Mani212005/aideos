/**
 * File Description: Undo history stack, chat-edit grouping and remote-film merging for the open film in Studio.
 * Inputs and outputs: initial film and toast notifier -> current film, history refs, history writers, remote-update applier and chat-edit marker.
 * Used by: editor/src/state/useFilmProject.ts.
 */

import { useCallback, useRef, useState } from "react";
import { parseFilm, type Film } from "../../../src/dl/schema";
import type { SyncEffect } from "./filmSyncMachine";
import type { NotifyFn } from "./useToasts";

/** How many past states the editor keeps. Deep enough for a long session, bounded for memory. */
const HISTORY_LIMIT = 80;

/** The artwork of a film with a new voice is built within this time. */
const NEW_VOICE_MS = 10_000;

export interface HistoryEntry {
  film: Film;
  /** What the step did, in the owner's words; null for one that was made elsewhere and so has no name. */
  label: string | null;
  at: number;
  /** The chat message this step came from; all its film updates are one step. */
  chatMessage?: string;
}

/** A chat message that is changing the film. */
export interface ChatEdit {
  messageId: string;
  label: string;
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
    },
  };
}

/** True when two films hold the same content, or differ only by the measurements the backend adds when it writes one. */
export function sameFilmContent(local: Film, remote: Film): boolean {
  const incoming = parseFilm(remote);
  return (
    JSON.stringify(incoming) === JSON.stringify(parseFilm(local)) ||
    JSON.stringify(parseFilm(withMeasurements(local, incoming))) === JSON.stringify(incoming)
  );
}

/** Owns the open film's undo stack, refs, remote-film merge rules and active chat-edit tracking. */
export function useFilmHistory(initialFilm: Film, notify: NotifyFn) {
  // The chat message whose changes arrive now, and what Undo calls them.
  const chatEdit = useRef<ChatEdit | null>(null);
  // The chat message that is being taken back: the film that arrives now is the one from before it.
  const undoing = useRef<string | null>(null);
  // Suppresses "Live update" notices while the owner's own Studio action (such as clicking Use) writes film.json on the server.
  const suppressLiveNoticeUntil = useRef<number>(0);
  const [history, setHistory] = useState<HistoryEntry[]>([
    { film: initialFilm, label: "Opened project", at: Date.now() },
  ]);

  const historyRef = useRef(history);
  historyRef.current = history;

  const film = history[history.length - 1].film;
  const filmRef = useRef(film);
  filmRef.current = film;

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
      if (Date.now() > suppressLiveNoticeUntil.current) {
        notify("info", `⚡ Live update: ${incoming.title || incoming.id} updated`);
      }
    },
    [notify, pushHistory, writeHistory],
  );

  const setChatEdit = useCallback((edit: ChatEdit | null) => {
    chatEdit.current = edit;
  }, []);

  const markOwnUpdate = useCallback((durationMs = 8000) => {
    suppressLiveNoticeUntil.current = Math.max(suppressLiveNoticeUntil.current, Date.now() + durationMs);
  }, []);

  return {
    history,
    historyRef,
    film,
    filmRef,
    undoing,
    writeHistory,
    pushHistory,
    applyRemoteFilm,
    setChatEdit,
    markOwnUpdate,
  };
}
