/**
 * File Description: The Studio server's own film writes and the watcher that tells the Studio about outside edits. A save goes through the film store and is remembered by its revision, so the watcher never replays a Studio save as an outside edit.
 * Inputs and outputs: film ids, films and finished B-roll clips -> films written through backend/pipeline/filmStore.ts; outside film edits in the videos folder -> film updates on the trace bus.
 * Used by: backend/server/studioServer.ts, backend/server/routes/broll.ts, backend/server/studioVoice.ts, backend/server/routes/projects.ts.
 */

import fs from "node:fs";
import { filmSchema, type Film } from "../../src/dl/schema";
import { withFootage } from "../../src/dl/footageWiring";
import { traceBus } from "../agentBridge/index";
import { shortAfterSave } from "../beatTiming/reel";
import { persistStudioSoundtrack } from "../designSpec/soundtrackStudio";
import { filmRevision, revisionOfFilm } from "../filmRevision";
import { FILM_ID, isFilmFileName, readStoredFilm, writeFilm as writeStoredFilm, writtenFilmFilePath, type WriteFilmOptions } from "../pipeline/filmStore";
import { getVideosDir } from "../videoPackageLoader";

// Revisions this server wrote, so the external-file watcher cannot replay a studio save (or one undone since) as an outside edit.
const studioFilmWrites = new Map<string, string>();

// Writes a film through the one film store (backend/pipeline/filmStore.ts) and returns the film as written with its revision.
// The owner's save also persists the studio soundtrack authoring data before either file lands, and brings the Short along when cuts are on the beat.
export function writeFilm(filmId: string, incoming: Film, options: Omit<WriteFilmOptions, 'beforeWrite'>): { film: Film; rev: string } {
  const followShort = options.owner ? shortAfterSave(filmId, incoming) : null;
  const film = writeStoredFilm(filmId, incoming, { ...options, beforeWrite: options.owner ? persistStudioSoundtrack : undefined });
  followShort?.().catch((error: unknown) => console.warn(`[beat] The Short of ${filmId} did not follow: ${error instanceof Error ? error.message : String(error)}`));
  const rev = revisionOfFilm(film);
  studioFilmWrites.set(filmId, rev);
  return { film, rev };
}

// Wires a finished B-roll clip into its shot by the shared footage rule (src/dl/footageWiring.ts), captioned the way the Look lens captions it, and persists the film.
export function wireStudioFootage(filmId: string, shotId: string, relPath: string, promptText: string): void {
  const stored = readStoredFilm(filmId);
  if (!stored) throw new Error(`no film found for "${filmId}"`);
  const { film, rev: baseRev } = stored;
  const shot = film.shots.find((s) => s.id === shotId);
  writeFilm(filmId, withFootage(film, shotId, relPath, shot?.visualDirection || promptText || 'GPU B-Roll'), { owner: false, baseRev });
  console.log(`[broll] Successfully wired ${relPath} into shot ${shotId} of ${filmId}`);
}

// Optional voice metadata can disappear during a rebuild. Other failures need a diagnostic.
export function warnOnReadFailure(file: string, error: unknown): void {
  if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') console.warn('[Studio] Could not read', file, error);
}

let filmWatcher: fs.FSWatcher | null = null;
const debounceTimers = new Map<string, NodeJS.Timeout>();
const FILM_WATCHER_RETRY_DELAY_MS = 1000;
const FILM_WATCHER_MAX_RESTARTS = 5;
const FILM_WATCHER_HEALTHY_RESET_MS = 60_000;
let filmWatcherRestarts = 0;
let filmWatcherAttachedAt = 0;

// Closes a failed film watcher and re-attaches it after a short delay, at most a bounded number of times in a row without a healthy minute, while the videos directory exists
function handleFilmWatcherError(failed: fs.FSWatcher, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  console.warn(`[filmWatcher] Watcher on the videos directory failed: ${reason}`);
  try {
    failed.close();
  } catch (closeError) {
    console.warn(`[filmWatcher] Could not close the failed watcher: ${closeError instanceof Error ? closeError.message : String(closeError)}`);
  }
  if (filmWatcher === failed) filmWatcher = null;
  if (Date.now() - filmWatcherAttachedAt >= FILM_WATCHER_HEALTHY_RESET_MS) filmWatcherRestarts = 0;
  if (filmWatcherRestarts >= FILM_WATCHER_MAX_RESTARTS) {
    console.warn(`[filmWatcher] Gave up re-attaching after ${FILM_WATCHER_MAX_RESTARTS} failures in a row; external film.json edits will not reach the studio until restart.`);
    return;
  }
  filmWatcherRestarts += 1;
  const timer = setTimeout(() => {
    if (filmWatcher) return;
    if (!fs.existsSync(getVideosDir())) {
      console.warn('[filmWatcher] Videos directory is gone; not re-attaching the watcher.');
      return;
    }
    startFilmWatcher();
    if (filmWatcher) console.warn(`[filmWatcher] Re-attached the watcher on the videos directory (attempt ${filmWatcherRestarts} of ${FILM_WATCHER_MAX_RESTARTS}).`);
  }, FILM_WATCHER_RETRY_DELAY_MS);
  timer.unref();
}

// Watches the videos directory for external modifications to film.json and broadcasts updates
export function startFilmWatcher(): void {
  if (filmWatcher) return;
  const videosDir = getVideosDir();
  if (!fs.existsSync(videosDir)) {
    try {
      fs.mkdirSync(videosDir, { recursive: true });
    } catch (error) {
      console.warn('[filmWatcher] Could not create the package directory:', error);
      return;
    }
  }

  try {
    const watcher = fs.watch(videosDir, { recursive: true }, (_eventType, filename) => {
      if (!filename || !isFilmFileName(filename)) return;
      const parts = filename.split(/[/\\]/);
      const slug = parts.length > 1 ? parts[0] : null;
      if (!slug || !FILM_ID.test(slug)) return;

      const existingTimer = debounceTimers.get(slug);
      if (existingTimer) clearTimeout(existingTimer);

      const timer = setTimeout(() => {
        debounceTimers.delete(slug);
        const filmPath = writtenFilmFilePath(slug);
        try {
          const raw = fs.readFileSync(filmPath, 'utf8');
          const rev = filmRevision(raw);
          if (studioFilmWrites.get(slug) === rev) return;
          const parsedJson = JSON.parse(raw);
          const parsed = filmSchema.safeParse(parsedJson);
          if (parsed.success) {
            traceBus.notifyFilmUpdated(slug, parsed.data, rev);
          } else {
            console.warn('[filmWatcher] Invalid film', slug, parsed.error.issues);
          }
        } catch (error) {
          warnOnReadFailure(filmPath, error);
        }
      }, 100);

      timer.unref();
      debounceTimers.set(slug, timer);
    });

    filmWatcher = watcher;
    filmWatcherAttachedAt = Date.now();
    watcher.on('error', error => handleFilmWatcherError(watcher, error));
    watcher.unref();
  } catch (err) {
    console.warn('[filmWatcher] Could not attach watcher on videos directory:', err);
  }
}
