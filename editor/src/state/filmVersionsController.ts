/**
 * File Description: Pure async state coordinator for Saved Versions, isolating race guards (latest lookAt wins, stopLooking/restore cancel late lookAt answers, and switching films cancels late responses from the previous film) and named-version deletion confirmation rules so both React hooks and unit tests share one source of truth.
 * Inputs and outputs: active film id, injectable HTTP/callback ports, and user actions -> consistent version list, viewing preview, undo handle, and error state without cross-film leaks.
 * Used by: editor/src/state/useFilmVersions.ts, backend/filmVersions/uiLogic.test.ts.
 */

import type {
  FilmVersion,
  FilmVersionsDiskUsage,
  FilmVersionsListResponse,
  VersionPreviewPayload,
  VersionRestoreReceipt,
} from "../../../backend/filmVersions/types";

export interface VersionsControllerState {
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
  lastUndo: { versionId: string; label: string; restoredRev: string } | null;
}

export interface VersionsControllerPorts {
  getFilmId: () => string;
  isReadOnly: () => boolean;
  getState: () => VersionsControllerState;
  setState: (patch: Partial<VersionsControllerState>) => void;
  settleBeforeAction: () => Promise<boolean>;
  markOwnFilmChange: (rev?: string | null) => void;
  refreshFilmSilently: () => Promise<void>;
  bumpPicture: () => void;
  notify: (
    tone: "info" | "success" | "warn" | "danger",
    text: string,
    options?: {
      detail?: string;
      durationMs?: number;
      sticky?: boolean;
      action?: { label: string; onClick: () => void | Promise<void> };
    },
  ) => void;
  fetchJson: (
    url: string,
    init?: RequestInit,
  ) => Promise<{ ok: boolean; status: number; data: unknown }>;
}

/** Named versions must never vanish on a single click of the bin icon. */
export function needsDeleteConfirm(version: Pick<FilmVersion, "kind">): boolean {
  return version.kind === "named";
}

export function initialVersionsControllerState(): VersionsControllerState {
  return {
    versions: [],
    disk: null,
    suggestedName: "Saved version",
    canSave: true,
    busyReason: null,
    loading: false,
    saving: false,
    restoringId: null,
    viewing: null,
    compareMode: false,
    error: null,
    lastUndo: null,
  };
}

/** Creates a race-safe async coordinator bound to the active film id. */
export function createFilmVersionsController(ports: VersionsControllerPorts) {
  let listSeq = 0;
  let lookSeq = 0;
  let lastRecoveryNotice = "";

  const isSameFilm = (reqFilmId: string): boolean => ports.getFilmId() === reqFilmId;

  const applyList = (reqFilmId: string, data: FilmVersionsListResponse): boolean => {
    if (!isSameFilm(reqFilmId)) return false;
    const current = ports.getState();
    const stillViewing =
      current.viewing && data.versions.some((v) => v.id === current.viewing?.version.id)
        ? current.viewing
        : null;
    ports.setState({
      versions: data.versions,
      disk: data.disk,
      suggestedName: data.suggestedName || "Saved version",
      canSave: data.canSave,
      busyReason: data.busyReason,
      viewing: stillViewing,
      compareMode: stillViewing ? current.compareMode : false,
    });
    if (data.recoveredNotice && data.recoveredNotice !== lastRecoveryNotice) {
      lastRecoveryNotice = data.recoveredNotice;
      ports.notify("warn", data.recoveredNotice, { sticky: true });
    }
    return true;
  };

  /** Resets all state and invalidates every in-flight request when switching to another film. */
  const resetForFilmChange = (): void => {
    listSeq += 1;
    lookSeq += 1;
    lastRecoveryNotice = "";
    ports.setState(initialVersionsControllerState());
  };

  const refresh = async (): Promise<void> => {
    const reqFilmId = ports.getFilmId();
    if (!reqFilmId || ports.isReadOnly()) return;
    const seq = ++listSeq;
    ports.setState({ loading: true });
    try {
      const res = await ports.fetchJson(`/api/films/${encodeURIComponent(reqFilmId)}/versions`);
      if (!isSameFilm(reqFilmId) || seq !== listSeq) return;
      if (!res.ok || !res.data) return;
      applyList(reqFilmId, res.data as FilmVersionsListResponse);
    } catch {
      // Transient fetch errors stay non-blocking.
    } finally {
      if (isSameFilm(reqFilmId) && seq === listSeq) {
        ports.setState({ loading: false });
      }
    }
  };

  const stopLooking = (): void => {
    lookSeq += 1;
    ports.setState({ viewing: null, compareMode: false });
  };

  const lookAt = async (versionId: string): Promise<void> => {
    const reqFilmId = ports.getFilmId();
    if (!reqFilmId || ports.isReadOnly()) return;
    const seq = ++lookSeq;
    ports.setState({ error: null });
    try {
      const res = await ports.fetchJson(
        `/api/films/${encodeURIComponent(reqFilmId)}/versions/${encodeURIComponent(versionId)}/preview`,
      );
      if (!isSameFilm(reqFilmId) || seq !== lookSeq) return;
      const data = res.data as (VersionPreviewPayload & { error?: string }) | null;
      if (!res.ok || !data?.film) {
        ports.setState({ error: data?.error || "Could not open this saved version." });
        return;
      }
      ports.setState({ viewing: data });
    } catch (err) {
      if (!isSameFilm(reqFilmId) || seq !== lookSeq) return;
      ports.setState({ error: err instanceof Error ? err.message : "Could not open this saved version." });
    }
  };

  const performRestore = async (
    versionId: string,
    opts?: { isUndo?: boolean; expectedRev?: string },
  ): Promise<{ ok: boolean; receipt?: VersionRestoreReceipt; error?: string }> => {
    const reqFilmId = ports.getFilmId();
    if (!reqFilmId || ports.isReadOnly()) return { ok: false, error: "Read-only mode." };
    // Cancel any in-flight lookAt so a slow preview response never re-enters looking mode after restore.
    lookSeq += 1;
    ports.setState({ error: null });

    const settled = await ports.settleBeforeAction();
    if (!isSameFilm(reqFilmId)) return { ok: false };
    if (!settled) {
      const msg = "Resolve your open edits first before going back to an older version.";
      ports.setState({ error: msg });
      return { ok: false, error: msg };
    }

    ports.setState({ restoringId: versionId });
    ports.markOwnFilmChange(null);
    try {
      const res = await ports.fetchJson(
        `/api/films/${encodeURIComponent(reqFilmId)}/versions/${encodeURIComponent(versionId)}/restore`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(opts?.expectedRev ? { baseRev: opts.expectedRev } : {}),
            ...(opts?.isUndo ? { isUndo: true } : {}),
          }),
        },
      );
      if (!isSameFilm(reqFilmId)) return { ok: false };
      const data = res.data as
        | (VersionRestoreReceipt & {
            versions?: FilmVersion[];
            disk?: FilmVersionsDiskUsage;
            suggestedName?: string;
            error?: string;
          })
        | null;
      if (!res.ok || !data) {
        const msg = data?.error || "Could not go back to this version.";
        ports.setState({ error: msg });
        return { ok: false, error: msg };
      }
      ports.markOwnFilmChange(data.rev);
      const patch: Partial<VersionsControllerState> = {
        viewing: null,
        compareMode: false,
      };
      if (Array.isArray(data.versions)) patch.versions = data.versions;
      if (data.disk) patch.disk = data.disk;
      if (data.suggestedName) patch.suggestedName = data.suggestedName;
      ports.setState(patch);
      await ports.refreshFilmSilently();
      if (!isSameFilm(reqFilmId)) return { ok: false };
      ports.bumpPicture();
      return { ok: true, receipt: data };
    } catch (err) {
      if (!isSameFilm(reqFilmId)) return { ok: false };
      const msg = err instanceof Error ? err.message : "Could not go back to this version.";
      ports.setState({ error: msg });
      return { ok: false, error: msg };
    } finally {
      if (isSameFilm(reqFilmId)) {
        ports.setState({ restoringId: null });
      }
    }
  };

  const undoLastRestore = async (): Promise<string | null> => {
    const reqFilmId = ports.getFilmId();
    const lastUndo = ports.getState().lastUndo;
    if (!lastUndo) return "Nothing to undo.";
    const result = await performRestore(lastUndo.versionId, {
      isUndo: true,
      expectedRev: lastUndo.restoredRev,
    });
    if (!isSameFilm(reqFilmId)) return null;
    if (!result.ok) return result.error ?? "Could not undo going back.";
    ports.setState({ lastUndo: null });
    ports.notify("success", "Undid going back. Your earlier film is back.");
    return null;
  };

  const restoreVersion = async (versionId: string): Promise<boolean> => {
    const reqFilmId = ports.getFilmId();
    const result = await performRestore(versionId);
    if (!isSameFilm(reqFilmId) || !result.ok || !result.receipt) return false;
    const { receipt } = result;
    ports.setState({
      lastUndo: {
        versionId: receipt.undoVersionId,
        label: receipt.undoLabel,
        restoredRev: receipt.rev,
      },
    });
    ports.notify("success", `Went back to "${receipt.restoredVersion.name}".`, {
      detail: "A copy from right before was kept in Saved versions.",
      durationMs: 9000,
      action: {
        label: "Undo",
        onClick: async () => {
          if (!isSameFilm(reqFilmId)) return;
          const undoRes = await performRestore(receipt.undoVersionId, {
            isUndo: true,
            expectedRev: receipt.rev,
          });
          if (!isSameFilm(reqFilmId)) return;
          if (undoRes.ok) {
            ports.setState({ lastUndo: null });
            ports.notify("success", "Undid going back. Your earlier film is back.");
          } else if (undoRes.error) {
            ports.notify("warn", undoRes.error);
          }
        },
      },
    });
    return true;
  };

  const saveVersion = async (name: string): Promise<boolean> => {
    const reqFilmId = ports.getFilmId();
    if (!reqFilmId || ports.isReadOnly()) return false;
    ports.setState({ error: null });
    const settled = await ports.settleBeforeAction();
    if (!isSameFilm(reqFilmId)) return false;
    if (!settled) {
      ports.setState({ error: "Resolve your open edits first before saving a version." });
      return false;
    }
    ports.setState({ saving: true });
    try {
      const res = await ports.fetchJson(`/api/films/${encodeURIComponent(reqFilmId)}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() || undefined }),
      });
      if (!isSameFilm(reqFilmId)) return false;
      const data = res.data as (FilmVersionsListResponse & { version?: FilmVersion; error?: string }) | null;
      if (!res.ok || !data) {
        ports.setState({ error: data?.error || "Could not save this version." });
        return false;
      }
      applyList(reqFilmId, data);
      const savedName = data.version?.name ?? (name.trim() || "Saved version");
      ports.notify("success", `Saved "${savedName}"`, {
        detail: data.version?.hasShort ? "Full film and Short saved together." : undefined,
      });
      return true;
    } catch (err) {
      if (!isSameFilm(reqFilmId)) return false;
      ports.setState({ error: err instanceof Error ? err.message : "Could not save this version." });
      return false;
    } finally {
      if (isSameFilm(reqFilmId)) {
        ports.setState({ saving: false });
      }
    }
  };

  const renameVersion = async (versionId: string, name: string): Promise<boolean> => {
    const reqFilmId = ports.getFilmId();
    if (!reqFilmId || ports.isReadOnly() || !name.trim()) return false;
    ports.setState({ error: null });
    try {
      const res = await ports.fetchJson(
        `/api/films/${encodeURIComponent(reqFilmId)}/versions/${encodeURIComponent(versionId)}/rename`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: name.trim() }),
        },
      );
      if (!isSameFilm(reqFilmId)) return false;
      const data = res.data as (FilmVersionsListResponse & { version?: FilmVersion; error?: string }) | null;
      if (!res.ok || !data) {
        ports.setState({ error: data?.error || "Could not rename this version." });
        return false;
      }
      applyList(reqFilmId, data);
      const currentViewing = ports.getState().viewing;
      if (currentViewing && currentViewing.version.id === versionId && data.version) {
        ports.setState({ viewing: { ...currentViewing, version: data.version } });
      }
      return true;
    } catch (err) {
      if (!isSameFilm(reqFilmId)) return false;
      ports.setState({ error: err instanceof Error ? err.message : "Could not rename this version." });
      return false;
    }
  };

  const deleteVersion = async (versionId: string): Promise<boolean> => {
    const reqFilmId = ports.getFilmId();
    if (!reqFilmId || ports.isReadOnly()) return false;
    ports.setState({ error: null });
    try {
      const res = await ports.fetchJson(
        `/api/films/${encodeURIComponent(reqFilmId)}/versions/${encodeURIComponent(versionId)}`,
        { method: "DELETE" },
      );
      if (!isSameFilm(reqFilmId)) return false;
      const data = res.data as (FilmVersionsListResponse & { error?: string }) | null;
      if (!res.ok || !data) {
        ports.setState({ error: data?.error || "Could not remove this saved version." });
        return false;
      }
      applyList(reqFilmId, data);
      if (ports.getState().viewing?.version.id === versionId) {
        lookSeq += 1;
        ports.setState({ viewing: null, compareMode: false });
      }
      if (ports.getState().lastUndo?.versionId === versionId) {
        ports.setState({ lastUndo: null });
      }
      return true;
    } catch (err) {
      if (!isSameFilm(reqFilmId)) return false;
      ports.setState({ error: err instanceof Error ? err.message : "Could not remove this saved version." });
      return false;
    }
  };

  return {
    resetForFilmChange,
    refresh,
    lookAt,
    stopLooking,
    saveVersion,
    restoreVersion,
    undoLastRestore,
    renameVersion,
    deleteVersion,
  };
}
