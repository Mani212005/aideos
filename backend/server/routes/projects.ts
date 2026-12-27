/**
 * File Description: The Studio's project routes: the channels the Start box offers, a new project, the active film pointer, and the films list with reading and saving one film.
 * Inputs and outputs: Incoming HTTP requests -> JSON replies, or false when the request is not one of these (an /api/active-film request that is neither GET nor POST, and any request outside /api/films, goes on).
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { buildNewProjectFilm } from "../../newProjectFilm";
import fs from "node:fs";
import path from "node:path";
import { type Film, filmSchema } from "../../../src/dl/schema";
import { newProjectFilmTheme } from "../../../src/projectTheme";
import { askedFormat } from "../../../src/vision";
import { decideSave } from "../../filmRevision";
import { hasFilm, readFilm, readStoredFilm, StaleFilmError, writtenFilmFilePath } from "../../pipeline/filmStore";
import { getVideosDir, listVideoPackages } from "../../videoPackageLoader";
import { readActiveFilmId, setActiveFilm } from "../../pipeline/generatedFiles";
import { checkVision, saveVision } from "../../vision/store";
import { listChannelProfiles } from "../../channels/store";
import { settleFilm } from "../../filmSettings";
import { sharedCinemaPreviewEngine } from "../../preview/cinemaPreview";
import { writeFilm } from "../studioFilms";
import { readBody, sendFilmReadError, sendJson, sendStaleFilm } from "../http";
import { assertFilmWriteAssetsExist } from "../../timeline/layerAssetCheck";
import { plainTextToTaggedScript } from "../../scriptIntake";
import { syncNarrationLog } from "../../narrationLog";
import { DEFAULT_KOKORO_SPEED } from "../../tts";
import { traceBus } from "../../agentBridge/index";
import { REPO_ROOT } from "../../paths";
import { SAFE_ID as FILM_ID } from "../../studioRequest";

const filmsDir = path.join(REPO_ROOT, 'src/dl/films');
// Media sources in a film are relative to public/ (what staticFile() resolves against).
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');

/** The body of POST /api/projects/new as the Start box sends it; the checks in the route are its only validation. */
interface NewProjectBody {
  title?: string;
  id?: string;
  script?: string;
  theme?: string;
  accent?: string;
  voice?: string;
  voiceSpeed?: unknown;
  autoCompile?: unknown;
  vision?: unknown;
}

/** Answers the channels list, a new project or the active film and returns true, or returns false when the request is for another handler. */
export function handleProjectsRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // The folder is read on each request, after the Studio has loaded .env.
  const videosDir = getVideosDir();

  // The channels the Start box offers when it asks what the owner wants.
  if (url === '/api/vision/channels' && req.method === 'GET') {
    sendJson(res, 200, { channels: listChannelProfiles().map(({ slug, displayName }) => ({ slug, displayName })) });
    return true;
  }

  // Handle /api/projects/new (Create fresh video project and auto-compile film)
  if (url === '/api/projects/new' && req.method === 'POST') {
    void readBody(req).then((body) => {
      const {
        title,
        id,
        script = '',
        theme: chosenTheme,
        accent: chosenAccent,
        voice: _voice = 'kokoro-am_adam',
        voiceSpeed,
        autoCompile = false,
        vision
      } = (body as NewProjectBody | null) || {};
      // The theme and accent chosen in the dialog bind the project: every film below carries them.
      const filmTheme = newProjectFilmTheme(chosenTheme, chosenAccent);
      const accent = filmTheme.accent;

      if (!title || !title.trim()) {
        sendJson(res, 400, { error: 'Project title is required.' });
        return;
      }
      const cleanId = (id || title)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');

      if (!FILM_ID.test(cleanId)) {
        sendJson(res, 400, { error: `"${cleanId}" is not a valid project ID (lowercase alphanumeric and hyphens).` });
        return;
      }

      // No film starts before its owner said what it should be.
      let answers: ReturnType<typeof checkVision>;
      try {
        answers = checkVision(vision ?? {});
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        return;
      }

      // 1. Create videos/<id>/script.md. A plain-text story (paragraphs, optional #Start / #Conclusion
      // markers) is converted here by Aideos itself, deterministically and with no agent, so nobody
      // downstream reformats what the user wrote. A tagged script and an empty project stay as they are.
      const newPkgDir = path.join(videosDir, cleanId);
      if (fs.existsSync(writtenFilmFilePath(cleanId)) || fs.existsSync(path.join(newPkgDir, 'script.md'))) {
        sendJson(res, 409, { error: `A film named "${cleanId}" exists.` });
        return;
      }
      const storyScript = plainTextToTaggedScript(script, { speed: Number(voiceSpeed) > 0 ? Number(voiceSpeed) : DEFAULT_KOKORO_SPEED });

      // A film asked for in one shape is made in that one, so it has one script and one recording.
      const oneFormat = askedFormat(answers);
      // The first film: compiled from the story, or one title shot when the story is under the minimum film length (backend/newProjectFilm.ts).
      const newFilm: Film = {
        ...buildNewProjectFilm({ id: cleanId, title: title.trim(), accent, theme: filmTheme, storyScript, autoCompile: Boolean(autoCompile) }),
        production: settleFilm(answers, oneFormat && { formats: [oneFormat] }).controls,
      };

      fs.mkdirSync(newPkgDir, { recursive: true });
      saveVision(cleanId, answers, 'the owner in the Studio');
      fs.writeFileSync(path.join(newPkgDir, 'script.md'), storyScript, 'utf8');
      syncNarrationLog(newPkgDir, 'user');

      // 2. Create videos/<id>/film.json (authoritative, read by the editor Player) and
      // its generated src/dl/films/<id>.ts shadow in one store write.
      const { film: createdFilm } = writeFilm(cleanId, newFilm, { owner: false, baseRev: null });

      // 3. Point activeFilm.ts to new film
      setActiveFilm(cleanId);

      sendJson(res, 200, {
        ok: true,
        id: cleanId,
        film: createdFilm,
        script: storyScript,
      });
    }).catch(err => sendJson(res, 500, { error: String(err) }));
    return true;
  }

  // Handle /api/active-film (Get or Set the active film ID)
  if (url === '/api/active-film') {
    if (req.method === 'GET') {
      sendJson(res, 200, { ok: true, activeId: readActiveFilmId() ?? 'kvcache' });
      return true;
    }
    if (req.method === 'POST') {
      void readBody(req).then((body) => {
        const { id } = (body as { id?: string } | null) || {};
        if (!id || !FILM_ID.test(id)) {
          sendJson(res, 400, { error: `"${id}" is not a valid film ID.` });
          return;
        }
        const filmFile = path.join(filmsDir, `${id}.ts`);
        if (!fs.existsSync(filmFile)) {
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

/** Answers the films list, reading or saving a film and returns true, or returns false when the request is outside /api/films. */
export function handleFilmsRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  if (url !== '/api/films' && !url.startsWith('/api/films/')) return false;

  if (url === '/api/films' && req.method === 'GET') {
    const set = new Set<string>();
    if (fs.existsSync(filmsDir)) {
      fs.readdirSync(filmsDir)
        .filter(f => f.endsWith('.ts') && f !== 'index.ts')
        .forEach(f => set.add(f.replace(/\.ts$/, '')));
    }
    for (const slug of listVideoPackages()) {
      if (hasFilm(slug)) set.add(slug);
    }
    sendJson(res, 200, Array.from(set).sort());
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
    sendJson(res, 200, { ok: true, film: stored.film, rev: stored.rev, order: traceBus.getFilmUpdateOrder(id) });
    return true;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
    return true;
  }

  // The film is parsed here rather than trusted: the editor is the only
  // writer of src/dl/films, so anything that reaches disk has to be
  // something `npm run validate` and the render would accept.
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
      const file = path.join(filmsDir, `${id}.ts`);
      // A save names the revision it started from; a stale one is refused with the film now on
      // disk so the studio can keep both versions instead of the last writer silently winning.
      let currentRev: string | null;
      try {
        currentRev = readStoredFilm(id)?.rev ?? null;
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
