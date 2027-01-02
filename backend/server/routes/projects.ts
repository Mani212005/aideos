/**
 * File Description: The Studio's project routes: the channels the Start box offers, a new project, the active film pointer, and the films list with reading and saving one film.
 * Inputs and outputs: Incoming HTTP requests -> JSON replies, or false when the request is not one of these (an /api/active-film request that is neither GET nor POST, and any request outside /api/films, goes on).
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { buildNewProjectFilm } from "../../newProjectFilm";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { type Film, filmSchema } from "../../../src/dl/schema";
import { newProjectFilmTheme } from "../../../src/projectTheme";
import { askedFormat } from "../../../src/vision";
import { decideSave } from "../../filmRevision";
import { slugify } from "../../scriptIntake";
import { readActiveFilmId, setActiveFilm, hasFilm, readFilm, readPackageRevision, readStoredFilm, StaleFilmError, writtenFilmFilePath } from "../../pipeline/filmStore";
import { ownVoiceState } from "../../ownVoice";
import { readReelFilm } from "../../reelCut/store";
import {
  confirmFilmDeletionRequest,
  deleteFilm,
  dismissFilmDeletionRequest,
  FilmDeleteRefusalError,
  listFilmDeletionRequests,
  restoreDeletedFilm,
} from "../../pipeline/filmTrash";
import { getVideosDir, listVideoPackages, resolvePackageDir } from "../../videoPackageLoader";
import { checkVision, readVision, saveVision } from "../../vision/store";
import { listChannelProfiles } from "../../channels/store";
import { settleFilm } from "../../filmSettings";
import { withoutVoice } from "../../../src/dl/productionControls";
import { sharedCinemaPreviewEngine } from "../../preview/cinemaPreview";
import { isLocalStudioPage, isOwnerClick } from "../../studioApiGuard";
import { filmBusyReason } from "../filmActivity";
import { writeFilm } from "../studioFilms";
import { readBody, sendFilmReadError, sendJson, sendStaleFilm } from "../http";
import { assertFilmWriteAssetsExist } from "../../timeline/layerAssetCheck";
import { plainTextToTaggedScript, wholeTitle } from "../../scriptIntake";
import { syncNarrationLog } from "../../narrationLog";
import { DEFAULT_KOKORO_SPEED } from "../../tts";
import { traceBus } from "../../agentBridge/index";
import { REPO_ROOT } from "../../paths";
import { OwnerStoryboardRefusal, parseOwnerStoryboardUploads, saveOwnerStoryboard } from "../../storyboard/ownerStoryboard";
import { disableStoryboardGate, enableStoryboardGate } from "../../storyboard/storyboardStore";
import { SAFE_ID as FILM_ID } from "../../studioRequest";

// Media sources in a film are relative to public/ (what staticFile() resolves against).
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');

/** Refusal thrown when a new film cannot be created, carrying its HTTP status and optional code. */
class CreateProjectRefusal extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "CreateProjectRefusal";
    this.status = status;
    this.code = code;
  }
}

/** The body of POST /api/projects/new as the Start box sends it; the checks in createProjectFilm are its only validation. */
export interface NewProjectBody {
  title?: string;
  id?: string;
  script?: string;
  theme?: string;
  accent?: string;
  voice?: string;
  voiceSpeed?: unknown;
  autoCompile?: unknown;
  vision?: unknown;
  storyboard?: unknown;
  storyboardMode?: unknown;
}

/** Result of creating a new film package on disk. */
export interface CreatedProjectFilm {
  id: string;
  film: Film;
  script: string;
  storyboard?: ReturnType<typeof saveOwnerStoryboard>;
}

/** Derives a short title from the first meaningful line of a script, matching the Studio Start box. */
export function deriveFilmTitleFromScript(script: string): string {
  const line = script
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !/^#+\s*\w*\s*$/.test(l) && !/^\[[A-Z ]+\]$/.test(l) && !/^##\s*\d+:\d+/.test(l));
  const opening = (line ?? "").replace(/^#+\s*/, "").replace(/^\[[A-Z ]+\]\s*/, "").split(/(?<=[.?!])\s+/)[0];
  const title = wholeTitle(opening, 28, "");
  return title.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || "Film";
}

/** Picks a unique lowercase slug that does not collide with an existing film package or script folder. */
export function pickUniqueFilmId(title: string): string {
  const base = slugify(title) || "film";
  const taken = new Set(listVideoPackages());
  const exists = (candidate: string) =>
    taken.has(candidate) ||
    fs.existsSync(writtenFilmFilePath(candidate)) ||
    fs.existsSync(path.join(resolvePackageDir(candidate), "script.md"));
  if (!exists(base)) return base;
  let n = 2;
  while (exists(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** Creates a new film package with its vision answers, storyboard gate, script.md and initial compiled film.json. */
export function createProjectFilm(
  body: NewProjectBody | null | undefined,
  writtenBy: "the owner in the Studio" | "the owner in the terminal" | "an agent" = "the owner in the Studio",
): CreatedProjectFilm {
  const videosDir = getVideosDir();
  const {
    title,
    id,
    script = '',
    theme: chosenTheme,
    accent: chosenAccent,
    voice: _voice = 'kokoro-am_adam',
    voiceSpeed,
    autoCompile = false,
    vision,
    storyboard,
    storyboardMode,
  } = body || {};

  if (!title || !title.trim()) {
    throw new CreateProjectRefusal(400, 'Project title is required.');
  }
  const cleanId = slugify(id || title);

  if (!FILM_ID.test(cleanId)) {
    throw new CreateProjectRefusal(400, `"${cleanId}" is not a valid project ID (lowercase alphanumeric and hyphens).`);
  }

  // No film starts before its owner said what it should be.
  let answers: ReturnType<typeof checkVision>;
  try {
    answers = checkVision(vision ?? {});
  } catch (error) {
    throw new CreateProjectRefusal(400, error instanceof Error ? error.message : String(error));
  }

  let storyboardItems: ReturnType<typeof parseOwnerStoryboardUploads>;
  try {
    storyboardItems = parseOwnerStoryboardUploads(storyboard);
  } catch (error) {
    if (error instanceof OwnerStoryboardRefusal) {
      throw new CreateProjectRefusal(error.status, error.message, error.code);
    }
    throw new CreateProjectRefusal(400, error instanceof Error ? error.message : String(error));
  }

  // 1. Create videos/<id>/script.md. A plain-text story (paragraphs, optional #Start / #Conclusion
  // markers) is converted here by Aideos itself, deterministically and with no agent, so nobody
  // downstream reformats what the user wrote. A tagged script and an empty project stay as they are.
  const newPkgDir = path.join(videosDir, cleanId);
  if (fs.existsSync(writtenFilmFilePath(cleanId)) || fs.existsSync(path.join(newPkgDir, 'script.md'))) {
    throw new CreateProjectRefusal(409, `A film named "${cleanId}" exists.`);
  }
  const storyScript = plainTextToTaggedScript(script, { speed: Number(voiceSpeed) > 0 ? Number(voiceSpeed) : DEFAULT_KOKORO_SPEED });

  // A film asked for in one shape is made in that one, so it has one script and one recording.
  const oneFormat = askedFormat(answers);
  // The first film: compiled from the story, or one title shot when the story is under the minimum film length (backend/newProjectFilm.ts).
  const production = settleFilm(answers, oneFormat && { formats: [oneFormat] }).controls;
  const filmTheme = newProjectFilmTheme(chosenTheme, chosenAccent || production?.brand?.colours?.accent);
  const accent = filmTheme.accent;
  const built: Film = {
    ...buildNewProjectFilm({ id: cleanId, title: title.trim(), accent, theme: filmTheme, storyScript, autoCompile: Boolean(autoCompile) }),
    production,
  };
  const newFilm = answers.voice === "no-voice" ? withoutVoice(built) : built;

  fs.mkdirSync(newPkgDir, { recursive: true });
  saveVision(cleanId, answers, writtenBy);
  if (storyboardMode === "auto") {
    disableStoryboardGate(cleanId);
  } else {
    enableStoryboardGate(cleanId);
  }
  fs.writeFileSync(path.join(newPkgDir, 'script.md'), storyScript, 'utf8');
  syncNarrationLog(newPkgDir, 'user');
  const savedStoryboard = storyboardItems.length > 0 ? saveOwnerStoryboard(cleanId, storyboardItems) : null;

  const { film: createdFilm } = writeFilm(cleanId, newFilm, { owner: false, baseRev: null });

  setActiveFilm(cleanId);
  traceBus.notifyFilmListChanged("created", cleanId, listVideoPackages().filter(hasFilm));

  return {
    id: cleanId,
    film: createdFilm,
    script: storyScript,
    ...(savedStoryboard ? { storyboard: savedStoryboard } : {}),
  };
}

/** Answers the channels list, a new project or the active film and returns true, or returns false when the request is for another handler. */
export function handleProjectsRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // The channels the Start box offers when it asks what the owner wants, with look hints and sample film ids for previews.
  if (url === '/api/vision/channels' && req.method === 'GET') {
    const filmsByChannel = new Map<string, string[]>();
    for (const id of listVideoPackages()) {
      if (!hasFilm(id)) continue;
      try {
        const channel = readVision(id)?.answers.channel;
        if (!channel || channel === 'none') continue;
        const list = filmsByChannel.get(channel) ?? [];
        if (list.length < 6) list.push(id);
        filmsByChannel.set(channel, list);
      } catch {
        // Ignore a film with an unreadable vision file while listing channels.
      }
    }
    sendJson(res, 200, {
      channels: listChannelProfiles().map((profile) => ({
        slug: profile.slug,
        displayName: profile.displayName,
        description: profile.description,
        look: profile.brand?.look ?? null,
        darkroomPreset: profile.visual.darkroomPreset,
        colours: profile.brand?.colours ?? null,
        sampleFilmIds: filmsByChannel.get(profile.slug) ?? [],
      })),
    });
    return true;
  }

  // Handle /api/projects/new (Create fresh video project and auto-compile film)
  if (url === '/api/projects/new' && req.method === 'POST') {
    void readBody(req).then((body) => {
      try {
        const created = createProjectFilm(body as NewProjectBody | null, 'the owner in the Studio');
        sendJson(res, 200, {
          ok: true,
          id: created.id,
          film: created.film,
          script: created.script,
          ...(created.storyboard ? { storyboard: created.storyboard } : {}),
        });
      } catch (error) {
        if (error instanceof CreateProjectRefusal) {
          sendJson(res, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
        } else {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
      }
    }).catch(err => sendJson(res, 500, { error: String(err) }));
    return true;
  }

  // Handle /api/active-film (Get or Set the active film ID)
  if (url === '/api/active-film') {
    if (req.method === 'GET') {
      sendJson(res, 200, { ok: true, activeId: readActiveFilmId() });
      return true;
    }
    if (req.method === 'POST') {
      void readBody(req).then((body) => {
        const { id } = (body as { id?: string } | null) || {};
        if (!id || !FILM_ID.test(id)) {
          sendJson(res, 400, { error: `"${id}" is not a valid film ID.` });
          return;
        }
        if (!hasFilm(id)) {
          sendJson(res, 404, { error: `Film "${id}" not found on disk.` });
          return;
        }
        setActiveFilm(id);
        sendJson(res, 200, { ok: true, activeId: id });
      }).catch(err => sendJson(res, 500, { error: String(err) }));
      return true;
    }
  }

  return false;
}

const restoreFilmBodySchema = z.strictObject({
  restore: z.strictObject({
    trashName: z.string().min(1).nullable(),
    unhideExample: z.boolean(),
    wasActive: z.boolean(),
  }),
});

const confirmDeletionBodySchema = z.strictObject({
  revision: z.string().min(1),
});

// Formats a film delete/restore error into an HTTP status and JSON body.
function sendDeleteError(res: ServerResponse, error: unknown): void {
  if (error instanceof FilmDeleteRefusalError) {
    sendJson(res, error.status, { error: error.message, code: error.code });
    return;
  }
  sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
}

/** Answers the films list, reading, saving, deleting, restoring and deletion requests; returns false when the request is outside /api/films and /api/film-deletions. */
export function handleFilmsRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // Pending agent deletion requests shown on Your films so the owner decides with one click.
  if (url === '/api/film-deletions' && req.method === 'GET') {
    if (!isLocalStudioPage(req)) {
      sendJson(res, 403, { error: 'Deletion requests are only available to the local Studio page.', code: 'local_studio_required' });
      return true;
    }
    sendJson(res, 200, { requests: listFilmDeletionRequests() });
    return true;
  }

  const deletionMatch = /^\/api\/film-deletions\/([^/]+)\/(confirm|dismiss)$/.exec(url);
  if (deletionMatch) {
    const [, rawId, action] = deletionMatch;
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
      return true;
    }
    if (!isOwnerClick(req)) {
      sendJson(res, 403, { error: 'Only the owner can confirm or dismiss a film deletion in the Studio.', code: 'local_studio_required' });
      return true;
    }
    if (!FILM_ID.test(rawId)) {
      sendJson(res, 400, { error: `"${rawId}" is not a film id (lowercase letters, digits and dashes)` });
      return true;
    }
    if (action === 'dismiss') {
      try {
        dismissFilmDeletionRequest(rawId);
        sendJson(res, 200, { ok: true, requests: listFilmDeletionRequests() });
      } catch (error) {
        sendDeleteError(res, error);
      }
      return true;
    }
    void readBody(req)
      .then((body) => {
        const parsed = confirmDeletionBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Expected a deletion request revision.' });
          return;
        }
        const receipt = confirmFilmDeletionRequest(rawId, parsed.data.revision, { busyReason: filmBusyReason });
        sendJson(res, 200, { ok: true, ...receipt, requests: listFilmDeletionRequests() });
      })
      .catch((error) => sendDeleteError(res, error));
    return true;
  }

  if (url !== '/api/films' && !url.startsWith('/api/films/')) return false;

  if (url === '/api/films' && req.method === 'GET') {
    sendJson(res, 200, listVideoPackages().filter(hasFilm));
    return true;
  }

  // Restore a deleted film via Undo: POST /api/films/:id/restore
  const restoreMatch = /^\/api\/films\/([^/]+)\/restore$/.exec(url);
  if (restoreMatch) {
    const restoreId = restoreMatch[1];
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
      return true;
    }
    if (!isOwnerClick(req)) {
      sendJson(res, 403, { error: 'Restoring a film is only available from the local Studio page.', code: 'local_studio_required' });
      return true;
    }
    if (!FILM_ID.test(restoreId)) {
      sendJson(res, 400, { error: `"${restoreId}" is not a film id (lowercase letters, digits and dashes)` });
      return true;
    }
    void readBody(req)
      .then((body) => {
        const parsed = restoreFilmBodySchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid restore payload.' });
          return;
        }
        const restored = restoreDeletedFilm(restoreId, parsed.data.restore);
        sendJson(res, 200, { ok: true, ...restored });
      })
      .catch((error) => sendDeleteError(res, error));
    return true;
  }

  const id = url.slice('/api/films/'.length);
  if (!id) {
    sendJson(res, 400, { error: 'Film ID is required.' });
    return true;
  }
  if (!FILM_ID.test(id)) {
    sendJson(res, 400, { error: `"${id}" is not a film id (lowercase letters, digits and dashes)` });
    return true;
  }

  // Delete a film safely (moves personal package to videos/.deleted/ or hides a built-in example).
  if (req.method === 'DELETE') {
    if (!isOwnerClick(req)) {
      sendJson(res, 403, { error: 'Only the owner can delete a film, from the local Studio page.', code: 'local_studio_required' });
      return true;
    }
    try {
      const receipt = deleteFilm(id, { busyReason: filmBusyReason });
      sendJson(res, 200, { ok: true, ...receipt });
    } catch (error) {
      sendDeleteError(res, error);
    }
    return true;
  }

  // Support GET /api/films/:id to fetch any film definition dynamically
  if (req.method === 'GET') {
    let stored: ReturnType<typeof readStoredFilm>;
    try {
      stored = readStoredFilm(id);
    } catch (error) {
      sendFilmReadError(res, error);
      return true;
    }
    if (!stored) {
      sendJson(res, 404, { error: `Film "${id}" not found` });
      return true;
    }
    const pkgDir = resolvePackageDir(id);
    const reelFilm = readReelFilm(id);
    const longOwnVoice = ownVoiceState(pkgDir, "film") !== null;
    sendJson(res, 200, { ok: true, film: stored.film, reelFilm, longOwnVoice, rev: stored.rev, order: traceBus.getFilmUpdateOrder(id) });
    return true;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
    return true;
  }

  void readBody(req)
    .then(body => {
      const raw = body as { film?: unknown; baseRev?: string | null } | null;
      const film = raw?.film || raw;
      const parsed = filmSchema.safeParse(film);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: 'invalid film',
          issues: parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`),
        });
        return;
      }
      if (parsed.data.id !== id) {
        sendJson(res, 400, { error: `film id "${parsed.data.id}" does not match /api/films/${id}` });
        return;
      }
      const file = writtenFilmFilePath(id);
      // A save names the revision it started from; a stale one is refused with the film now on
      // disk so the studio can keep both versions instead of the last writer silently winning.
      let currentRev: string | null;
      try {
        currentRev = readPackageRevision(id)?.rev ?? null;
      } catch (error) {
        sendFilmReadError(res, error);
        return;
      }
      if (decideSave(raw?.baseRev, currentRev) === 'stale') {
        sendStaleFilm(res, id);
        return;
      }
      // A save may not introduce a media source that is missing on disk (Rule 6); sources the film on disk already has are left alone.
      try {
        assertFilmWriteAssetsExist(parsed.data, readFilm(id), { baseDir: PUBLIC_DIR });
      } catch (error) {
        sendJson(res, 422, { error: error instanceof Error ? error.message : String(error), code: 'missing_asset' });
        return;
      }
      // This studio save endpoint is the trusted owner path; placement locks bind agents and rebuilds.
      const { film: written, rev } = writeFilm(id, parsed.data, { owner: true, baseRev: raw?.baseRev || null });

      // Keep Cinema manifests on disk synchronized with Studio undoable minute tweaks and look picks.
      const manifests = [
        ['long', parsed.data.cinema?.manifest, 'cinema/manifest.json'],
        ['reel', parsed.data.cinema?.reelManifest, 'reel/cinema/manifest.json'],
      ] as const;
      for (const [format, manifest, manifestFile] of manifests) {
        if (!manifest) continue;
        try {
          sharedCinemaPreviewEngine().saveManifest(id, format, manifest);
        } catch (syncErr) {
          console.warn(`[Cinema] Could not sync ${manifestFile} for ${id}:`, syncErr);
        }
      }

      setActiveFilm(id);

      // The film as written (caption placement carried, soundtrack prepared), so the studio holds exactly the bytes `rev` names.
      sendJson(res, 200, { ok: true, file: path.relative(REPO_ROOT, file), film: written, rev, order: traceBus.getFilmUpdateOrder(id) });
    })
    .catch((e: unknown) => {
      if (e instanceof StaleFilmError) sendStaleFilm(res, id);
      else sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
    });

  return true;
}
