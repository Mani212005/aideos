/**
 * File Description: Studio React state hook for Saved Versions: lists versions, saves with a prefilled name, opens an older version for read-only viewing or side-by-side comparison without touching today's film, restores with Undo (including header Undo integration), renames, deletes, and refreshes live across tabs via /api/events.
 * Inputs and outputs: active film id, FilmProject, readOnly flag, versionsVersion SSE counter -> FilmVersions state and actions.
 * Used by: editor/src/App.tsx, editor/src/screens/EditStage.tsx, editor/src/components/versions/VersionsShelf.tsx, editor/src/components/versions/VersionStageBanner.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  FilmVersion,
  FilmVersionsDiskUsage,
  VersionPreviewPayload,
} from "../../../backend/filmVersions/types";
import {
  createFilmVersionsController,
  initialVersionsControllerState,
  type VersionsControllerState,
} from "./filmVersionsController";
import type { FilmProject } from "./useFilmProject";

export interface VersionUndoHandle {
  /** Human-readable label shown in the Undo button tooltip. */
  label: string;
  /** Restores the automatic safety version created before the last restore. Returns null on success or a refusal string. */
  undo: () => Promise<string | null>;
}

export interface FilmVersions {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggleOpen: () => void;
  versions: FilmVersion[];
  disk: FilmVersionsDiskUsage | null;
  suggestedName: string;
  canSave: boolean;
  busyReason: string | null;
  loading: boolean;
  saving: boolean;
  restoringId: string | null;
  viewing: VersionPreviewPayload | null;
  compareMode: boolean;
  error: string | null;
  clearError: () => void;
  toggleCompareMode: () => void;
  refresh: () => Promise<void>;
  saveVersion: (name: string) => Promise<boolean>;
  lookAt: (versionId: string) => Promise<void>;
  stopLooking: () => void;
  restoreVersion: (versionId: string) => Promise<boolean>;
  renameVersion: (versionId: string, name: string) => Promise<boolean>;
  deleteVersion: (versionId: string) => Promise<boolean>;
  versionUndo: VersionUndoHandle | null;
}

export function useFilmVersions(
  filmId: string,
  project: FilmProject,
  readOnly: boolean,
  versionsVersion: number,
  onBumpedPicture?: () => void,
): FilmVersions {
  const [open, setOpen] = useState(false);
  const [state, setStateRaw] = useState<VersionsControllerState>(() => initialVersionsControllerState());

  const stateRef = useRef(state);
  stateRef.current = state;
  const filmIdRef = useRef(filmId);
  filmIdRef.current = filmId;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const projectRef = useRef(project);
  projectRef.current = project;
  const bumpedRef = useRef(onBumpedPicture);
  bumpedRef.current = onBumpedPicture;

  const setState = useCallback((patch: Partial<VersionsControllerState>) => {
    setStateRaw((prev) => {
      const next = { ...prev, ...patch };
      stateRef.current = next;
      return next;
    });
  }, []);

  const controller = useMemo(
    () =>
      createFilmVersionsController({
        getFilmId: () => filmIdRef.current,
        isReadOnly: () => readOnlyRef.current,
        getState: () => stateRef.current,
        setState,
        settleBeforeAction: () => projectRef.current.settleBeforeLeaving(),
        markOwnFilmChange: () => projectRef.current.markOwnFilmChange(),
        refreshFilmSilently: () => projectRef.current.refreshFilm(),
        bumpPicture: () => bumpedRef.current?.(),
        notify: (tone, text, options) => {
          projectRef.current.notify(tone, text, options);
        },
        fetchJson: async (url, init) => {
          const res = await fetch(url, init);
          const data = await res.json().catch(() => null);
          return { ok: res.ok, status: res.status, data };
        },
      }),
    [setState],
  );

  // Reset state and cancel any in-flight requests from the previous film whenever the active film changes.
  useEffect(() => {
    controller.resetForFilmChange();
    if (!filmId || readOnly) return;
    void controller.refresh();
  }, [controller, filmId, readOnly]);

  // Refresh whenever the server broadcasts versions_changed over /api/events (two tabs, team, voice booth).
  useEffect(() => {
    if (versionsVersion === 0 || !filmId || readOnly) return;
    void controller.refresh();
  }, [controller, filmId, readOnly, versionsVersion]);

  // Refresh busy/free-space state when opening the shelf.
  useEffect(() => {
    if (!open || !filmId || readOnly) return;
    void controller.refresh();
  }, [controller, filmId, open, readOnly]);

  // Clear header versionUndo if the owner edits the film afterwards so header Undo returns to normal edits.
  useEffect(() => {
    const activeUndo = stateRef.current.lastUndo;
    if (!activeUndo) return;
    if (project.isDirty || (project.cleanRev !== null && project.cleanRev !== activeUndo.restoredRev)) {
      setState({ lastUndo: null });
    }
  }, [project.cleanRev, project.isDirty, setState]);

  const versionUndo = useMemo<VersionUndoHandle | null>(
    () =>
      state.lastUndo
        ? {
            label: state.lastUndo.label,
            undo: controller.undoLastRestore,
          }
        : null,
    [controller.undoLastRestore, state.lastUndo],
  );

  return {
    open,
    setOpen,
    toggleOpen: () => setOpen((was) => !was),
    versions: state.versions,
    disk: state.disk,
    suggestedName: state.suggestedName,
    canSave: state.canSave,
    busyReason: state.busyReason,
    loading: state.loading,
    saving: state.saving,
    restoringId: state.restoringId,
    viewing: state.viewing,
    compareMode: state.compareMode,
    error: state.error,
    clearError: () => setState({ error: null }),
    toggleCompareMode: () => setState({ compareMode: !stateRef.current.compareMode }),
    refresh: controller.refresh,
    saveVersion: controller.saveVersion,
    lookAt: controller.lookAt,
    stopLooking: controller.stopLooking,
    restoreVersion: controller.restoreVersion,
    renameVersion: controller.renameVersion,
    deleteVersion: controller.deleteVersion,
    versionUndo,
  };
}
