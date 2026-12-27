/**
 * File Description: Vite configuration and custom development API plugins for Aideos Studio editor server.
 * Inputs and outputs: Vite plugins and API route handlers -> Vite development and API server configuration.
 * Used by: npm run editor, Vite build, and Render container.
 */

import { environment, resolveStudioPort } from "../backend/env.ts";

import { releaseChannel } from '../backend/releaseChannel.ts';
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { studioAddress } from './vite.front.config.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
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
import { handleCaptionCheckRoute, handleDesignRoute, handleReelRoute } from '../backend/server/routes/design.ts'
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


// The owner's personal, gitignored videos (AIDEOS_VIDEOS_DIR moves it); examples/ is the read-only fallback.
const videosDir = getVideosDir();
stopExportsOnExit();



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

    // The caption placement check (backend/server/routes/design.ts).
    if (handleCaptionCheckRoute(req, res, url)) return;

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

    // The reel cut of a film and its rebuild (backend/server/routes/design.ts).
    if (handleReelRoute(req, res, url)) return;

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

        // The soundtrack rebuild and the Look stage's design routes (backend/server/routes/design.ts).
        if (handleDesignRoute(req, res, url)) return;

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
