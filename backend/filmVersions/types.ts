/**
 * File Description: Shared types for Saved Versions of a film (Full film and Short together), safe to import in both the backend and the browser editor.
 * Inputs and outputs: plain JSON shapes exchanged between backend/filmVersions/, backend/server/routes/versions.ts and editor/src/.
 * Used by: backend/filmVersions/storage.ts, backend/filmVersions/store.ts, backend/server/routes/versions.ts, backend/agentBridge/traceBus.ts, editor/src/state/useFilmVersions.ts.
 */

import type { Film } from "../../src/dl/schema";

/** Whether a version was named by the person or saved automatically by the Studio before a big step. */
export type FilmVersionKind = "named" | "auto";

/** How one file inside a saved version is stored on disk. */
export type VersionFileStorage = "clone" | "blob" | "copy";

/** One saved version shown in the Studio list. */
export interface FilmVersion {
  id: string;
  name: string;
  kind: FilmVersionKind;
  /** Short plain reason when saved automatically (e.g. "Before new voice"). */
  reason?: string;
  createdAt: string;
  filmRev: string;
  reelRev: string | null;
  hasShort: boolean;
  durationSec: number;
  shortDurationSec: number | null;
  /** Plain-English summary of what changed from the previous version. */
  changeSummary: string;
  hasThumb: boolean;
  hasShortThumb: boolean;
  /** Real unique disk space attributed to this version (bytes). */
  realBytes: number;
  /** Total size of the version's files if copied without cloning or deduplication (bytes). */
  logicalBytes: number;
  voiceLabel: string | null;
  musicLabel: string | null;
  sceneCount: number;
}

/** Real disk space used by all saved versions of one film. */
export interface FilmVersionsDiskUsage {
  /** Real extra bytes on disk across all versions of this film. */
  totalRealBytes: number;
  /** Sum of logical sizes if every version were a full copy. */
  totalLogicalBytes: number;
  /** Free bytes remaining on the disk holding this film, or null when unavailable. */
  freeBytes: number | null;
  /** How big media files were stored ("clone" on APFS/reflink, "blobs" on ext4 dedup, "mixed"). */
  storageMode: "clone" | "blobs" | "mixed";
}

/** Reply of GET /api/films/:id/versions. */
export interface FilmVersionsListResponse {
  versions: FilmVersion[];
  disk: FilmVersionsDiskUsage;
  suggestedName: string;
  canSave: boolean;
  busyReason: string | null;
  /** Set once if an unfinished restore was automatically recovered on read. */
  recoveredNotice: string | null;
}

/** Reply of POST /api/films/:id/versions/:versionId/restore. */
export interface VersionRestoreReceipt {
  restoredVersion: FilmVersion;
  safetyVersion: FilmVersion;
  film: Film;
  reelFilm: Film | null;
  rev: string;
  order: number;
  undoVersionId: string;
  undoLabel: string;
}

/** Reply of GET /api/films/:id/versions/:versionId/preview. */
export interface VersionPreviewPayload {
  version: FilmVersion;
  film: Film;
  reelFilm: Film | null;
}

/** Real-time event broadcast when a film's saved versions list changes. */
export interface VersionsChangeEvent {
  filmId: string;
  action: "saved" | "restored" | "renamed" | "deleted" | "recovered";
  versionId?: string;
  timestamp: string;
}
