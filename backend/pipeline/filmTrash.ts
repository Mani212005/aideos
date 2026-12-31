/**
 * File Description: Safe, reversible deletion and restoration of film packages, plus agent deletion requests that wait for the owner's yes.
 * Personal film folders move in one atomic rename to videos/.deleted/ on the same disk so recordings are never lost and two deleted films with the same name both survive. Built-in examples stay untouched in examples/ and are remembered in videos/.hidden-examples.json.
 * Inputs and outputs: a film slug, optional busy check and restore token -> DeletedFilmReceipt, RestoredFilmReceipt, or FilmDeleteRefusalError.
 * Used by: backend/server/routes/projects.ts, backend/pipeline/filmTrashCli.ts, backend/mcp/server.ts, backend/pipeline/filmTrash.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import { traceBus } from "../agentBridge/traceBus";
import { writeJsonAtomic } from "../fsAtomic";
import { REPO_ROOT } from "../paths";
import { sleepSync } from "../proc";
import { resolveInside, SAFE_ID as FILM_ID } from "../studioRequest";
import {
  getDeletedFilmsDir,
  getHiddenExamplesPath,
  getVideosDir,
  isExamplePackage,
  listVideoPackages,
  readHiddenExamples,
  RESERVED_PACKAGE_NAMES,
} from "../videoPackageLoader";
import {
  CorruptFilmError,
  hasFilm,
  packageDir,
  readActiveFilmSource,
  readFilm,
  readFilmTitleInDir,
  restoreActiveFilmSource,
  setActiveFilm,
  withFilmLock,
} from "./filmStore";

/** Valid folder name inside videos/.deleted/: <slug>-YYYYMMDDTHHMMSSZ-<hex>. */
const TRASH_NAME_RE = /^[a-z0-9-]+-\d{8}T\d{6}Z-[a-f0-9]{6,16}$/;

/** File inside getVideosDir() holding agent deletion requests waiting for the owner's decision. */
const DELETE_REQUESTS_FILE_NAME = ".delete-requests.json";

/** How long a delete/restore waits for another delete/restore in the same videos folder. */
const TRASH_LOCK_WAIT_MS = 15_000;

export type FilmDeleteErrorCode = "invalid_id" | "not_found" | "busy" | "conflict";

/** Typed refusal for delete/restore operations so HTTP routes, CLI and MCP all report clear status and plain words. */
export class FilmDeleteRefusalError extends Error {
  readonly status: 400 | 404 | 409;
  readonly code: FilmDeleteErrorCode;

  // Keeps the HTTP status and code beside a plain-English message.
  constructor(status: 400 | 404 | 409, code: FilmDeleteErrorCode, message: string) {
    super(message);
    this.name = "FilmDeleteRefusalError";
    this.status = status;
    this.code = code;
  }
}

/** Everything needed to undo one exact film deletion. */
export interface RestoreFilmToken {
  /** Folder name inside videos/.deleted when a personal folder was moved; null for an example-only hide. */
  trashName: string | null;
  /** True when this delete added the slug to .hidden-examples.json, so Undo removes it. */
  unhideExample: boolean;
  /** True when the slug was the explicit active film before deletion. */
  wasActive: boolean;
}

/** Result of deleting a film safely. */
export interface DeletedFilmReceipt {
  id: string;
  title: string;
  kind: "personal" | "example";
  trashName: string | null;
  trashPath: string | null;
  /** Human-readable path to the deleted films folder (e.g. "videos/.deleted"). */
  trashLocation: string;
  restore: RestoreFilmToken;
  filmIds: string[];
}

/** Result of restoring a deleted film. */
export interface RestoredFilmReceipt {
  id: string;
  title: string;
  filmIds: string[];
}

/** One entry currently stored in videos/.deleted/. */
export interface DeletedFilmEntry {
  trashName: string;
  slug: string;
  title: string;
  deletedAt: string;
  trashPath: string;
}

/** An agent's request asking the owner whether a film may be deleted. */
export interface FilmDeletionRequest {
  film: string;
  title: string;
  revision: string;
  reason: string;
  proposedAt: string;
}

export interface DeleteFilmOptions {
  /** Returns a plain-English reason if the film cannot be deleted right now (exporting, recording, team working), or null when safe. */
  busyReason?: (slug: string) => string | null;
}

// Formats the deleted films folder concisely for user-facing messages.
export function formatTrashLocation(): string {
  const deletedDir = getDeletedFilmsDir();
  const rel = path.relative(REPO_ROOT, deletedDir);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel;
  return deletedDir;
}

// Validates a film slug strictly against traversal, odd characters and reserved names.
function assertValidFilmSlug(slug: string): void {
  if (!slug || !FILM_ID.test(slug) || RESERVED_PACKAGE_NAMES.has(slug)) {
    throw new FilmDeleteRefusalError(
      400,
      "invalid_id",
      `"${slug}" is not a valid film id (lowercase letters, digits and dashes only).`,
    );
  }
  const resolved = resolveInside(getVideosDir(), slug);
  if (!resolved) {
    throw new FilmDeleteRefusalError(400, "invalid_id", `"${slug}" is not a valid film id.`);
  }
}

// Validates a trash entry name strictly so restore can never escape videos/.deleted/.
function assertValidTrashName(trashName: string): string {
  if (!TRASH_NAME_RE.test(trashName)) {
    throw new FilmDeleteRefusalError(400, "invalid_id", `"${trashName}" is not a valid deleted film entry.`);
  }
  const resolved = resolveInside(getDeletedFilmsDir(), trashName);
  if (!resolved) {
    throw new FilmDeleteRefusalError(400, "invalid_id", `"${trashName}" is not a valid deleted film entry.`);
  }
  return resolved;
}

// Runs one delete, restore or request update while holding the videos-folder trash lock.
function withVideosTrashLock<T>(body: () => T): T {
  const videosDir = getVideosDir();
  fs.mkdirSync(videosDir, { recursive: true });
  const lockPath = path.join(videosDir, ".trash.lock");
  const deadline = Date.now() + TRASH_LOCK_WAIT_MS;
  let release: () => void;
  for (;;) {
    try {
      release = lockfile.lockSync(videosDir, {
        realpath: false,
        lockfilePath: lockPath,
        stale: 10_000,
        onCompromised: () => {},
      });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || Date.now() > deadline) throw error;
      sleepSync(20);
    }
  }
  try {
    return body();
  } finally {
    release();
  }
}

// Writes the hidden built-in examples list atomically (or removes the file when empty).
function writeHiddenExamples(hidden: ReadonlySet<string>): void {
  const file = getHiddenExamplesPath();
  const sorted = [...hidden].sort();
  if (sorted.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  writeJsonAtomic(file, { hidden: sorted });
}

// Reads a display title from a folder when possible, falling back cleanly to the slug even if film.json is missing or corrupt.
function readTitleBestEffort(slug: string, dir?: string): string {
  if (dir) {
    return readFilmTitleInDir(dir) ?? slug;
  }
  try {
    const film = readFilm(slug);
    if (film?.title && film.title.trim()) return film.title.trim();
  } catch (error) {
    if (!(error instanceof CorruptFilmError)) throw error;
  }
  return slug;
}

// Builds a unique destination path inside videos/.deleted/ so two deleted films with the same slug both survive.
function allocateTrashEntry(slug: string): { trashName: string; trashPath: string } {
  const deletedDir = getDeletedFilmsDir();
  fs.mkdirSync(deletedDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  for (let attempt = 0; attempt < 16; attempt++) {
    const suffix = crypto.randomBytes(3).toString("hex");
    const trashName = `${slug}-${stamp}-${suffix}`;
    const trashPath = path.join(deletedDir, trashName);
    if (!fs.existsSync(trashPath)) return { trashName, trashPath };
  }
  throw new Error(`Could not allocate a unique folder name in ${formatTrashLocation()} for "${slug}".`);
}

// Lists the visible film ids that actually have a readable/present film.json.
function currentVisibleFilmIds(): string[] {
  return listVideoPackages().filter(hasFilm);
}

// Reads pending deletion requests from videos/.delete-requests.json.
function readDeleteRequestsRaw(): FilmDeletionRequest[] {
  const file = path.join(getVideosDir(), DELETE_REQUESTS_FILE_NAME);
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    const parsed = JSON.parse(raw) as { requests?: unknown };
    if (!Array.isArray(parsed?.requests)) return [];
    return parsed.requests.filter(
      (item): item is FilmDeletionRequest =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as FilmDeletionRequest).film === "string" &&
        typeof (item as FilmDeletionRequest).title === "string" &&
        typeof (item as FilmDeletionRequest).revision === "string" &&
        typeof (item as FilmDeletionRequest).reason === "string" &&
        typeof (item as FilmDeletionRequest).proposedAt === "string",
    );
  } catch {
    return [];
  }
}

// Writes pending deletion requests atomically (or removes the file when empty).
function writeDeleteRequestsRaw(requests: FilmDeletionRequest[]): void {
  const file = path.join(getVideosDir(), DELETE_REQUESTS_FILE_NAME);
  if (requests.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  writeJsonAtomic(file, { requests });
}

// Drops any pending deletion request for a film slug.
function clearDeleteRequestUnlocked(slug: string): boolean {
  const existing = readDeleteRequestsRaw();
  const next = existing.filter((req) => req.film !== slug);
  if (next.length === existing.length) return false;
  writeDeleteRequestsRaw(next);
  return true;
}

/**
 * Deletes a film safely without erasing its files:
 * - Personal package folders move in one atomic rename into videos/.deleted/<slug>-<stamp>-<rand>.
 * - Built-in examples are recorded in videos/.hidden-examples.json while examples/ stays untouched.
 * - Refuses in plain English when `busyReason` reports active work (export, recording, team/agent).
 */
export function deleteFilm(slug: string, options: DeleteFilmOptions = {}): DeletedFilmReceipt {
  assertValidFilmSlug(slug);

  return withVideosTrashLock(() => {
    const busy = options.busyReason?.(slug);
    if (busy) {
      throw new FilmDeleteRefusalError(409, "busy", busy);
    }

    const personalDir = packageDir(slug);
    const personalStat = fs.lstatSync(personalDir, { throwIfNoEntry: false });
    const personalExists = personalStat?.isDirectory() === true;
    const exampleExists = isExamplePackage(slug);
    const hidden = readHiddenExamples();
    const hiddenBefore = hidden.has(slug);
    const exampleVisible = exampleExists && !hiddenBefore;

    if (!personalExists && !exampleVisible) {
      throw new FilmDeleteRefusalError(404, "not_found", `Film "${slug}" was not found.`);
    }

    const title = personalExists ? readTitleBestEffort(slug, personalDir) : readTitleBestEffort(slug);
    const wasActive = readActiveFilmSource() === slug;

    let trashName: string | null = null;
    let trashPath: string | null = null;

    if (personalExists) {
      // Wait for any in-flight film.json write on this folder to finish, then release .film.lock before renaming.
      try {
        withFilmLock(personalDir, () => {});
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ELOCKED") {
          throw new FilmDeleteRefusalError(
            409,
            "busy",
            "This film is being saved right now. Wait a moment and try again.",
          );
        }
        throw error;
      }
      const allocated = allocateTrashEntry(slug);
      fs.renameSync(personalDir, allocated.trashPath);
      trashName = allocated.trashName;
      trashPath = allocated.trashPath;
    }

    const unhideExample = exampleExists && !hiddenBefore;
    if (exampleExists && !hiddenBefore) {
      hidden.add(slug);
      writeHiddenExamples(hidden);
    }

    if (wasActive) {
      restoreActiveFilmSource("");
    }

    clearDeleteRequestUnlocked(slug);

    const filmIds = currentVisibleFilmIds();
    traceBus.notifyFilmListChanged("deleted", slug, filmIds);

    return {
      id: slug,
      title,
      kind: personalExists ? "personal" : "example",
      trashName,
      trashPath,
      trashLocation: formatTrashLocation(),
      restore: {
        trashName,
        unhideExample,
        wasActive,
      },
      filmIds,
    };
  });
}

/** Restores a film previously deleted by `deleteFilm`, moving its folder back atomically and/or unhiding the example. */
export function restoreDeletedFilm(slug: string, token: RestoreFilmToken): RestoredFilmReceipt {
  assertValidFilmSlug(slug);
  if (!token || (token.trashName === null && !token.unhideExample)) {
    throw new FilmDeleteRefusalError(400, "invalid_id", "Nothing to restore.");
  }

  return withVideosTrashLock(() => {
    const personalDir = packageDir(slug);

    if (token.trashName !== null) {
      const trashPath = assertValidTrashName(token.trashName);
      const trashStat = fs.lstatSync(trashPath, { throwIfNoEntry: false });
      if (!trashStat?.isDirectory()) {
        throw new FilmDeleteRefusalError(
          404,
          "not_found",
          `Could not find the deleted folder for "${slug}" in ${formatTrashLocation()}.`,
        );
      }
      if (fs.existsSync(personalDir)) {
        throw new FilmDeleteRefusalError(
          409,
          "conflict",
          `Cannot restore "${slug}" because a film with that name already exists.`,
        );
      }
      fs.renameSync(trashPath, personalDir);
    }

    if (token.unhideExample) {
      const hidden = readHiddenExamples();
      if (hidden.delete(slug)) {
        writeHiddenExamples(hidden);
      }
    }

    if (token.wasActive) {
      setActiveFilm(slug);
    }

    const title = readTitleBestEffort(slug);
    const filmIds = currentVisibleFilmIds();
    traceBus.notifyFilmListChanged("restored", slug, filmIds);

    return {
      id: slug,
      title,
      filmIds,
    };
  });
}

/** True when this film's folder is gone because it was deleted. A late save must not make it again: Undo refuses to restore onto it. */
export function isDeletedFilm(slug: string): boolean {
  return !fs.existsSync(packageDir(slug)) && listDeletedFilms().some((entry) => entry.slug === slug);
}

/** Lists every deleted personal film currently kept in videos/.deleted/, newest first. */
export function listDeletedFilms(): DeletedFilmEntry[] {
  const deletedDir = getDeletedFilmsDir();
  if (!fs.existsSync(deletedDir)) return [];
  const entries: DeletedFilmEntry[] = [];
  for (const dirent of fs.readdirSync(deletedDir, { withFileTypes: true })) {
    if (!dirent.isDirectory() || dirent.name.startsWith(".")) continue;
    const match = /^([a-z0-9-]+)-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[a-f0-9]+$/.exec(dirent.name);
    if (!match) continue;
    const [, slug, year, month, day, hour, minute, second] = match;
    const trashPath = path.join(deletedDir, dirent.name);
    entries.push({
      trashName: dirent.name,
      slug,
      title: readTitleBestEffort(slug, trashPath),
      deletedAt: `${year}-${month}-${day}T${hour}:${minute}:${second}Z`,
      trashPath,
    });
  }
  return entries.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || b.trashName.localeCompare(a.trashName));
}

/** Lists the built-in examples hidden for this videos folder. */
export function listHiddenExamples(): string[] {
  return [...readHiddenExamples()].sort();
}

/** Restores the newest deleted copy of `slug` (or a named entry) and/or unhides a hidden example. */
export function restoreFilmBySlug(slug: string, entryName?: string): RestoredFilmReceipt {
  assertValidFilmSlug(slug);
  const matching = listDeletedFilms().filter((entry) => entry.slug === slug);
  const picked = entryName ? matching.find((entry) => entry.trashName === entryName) : matching[0];
  const hidden = readHiddenExamples().has(slug) && isExamplePackage(slug);

  if (entryName && !picked) {
    throw new FilmDeleteRefusalError(
      404,
      "not_found",
      `No deleted entry "${entryName}" for "${slug}" in ${formatTrashLocation()}.`,
    );
  }
  if (!picked && !hidden) {
    throw new FilmDeleteRefusalError(
      404,
      "not_found",
      `No deleted copy or hidden example found for "${slug}" in ${formatTrashLocation()}.`,
    );
  }
  return restoreDeletedFilm(slug, {
    trashName: picked?.trashName ?? null,
    unhideExample: hidden,
    wasActive: false,
  });
}

/** Records an agent's proposal to delete a film; nothing is moved or hidden until the owner confirms. */
export function proposeFilmDeletion(
  slug: string,
  reason: string,
  options: DeleteFilmOptions = {},
): FilmDeletionRequest {
  assertValidFilmSlug(slug);
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new FilmDeleteRefusalError(400, "invalid_id", "Explain in plain words why you suggest deleting this film.");
  }

  return withVideosTrashLock(() => {
    const busy = options.busyReason?.(slug);
    if (busy) {
      throw new FilmDeleteRefusalError(409, "busy", busy);
    }

    const personalDir = packageDir(slug);
    const personalExists = fs.lstatSync(personalDir, { throwIfNoEntry: false })?.isDirectory() === true;
    const exampleVisible = isExamplePackage(slug) && !readHiddenExamples().has(slug);
    if (!personalExists && !exampleVisible) {
      throw new FilmDeleteRefusalError(404, "not_found", `Film "${slug}" was not found.`);
    }

    const title = personalExists ? readTitleBestEffort(slug, personalDir) : readTitleBestEffort(slug);
    const request: FilmDeletionRequest = {
      film: slug,
      title,
      revision: crypto.randomUUID(),
      reason: trimmedReason,
      proposedAt: new Date().toISOString(),
    };
    const next = [...readDeleteRequestsRaw().filter((item) => item.film !== slug), request];
    writeDeleteRequestsRaw(next);
    traceBus.notifyFilmListChanged("deletion_requested", slug, currentVisibleFilmIds());
    return request;
  });
}

/** Lists pending agent deletion requests for films that still exist. */
export function listFilmDeletionRequests(): FilmDeletionRequest[] {
  const hidden = readHiddenExamples();
  return readDeleteRequestsRaw().filter((req) => {
    if (!FILM_ID.test(req.film)) return false;
    const personalExists = fs.lstatSync(packageDir(req.film), { throwIfNoEntry: false })?.isDirectory() === true;
    const exampleVisible = isExamplePackage(req.film) && !hidden.has(req.film);
    return personalExists || exampleVisible;
  });
}

/** Dismisses a pending agent deletion request without deleting the film. */
export function dismissFilmDeletionRequest(slug: string): boolean {
  assertValidFilmSlug(slug);
  return withVideosTrashLock(() => {
    const removed = clearDeleteRequestUnlocked(slug);
    if (removed) {
      traceBus.notifyFilmListChanged("deletion_dismissed", slug, currentVisibleFilmIds());
    }
    return removed;
  });
}

/** Confirms a pending agent deletion request (checking its revision matches what the owner saw) and deletes the film. */
export function confirmFilmDeletionRequest(
  slug: string,
  revision: string,
  options: DeleteFilmOptions = {},
): DeletedFilmReceipt {
  assertValidFilmSlug(slug);
  const current = listFilmDeletionRequests().find((req) => req.film === slug);
  if (!current || current.revision !== revision) {
    throw new FilmDeleteRefusalError(
      409,
      "conflict",
      "The deletion request changed or was already handled. Refresh the page and check again.",
    );
  }
  return deleteFilm(slug, options);
}
