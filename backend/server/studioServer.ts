/**
 * File Description: The Studio's API server: the origin check, the guard and the body size limit, then every route handler in order, mounted on the Vite dev and preview servers.
 * Inputs and outputs: the Vite server's middleware stack -> one middleware that answers Studio API, media and film requests and passes everything else on.
 * Used by: editor/vite.config.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { handleConnectionRoute } from "../agentRun/connectionRoutes";
import { agentRunner } from "../agentRun/runner";
import { handlePostingRoute } from "../posting/routes";
import { REPO_ROOT } from "../paths";
import { handleCinemaRoute } from "../preview/cinemaRoutes";
import { handlePreviewRoute } from "../preview/previewRoutes";
import { handleVoiceBoothRoute } from "../preview/voiceBoothRoutes";
import { releaseChannel } from "../releaseChannel";
import { applyStudioCorsHeaders, guardStudioApiRequest, isLocalStudioPage } from "../studioApiGuard";
import { handleChatRoute } from "../studioChat/routes";
import { bodyLimitFor, declaredBodyTooLarge } from "../studioRequest";
import { handleTeamRoute } from "../team/routes";
import { closeLeftWork, setAutoVoiceSynthesizer } from "../team/studioTeam";
import { handleYoutubeRoute } from "../youtube/routes";
import { readBody, sendJson, serveFileWithRange } from "./http";
import { handleAgentRoute, handleTraceRoute } from "./routes/agent";
import { activeLiveEventStreams, handleLiveEventsRoute } from "./routes/liveEvents";
import { handleAssetsRoute } from "./routes/assets";
import { handleCaptionCheckRoute, handleDesignRoute, handleReelRoute } from "./routes/design";
import { handleExportRoute } from "./routes/export";
import { handleTestSwimRoute } from "./routes/testSwim";
import { handleMediaRoute } from "./routes/media";
import { handleFilmsRoute, handleProjectsRoute } from "./routes/projects";
import { handleBrandRoute } from "../channels/routes";
import { handleRawClipRoute } from "./routes/rawClip";
import { handleRoomRoute } from "./routes/room";
import { handleScriptsRoute } from "./routes/scripts";
import { handleStoryboardRoute } from "./routes/storyboard";
import { handleVersionsRoute } from "./routes/versions";
import { handleVoiceoverRoute, synthesizeAutoVoice } from "./routes/voiceover";
import { startFilmWatcher } from "./studioFilms";
import { recoverInterruptedRestore } from "../filmVersions/store";
import { listVideoPackages } from "../videoPackageLoader";

/** What the Studio needs of a Vite dev or preview server: its middleware stack and, once listening, its address. */
interface StudioServer {
  middlewares: { use(handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void): unknown };
  httpServer?: { address(): unknown } | null;
}

// Registers all API routes, static video package streaming, audio retiming, and CORS middlewares.
export function setupApiMiddlewares(server: StudioServer): void {
  setAutoVoiceSynthesizer(synthesizeAutoVoice);
  closeLeftWork();
  for (const slug of listVideoPackages()) {
    try {
      recoverInterruptedRestore(slug);
    } catch (error) {
      console.warn(`[Studio] Could not recover interrupted version restore for "${slug}":`, error);
    }
  }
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
    if (handleRawClipRoute(req, res, url, { sendJson, serveFile: serveFileWithRange })) return;
    if (handleYoutubeRoute(req, res, url, sendJson)) return;

    // Refuse a body that announces more than its route accepts before reading a byte of it.
    if (declaredBodyTooLarge(req.headers, req.url)) {
      res.setHeader('Connection', 'close');
      sendJson(res, 413, { error: `Request body is larger than the ${Math.round(bodyLimitFor(req.url) / (1024 * 1024))} MB this route accepts`, code: 'body_too_large' });
      return;
    }

    if (handlePostingRoute(req, res, url)) return;

    // The native preview: sessions, frames, the mixed soundtrack and caption word widths (backend/preview/).
    if (handlePreviewRoute(req, res, url, { readBody, sendJson, serveFile: serveFileWithRange })) return;
    if (handleCinemaRoute(req, res, url, { readBody, sendJson, serveFile: serveFileWithRange })) return;

    if (url === '/api/release-channel' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(res, 200, releaseChannel(REPO_ROOT));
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
        liveStreams: activeLiveEventStreams(),
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // Single multiplexed live SSE stream shared across all Studio tabs (local and hosted).
    if (handleLiveEventsRoute(req, res, url, { isLocal: isLocalStudioPage })) return;

    // The reel cut of a film and its rebuild (backend/server/routes/design.ts).
    if (handleReelRoute(req, res, url)) return;

    // Handle /api/agent (the agent the studio runs for its tasks) and /api/mcp (the aideos tools that agent works
    // through), and /api/chat (the film chat, whose messages that agent answers). See backend/agentRun/runner.ts and
    // backend/studioChat/.
    if (handleChatRoute(req, res, url, { readBody, sendJson, isLocal: isLocalStudioPage })) return;
    if (handleConnectionRoute(req, res, url, { readBody, sendJson, isLocal: isLocalStudioPage })) return;
    if (handleTeamRoute(req, res, url, { readBody, sendJson, isLocal: isLocalStudioPage })) return;
    if (handleAgentRoute(req, res, url)) return;
    if (handleRoomRoute(req, res, url)) return;

        // Enable byte-range streaming and caching for audio media to prevent playback stutter
        if (url.endsWith('.wav')) {
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Cache-Control', 'public, max-age=3600');
        } else if (url.endsWith('.vtt')) {
          res.setHeader('Cache-Control', 'no-cache');
        }

        // Example artwork, package files, retimed audio, waveform peaks, public/media and library previews (backend/server/routes/media.ts).
        if (handleMediaRoute(req, res, url)) return;

        // Export jobs with their stop signals, the acceptance view and downloads (backend/server/routes/export.ts).
        if (handleExportRoute(req, res, url)) return;

        // Studio Test Swim start, stop, live SSE stream, and evidence stills (backend/server/routes/testSwim.ts).
        if (handleTestSwimRoute(req, res, url)) return;

        // Narration, scripts, scene parsing and the edit log (backend/server/routes/scripts.ts). An unanswered /api/scripts/ request goes on.
        if (handleScriptsRoute(req, res, url)) return;

        // The live agent trace stream and its reset (backend/server/routes/agent.ts).
        if (handleTraceRoute(req, res, url)) return;

        if (handleAssetsRoute(req, res, url)) return;

        // The voiceover route with its Kokoro worker (backend/server/routes/voiceover.ts).
        if (handleVoiceoverRoute(req, res, url)) return;

        // The channels list, a new project and the active film (backend/server/routes/projects.ts). An unanswered /api/active-film request goes on.
        if (handleBrandRoute(req, res, url)) return;
        if (handleProjectsRoute(req, res, url)) return;

        // The soundtrack rebuild route (backend/server/routes/design.ts).
        if (handleDesignRoute(req, res, url)) return;

        // Saved versions of a film (backend/server/routes/versions.ts).
        if (handleVersionsRoute(req, res, url)) return;

        // Owner storyboard pictures (local Studio only, backend/server/routes/storyboard.ts).
        if (handleStoryboardRoute(req, res, url, { sendJson, serveFile: serveFileWithRange })) return;

        // The films list, reading and saving a film (backend/server/routes/projects.ts); anything else goes to the next middleware.
        if (handleFilmsRoute(req, res, url)) return;
        return next();
      });
}
