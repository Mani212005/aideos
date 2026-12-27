/**
 * File Description: Vite configuration and custom development API plugins for Aideos Studio editor server.
 * Inputs and outputs: Vite plugins and API route handlers -> Vite development and API server configuration.
 * Used by: npm run editor, Vite build, and Render container.
 */

import { environment, resolveStudioPort } from "../backend/env.ts";

import { z } from 'zod';
import { releaseChannel } from '../backend/releaseChannel.ts';
import { deliverReel } from '../backend/reelCut/writer.ts';
import { loadReelContext, readStudioReelInputs, reelPackageDir } from '../backend/reelCut/brief.ts';
import { checkReelCut } from '../backend/reelCut/check.ts';
import { reelBudgetFor, reelSourceFingerprint } from '../backend/reelCut/store.ts';
import { REEL_MAX_SEC, reelCutSchema } from '../backend/reelCut/schema.ts';
import { deliveryTimeline, DELIVERY_CONFIG } from '../src/dl/delivery.ts';
import { rebuildStudioSoundtrack, studioSoundtrackRequestSchema } from '../backend/designSpec/soundtrackStudio.ts';
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { studioAddress } from './vite.front.config.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { applyCaptionPlacementDraft } from '../backend/designCheck/captionPlacement.ts';
import { checkCaptionPlacementDraftAsync } from '../backend/designCheck/captionPlacementDraft.ts';
import { filmSchema } from '../src/dl/schema.ts'
import type { Film } from '../src/dl/schema.ts'
import { readFilm } from '../backend/pipeline/filmStore.ts';
import { getVideosDir } from '../backend/videoPackageLoader.ts'
import { readActiveFilmId } from '../backend/pipeline/generatedFiles.ts';
import { handlePreviewRoute } from '../backend/preview/previewRoutes.ts';
import { handleCinemaRoute } from '../backend/preview/cinemaRoutes.ts';
import { handleVoiceBoothRoute } from '../backend/preview/voiceBoothRoutes.ts';
import { handleYoutubeRoute } from '../backend/youtube/routes.ts';
import { agentRunner } from '../backend/agentRun/runner.ts';
import { handleChatRoute } from '../backend/studioChat/routes.ts';
import { handleConnectionRoute } from '../backend/agentRun/connectionRoutes.ts';
import { handleTeamRoute } from '../backend/team/routes.ts';
import { closeLeftWork } from '../backend/team/studioTeam.ts';
import { handleFilmsRoute, handleProjectsRoute } from '../backend/server/routes/projects.ts'
import { handleAgentRoute, handleTraceRoute } from '../backend/server/routes/agent.ts'
import { handleVoiceoverRoute } from '../backend/server/routes/voiceover.ts'
import { handleScriptsRoute } from '../backend/server/routes/scripts.ts'
import { handleBrollRoute } from '../backend/server/routes/broll.ts'
import { handleExportRoute, stopExportsOnExit } from '../backend/server/routes/export.ts'
import { startFilmWatcher } from '../backend/server/studioFilms.ts'
import { handleMediaRoute } from '../backend/server/routes/media.ts'
import { handleAssetsRoute } from '../backend/server/routes/assets.ts'
import { readBody, sendFilmReadError, sendJson, serveFileWithRange } from '../backend/server/http.ts'
import {
  applyStudioCorsHeaders,
  guardStudioApiRequest,
  isLocalStudioPage,
  resolveAllowedHosts,
  resolveStudioHost,
} from '../backend/studioApiGuard.ts'
import { bodyLimitFor, declaredBodyTooLarge } from '../backend/studioRequest.ts'
import dotenv from 'dotenv'
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true })

const captionCheckRequest = z.object({ film: filmSchema, previewFilm: filmSchema, format: z.enum(['long', 'reel']), shotId: z.string(), frame: z.number().finite().min(0) }).strict();

// The owner's personal, gitignored videos (AIDEOS_VIDEOS_DIR moves it); examples/ is the read-only fallback.
const videosDir = getVideosDir();
stopExportsOnExit();


// Dispatch accepts an editor draft or a personal package only.
function loadDispatchFilm(filmId: string, posted: unknown): Film | null {
  const parsed = posted ? filmSchema.safeParse(posted) : null;
  if (parsed?.success) return parsed.data;
  const file = path.join(videosDir, filmId, 'film.json');
  return fs.existsSync(file) ? filmSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
}

// Vite plugin to provide simple read/write API for films and video rendering
function filmApiPlugin(): Plugin {
  return {
    name: 'film-api',
    configureServer(server) {
      setupApiMiddlewares(server);
    },
    configurePreviewServer(server) {
      setupApiMiddlewares(server);
    },
  };
}

// Registers all API routes, static video package streaming, audio retiming, and CORS middlewares.
function setupApiMiddlewares(server: { middlewares: any; httpServer?: { address(): unknown } | null }): void {
  closeLeftWork();
  startFilmWatcher();
  server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = (req.url ?? '').split('?')[0];

    // Apply strict allowlist-only CORS (never wildcard '*') and reject foreign preflight origins.
    const allowedOrigin = applyStudioCorsHeaders(req, res);
    if (req.method === 'OPTIONS') {
      if (req.headers.origin && !allowedOrigin) {
        sendJson(res, 403, { error: 'Origin is not allowed by Aideos Studio.', code: 'origin_not_allowed' });
        return;
      }
      res.statusCode = 204;
      res.end();
      return;
    }

    // The agent the studio runs reaches its MCP endpoint at the address this server is bound to.
    if (url.startsWith('/api/')) agentRunner().noteStudioAddress(server.httpServer?.address() as AddressInfo | string | null | undefined);

    // Fail-closed guard: refuse writes, exports, voice synthesis, and foreign browser mutations before routing.
    const guard = guardStudioApiRequest(req, url);
    if (!guard.allow) {
      sendJson(res, guard.status, { error: guard.error, code: guard.code });
      return;
    }

    // Voice Booth routes (script split, audio upload + adaptive polish up to 48 MB, and WAV streaming).
    if (handleVoiceBoothRoute(req, res, url, { sendJson, serveFile: serveFileWithRange })) return;
    if (handleYoutubeRoute(req, res, url, sendJson)) return;

    // Refuse a body that announces more than its route accepts before reading a byte of it.
    if (declaredBodyTooLarge(req.headers, req.url)) {
      res.setHeader('Connection', 'close');
      sendJson(res, 413, { error: `Request body is larger than the ${Math.round(bodyLimitFor(req.url) / (1024 * 1024))} MB this route accepts`, code: 'body_too_large' });
      return;
    }

    // The native preview: sessions, frames, the mixed soundtrack and caption word widths (backend/preview/).
    if (handlePreviewRoute(req, res, url, { readBody, sendJson, serveFile: serveFileWithRange })) return;
    if (handleCinemaRoute(req, res, url, { readBody, sendJson, serveFile: serveFileWithRange })) return;

    if (url === '/api/release-channel' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(res, 200, releaseChannel(path.resolve(__dirname, '..')));
      return;
    }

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
      return;
    }

    // Handle /api/health (Service health check for Render and cloud hosting deployments)
    if (url === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(res, 200, {
        status: 'ok',
        service: 'aideos-backend',
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
      });
      return;
    }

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
        const reelFilmPath = path.join(pkg, 'reel/film.json');
        const { status, cut } = readStudioReelInputs(slug);
        const identity = deliveryTimeline(film, 'reel').totalFrames / film.fps <= DELIVERY_CONFIG.reel.maxSec && !film.soundtrack?.defaultScore;
        const current = status?.state === 'passed' && 'fingerprint' in status && status.fingerprint === reelSourceFingerprint(slug);
        // The reel's shorter end card moves the music, so cuts on the beat are timed for each format.
        const previewFilm = identity && !film.beatTiming ? film : current && fs.existsSync(reelFilmPath)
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
          return;
        }
        void deliverReel(slug).then(respond).catch((error) => sendJson(res, 422, { error: error instanceof Error ? error.message : String(error) }));
      }
      return;
    }

    // Handle /api/agent (the agent the studio runs for its tasks) and /api/mcp (the aideos tools that agent works
    // through), and /api/chat (the film chat, whose messages that agent answers). See backend/agentRun/runner.ts and
    // backend/studioChat/.
    if (handleChatRoute(req, res, url, { readBody, sendJson, isLocal: isLocalStudioPage })) return;
    if (handleConnectionRoute(req, res, url, { readBody, sendJson, isLocal: isLocalStudioPage })) return;
    if (handleTeamRoute(req, res, url, { readBody, sendJson, isLocal: isLocalStudioPage })) return;
    if (handleAgentRoute(req, res, url)) return;

        // Enable byte-range streaming and caching for audio media to prevent playback stutter
        if (url.endsWith('.wav')) {
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Cache-Control', 'public, max-age=3600');
        } else if (url.endsWith('.vtt')) {
          res.setHeader('Cache-Control', 'no-cache');
        }

        // Example artwork, package files, retimed audio, waveform peaks, public/media and library previews (backend/server/routes/media.ts).
        if (handleMediaRoute(req, res, url)) return;

        // Export jobs with their stop signals, the Check lens acceptance view and downloads (backend/server/routes/export.ts).
        if (handleExportRoute(req, res, url)) return;

        // B-roll jobs on the GPU host and their state (backend/server/routes/broll.ts).
        if (handleBrollRoute(req, res, url)) return;

        // Narration, scripts, scene parsing and the edit log (backend/server/routes/scripts.ts). An unanswered /api/scripts/ request goes on.
        if (handleScriptsRoute(req, res, url)) return;

        // The live agent trace stream and its reset (backend/server/routes/agent.ts).
        if (handleTraceRoute(req, res, url)) return;

        if (handleAssetsRoute(req, res, url)) return;

        // The voiceover route with its Kokoro worker (backend/server/routes/voiceover.ts).
        if (handleVoiceoverRoute(req, res, url)) return;

        // The channels list, a new project and the active film (backend/server/routes/projects.ts). An unanswered /api/active-film request goes on.
        if (handleProjectsRoute(req, res, url)) return;

        // Propose a checked sound-only rebuild; the normal owner commit/autosave persists it.
        const soundtrackRoute = url.match(/^\/api\/soundtrack\/([a-z0-9-]+)$/);
        if (soundtrackRoute) {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST to edit the soundtrack.' });
          void readBody(req).then(async (body: unknown) => {
            const request = studioSoundtrackRequestSchema.safeParse(body);
            if (!request.success) throw new Error(request.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('\n'));
            const { film, edit } = request.data;
            if (film.id !== soundtrackRoute[1]) throw new Error('Soundtrack film does not match the open project.');
            const rebuilt = await rebuildStudioSoundtrack(film, edit, 'long');
            sendJson(res, 200, { film: rebuilt });
          }).catch((error: unknown) => sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }));
          return;
        }

        // Handle /api/design/:id/approve-look (Look stage: captain approval recorded to look.json)
        // Handle /api/design/:id (the Look stage's design overview and full-film design dispatch)
        // Handle /api/design/:id/motion (the Look stage's Ask: requests to the agent for a shot, their outcomes, undo)
        const approveLookRoute = url.match(/^\/api\/design\/([a-z0-9-]+)\/approve-look$/);
        if (approveLookRoute) {
          if (req.method !== 'POST') {
            sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
            return;
          }
          void import('../backend/designSpec/shotTools.ts').then(({ approveLookPlan }) => {
            const plan = approveLookPlan(approveLookRoute[1]);
            sendJson(res, 200, { ok: true, approval: plan.approval?.captain ?? null });
          }).catch(err => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
          return;
        }

        const motionRoute = url.match(/^\/api\/design\/([a-z0-9-]+)\/(?:motion(?:\/([A-Za-z0-9-]+)\/revert)?|shots\/([A-Za-z0-9_-]+)\/motion)$/);
        if (motionRoute) {
          const [, filmId, revertId, shotId] = motionRoute;
          void (async () => {
            const motion = await import('../backend/designSpec/motionRequests.ts');
            if (req.method === 'GET' && !revertId && !shotId) return sendJson(res, 200, { ok: true, requests: motion.listMotionRequests(filmId) });
            if (req.method !== 'POST') return sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
            if (revertId) return sendJson(res, 200, { ok: true, request: motion.revertMotion(filmId, revertId) });
            const body = (await readBody(req)) as { prompt?: string; film?: unknown };
            const film = loadDispatchFilm(filmId, body?.film);
            if (!film) return sendJson(res, 404, { error: `Film "${filmId}" not found` });
            const { serverDesignCaller } = await import('../backend/designSpec/designer.ts');
            const request = await motion.requestMotion(film, shotId, String(body?.prompt ?? ''), { llmCaller: await serverDesignCaller(filmId) });
            sendJson(res, 200, { ok: true, request });
          })().catch((err) => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
          return;
        }

        const designRoute = url.match(/^\/api\/design\/([a-z0-9-]+)$/);
        if (designRoute) {
          const [, filmId] = designRoute;
          if (req.method === 'GET') {
            void import('../backend/designSpec/shotTools.ts').then(({ designOverview }) => {
              const film = readFilm(filmId);
              if (!film) return sendJson(res, 404, { error: `Film "${filmId}" not found` });
              sendJson(res, 200, { ok: true, overview: designOverview(filmSchema.parse(film)) });
            }).catch(err => sendFilmReadError(res, err));
            return;
          }
          if (req.method === 'POST') {
            void readBody(req).then(async (body: any) => {
              const film = loadDispatchFilm(filmId, body?.film);
              if (!film) return sendJson(res, 404, { error: `Film "${filmId}" not found` });
              const { requestFilmDesign } = await import('../backend/designSpec/shotTools.ts');
              const dispatch = await requestFilmDesign(film);
              sendJson(res, 200, { ok: true, channels: dispatch.channels, taskId: dispatch.taskId, message: dispatch.message });
            }).catch(err => sendJson(res, 500, { error: String(err) }));
            return;
          }
          sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
          return;
        }

        // The films list, reading and saving a film (backend/server/routes/projects.ts); anything else goes to the next middleware.
        if (handleFilmsRoute(req, res, url)) return;
        return next();
      });
}

// Tests cache a synthetic audio library (AIDEOS_AUDIO_LIBRARY): serve that manifest in place of the committed audio/library.json the mixer imports. A no-op when unset.
const audioLibraryOverride = environment.AIDEOS_AUDIO_LIBRARY?.trim()
function audioLibraryOverridePlugin(): Plugin {
  return {
    name: 'aideos-audio-library-override',
    enforce: 'pre',
    resolveId(source) {
      return audioLibraryOverride && /audio\/library\.json$/.test(source) ? path.resolve(audioLibraryOverride) : null
    },
  }
}

// The public entries a build leaves out: `videos` is the tracked symlink to the video packages (personal films, gitignored),
// which Vite's own public copy follows, so every build used to copy every package into dist. Nothing reads them there: the
// dev and preview servers serve /videos/* from disk through setupApiMiddlewares, and the hosted frontend rewrites /videos/*
// to the backend (cloudflare/worker.ts).
const PUBLIC_BUILD_EXCLUDES = new Set(['videos'])

// Copies public/ into the build output as Vite's own copy does (following symlinks), minus PUBLIC_BUILD_EXCLUDES.
function publicDirWithoutVideosPlugin(): Plugin {
  let publicDir = ''
  let outDir = ''
  return {
    name: 'aideos-public-without-videos',
    apply: 'build',
    configResolved(config) {
      publicDir = config.publicDir
      outDir = path.resolve(config.root, config.build.outDir)
    },
    writeBundle() {
      if (!publicDir || !fs.existsSync(publicDir)) return
      for (const entry of fs.readdirSync(publicDir)) {
        if (PUBLIC_BUILD_EXCLUDES.has(entry)) continue
        fs.cpSync(path.join(publicDir, entry), path.join(outDir, entry), { recursive: true, dereference: true })
      }
    },
  }
}

export default defineConfig({
  // The front page is served at /front/ from editor/front; its links lead back to this server.
  plugins: [react(), studioAddress('/#films'), filmApiPlugin(), audioLibraryOverridePlugin(), publicDirWithoutVideosPlugin()],
  publicDir: path.resolve(__dirname, '../public'),
  build: {
    // publicDirWithoutVideosPlugin copies public/ instead, without the video packages.
    copyPublicDir: false,
  },
  server: {
    port: resolveStudioPort(releaseChannel(path.resolve(__dirname, '..')).port),
    // Bind loopback (127.0.0.1) by default so LAN peers cannot reach the local Studio API.
    // Opt in to binding other interfaces explicitly with HOST=0.0.0.0 (or `vite --host 0.0.0.0`, as Dockerfile does).
    host: resolveStudioHost(),
    strictPort: true,
    // CORS is enforced exclusively by setupApiMiddlewares (studioApiGuard) with an allowlist, never '*'.
    cors: false,
    // The hosted backend is this dev server (the API lives in its middleware), reached as
    // aideos-backend.onrender.com directly and through the hosted Studio (cloudflare/worker.ts). Vite rejects any
    // Host it does not know with a 403, so name the hosting domains; AIDEOS_ALLOWED_HOSTS adds more.
    allowedHosts: resolveAllowedHosts(),
    fs: {
      allow: ['..', ...(audioLibraryOverride ? [path.dirname(path.resolve(audioLibraryOverride))] : [])]
    },
    watch: {
      // Saving a film rewrites its generated module and package manifest. Those are data, not
      // editor source, so watching them would hot-reload the page on every autosave and throw the
      // user back to the first stage mid-edit.
      ignored: [
        path.resolve(__dirname, '../src/dl/films/**'),
        path.resolve(__dirname, '../src/dl/activeFilm.ts'),
        path.resolve(__dirname, '../videos/**'),
        path.resolve(__dirname, '../out/**'),
      ]
    }
  },
  preview: {
    port: resolveStudioPort(releaseChannel(path.resolve(__dirname, '..')).port),
    host: resolveStudioHost(),
    cors: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      'react': path.resolve(__dirname, '../node_modules/react'),
      'react-dom': path.resolve(__dirname, '../node_modules/react-dom'),
    }
  }
})
