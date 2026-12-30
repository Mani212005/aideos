/**
 * File Description: The Studio's design routes: the caption placement check, the reel cut of a film and its rebuild, the soundtrack rebuild, and the Look stage's approval, motion requests and design overview and dispatch.
 * Inputs and outputs: Incoming HTTP requests -> JSON replies, or false when the request is not one of these.
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { deliverReel } from "../../reelCut/writer";
import { loadReelContext, readStudioReelInputs, reelPackageDir } from "../../reelCut/brief";
import { checkReelCut } from "../../reelCut/check";
import { hasOwnShortFilm, reelBudgetFor, reelSourceFingerprint } from "../../reelCut/store";
import { REEL_MAX_SEC, reelCutSchema } from "../../reelCut/schema";
import { deliveryTimeline, fitsReel, reelIsLongFilm } from "../../../src/dl/delivery";
import { filmHasTiming } from "../../../src/dl/productionControls";
import { rebuildStudioSoundtrack, studioSoundtrackRequestSchema } from "../../designSpec/soundtrackStudio";
import fs from "node:fs";
import path from "node:path";
import { applyCaptionPlacementDraft } from "../../designCheck/captionPlacement";
import { checkCaptionPlacementDraftAsync } from "../../designCheck/captionPlacementDraft";
import { type Film, filmSchema } from "../../../src/dl/schema";
import { readActiveFilmId, readFilm, reelFilmFilePath, writtenFilmFilePath } from "../../pipeline/filmStore";
import { getVideosDir } from "../../videoPackageLoader";
import { readBody, sendFilmReadError, sendJson } from "../http";

const captionCheckRequest = z.object({ film: filmSchema, previewFilm: filmSchema, format: z.enum(['long', 'reel']), shotId: z.string(), frame: z.number().finite().min(0) }).strict();

// Dispatch accepts an editor draft or a personal package only.
function loadDispatchFilm(filmId: string, posted: unknown): Film | null {
  const parsed = posted ? filmSchema.safeParse(posted) : null;
  if (parsed?.success) return parsed.data;
  const file = writtenFilmFilePath(filmId);
  return fs.existsSync(file) ? filmSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
}

/** Answers the caption placement check and returns true, or returns false when the request is for another handler. */
export function handleCaptionCheckRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // Measures the draft card against the same compiled art geometry as the design gate.
  if (url === '/api/caption-placement/check' && req.method === 'POST') {
    void readBody(req).then((body) => {
      const parsed = captionCheckRequest.safeParse(body);
      if (!parsed.success) {
        sendJson(res, 400, { error: 'Expected a valid film, format, shotId and frame' });
        return;
      }
      const { film: requestedFilm, previewFilm, format, shotId, frame } = parsed.data;
      // This local studio route trusts the server's active-film pointer, never a request's package body.
      const activeFilmId = readActiveFilmId();
      const activeFilm = activeFilmId ? readFilm(activeFilmId) : null;
      if (!activeFilm) {
        sendJson(res, 409, { error: 'The studio has no active film to check.' });
        return;
      }
      if (previewFilm.id !== activeFilm.id) {
        sendJson(res, 409, { error: 'Caption placement preview must match the studio active film.' });
        return;
      }
      let film: Film;
      try {
        film = applyCaptionPlacementDraft(requestedFilm, activeFilm);
      } catch (error) {
        sendJson(res, 409, { error: error instanceof Error ? error.message : String(error) });
        return;
      }
      void checkCaptionPlacementDraftAsync(film, film.scene, { format, shotId, frame: Math.round(frame) }, previewFilm)
        .then((findings) => sendJson(res, 200, { findings }))
        .catch((error) => sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) }));
    }).catch((error) => sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }));
    return true;
  }

  return false;
}

/** Answers a reel request and returns true, or returns false when the request is for another handler. */
export function handleReelRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // The folder is read on each request, after the Studio has loaded .env.
  const videosDir = getVideosDir();

  // Returns the current reel cut, backend checks and a preview film only when its build is current.
  const reelStudioMatch = /^\/api\/reel\/([a-z0-9-]+)$/.exec(url);
  if (reelStudioMatch && (req.method === 'GET' || req.method === 'POST')) {
    const slug = reelStudioMatch[1];
    // Packages in examples/ are served for exploration and must never receive owner rebuild writes.
    const respond = () => {
      const film = readFilm(slug);
      if (!film) {
        sendJson(res, 404, { error: `No film found for ${slug}.` });
        return;
      }
      const pkg = reelPackageDir(slug);
      const writable = path.resolve(pkg).startsWith(`${path.resolve(videosDir)}${path.sep}`);
      const reelFilmPath = reelFilmFilePath(pkg);
      const { status, cut } = readStudioReelInputs(slug);
      const ownShort = hasOwnShortFilm(pkg, slug);
      const identity = filmHasTiming(film) && !ownShort && fitsReel(film) && !film.soundtrack?.defaultScore;
      const current = status?.state === 'passed' && 'fingerprint' in status && status.fingerprint === reelSourceFingerprint(slug);
      // The reel's shorter end card moves the music, so cuts on the beat are timed for each format.
      const previewFilm = filmHasTiming(film) && !ownShort && reelIsLongFilm(film)
        ? film
        : (current || ownShort) && fs.existsSync(reelFilmPath)
          ? filmSchema.parse(JSON.parse(fs.readFileSync(reelFilmPath, 'utf8'))) : null;
      const report = identity ? null : checkReelCut(cut, loadReelContext(slug), reelBudgetFor(film));
      const durationSec = previewFilm
        ? deliveryTimeline(previewFilm, 'reel').totalFrames / previewFilm.fps
        : report?.estimate?.totalSec ?? null;
      sendJson(res, 200, {
        filmId: slug,
        maxSec: REEL_MAX_SEC,
        writable,
        identity,
        cut: reelCutSchema.safeParse(cut).success ? reelCutSchema.parse(cut) : null,
        report,
        status,
        current: Boolean(previewFilm),
        durationSec,
        previewFilm,
        sourceShots: film.shots.map((shot) => ({ id: shot.id, narration: shot.scriptText ?? '' })),
      });
    };
    if (req.method === 'GET') {
      try { respond(); } catch (error) { sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }); }
    } else {
      const pkg = reelPackageDir(slug);
      if (!path.resolve(pkg).startsWith(`${path.resolve(videosDir)}${path.sep}`)) {
        sendJson(res, 403, { error: 'Example films are read-only. Open a film in your videos folder to rebuild its reel.' });
        return true;
      }
      void deliverReel(slug).then(respond).catch((error) => sendJson(res, 422, { error: error instanceof Error ? error.message : String(error) }));
    }
    return true;
  }

  return false;
}

/** Answers a soundtrack or design request and returns true, or returns false when the request is for another handler. */
export function handleDesignRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // Propose a checked sound-only rebuild; the normal owner commit/autosave persists it.
  const soundtrackRoute = url.match(/^\/api\/soundtrack\/([a-z0-9-]+)$/);
  if (soundtrackRoute) {
    if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Use POST to edit the soundtrack.' });
          return true;
        }
    void readBody(req).then(async (body: unknown) => {
      const request = studioSoundtrackRequestSchema.safeParse(body);
      if (!request.success) throw new Error(request.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('\n'));
      const { film, edit, format } = request.data;
      if (film.id !== soundtrackRoute[1]) throw new Error('Soundtrack film does not match the open project.');
      const rebuilt = await rebuildStudioSoundtrack(film, edit, format ?? 'long');
      sendJson(res, 200, { film: rebuilt });
    }).catch((error: unknown) => sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }));
    return true;
  }

  // Handle /api/design/:id/approve-look (Look stage: captain approval recorded to look.json)
  // Handle /api/design/:id (the Look stage's design overview and full-film design dispatch)
  // Handle /api/design/:id/motion (the Look stage's Ask: requests to the agent for a shot, their outcomes, undo)
  const approveLookRoute = url.match(/^\/api\/design\/([a-z0-9-]+)\/approve-look$/);
  if (approveLookRoute) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
      return true;
    }
    void import('../../designSpec/shotTools.js').then(({ approveLookPlan }) => {
      const plan = approveLookPlan(approveLookRoute[1]);
      sendJson(res, 200, { ok: true, approval: plan.approval?.captain ?? null });
    }).catch(err => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  const motionRoute = url.match(/^\/api\/design\/([a-z0-9-]+)\/(?:motion(?:\/([A-Za-z0-9-]+)\/revert)?|shots\/([A-Za-z0-9_-]+)\/motion)$/);
  if (motionRoute) {
    const [, filmId, revertId, shotId] = motionRoute;
    void (async () => {
      const motion = await import('../../designSpec/motionRequests.js');
      if (req.method === 'GET' && !revertId && !shotId) return sendJson(res, 200, { ok: true, requests: motion.listMotionRequests(filmId) });
      if (req.method !== 'POST') return sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
      if (revertId) return sendJson(res, 200, { ok: true, request: motion.revertMotion(filmId, revertId) });
      const body = (await readBody(req)) as { prompt?: string; film?: unknown };
      const film = loadDispatchFilm(filmId, body?.film);
      if (!film) return sendJson(res, 404, { error: `Film "${filmId}" not found` });
      const { serverDesignCaller } = await import('../../designSpec/designer.js');
      const request = await motion.requestMotion(film, shotId, String(body?.prompt ?? ''), { llmCaller: await serverDesignCaller(filmId) });
      sendJson(res, 200, { ok: true, request });
    })().catch((err) => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  const designRoute = url.match(/^\/api\/design\/([a-z0-9-]+)$/);
  if (designRoute) {
    const [, filmId] = designRoute;
    if (req.method === 'GET') {
      void import('../../designSpec/shotTools.js').then(({ designOverview }) => {
        const film = readFilm(filmId);
        if (!film) return sendJson(res, 404, { error: `Film "${filmId}" not found` });
        sendJson(res, 200, { ok: true, overview: designOverview(filmSchema.parse(film)) });
      }).catch(err => sendFilmReadError(res, err));
      return true;
    }
    if (req.method === 'POST') {
      void readBody(req).then(async (body) => {
        const film = loadDispatchFilm(filmId, (body as { film?: unknown } | null)?.film);
        if (!film) return sendJson(res, 404, { error: `Film "${filmId}" not found` });
        const { requestFilmDesign } = await import('../../designSpec/shotTools.js');
        const dispatch = await requestFilmDesign(film);
        sendJson(res, 200, { ok: true, channels: dispatch.channels, taskId: dispatch.taskId, message: dispatch.message });
      }).catch(err => sendJson(res, 500, { error: String(err) }));
      return true;
    }
    sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
    return true;
  }

  return false;
}
