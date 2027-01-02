/**
 * File Description: The Studio's export routes: export jobs with their stop signals (start, current, state, cancel, download), the acceptance status view of a posted film, and rendered videos under /api/downloads/.
 * Inputs and outputs: Incoming HTTP requests -> JSON replies or streamed videos, or false when the request is not one of these.
 * Used by: editor/vite.config.ts (stopExportsOnExit), backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { ensureEndCardVoice } from "../../endCard/voice";
import { pruneUnusedTakesAfterExport } from "../../audio/voiceBooth/pruneTakes";
import { isRecordingFilm } from "../../preview/voiceBoothRoutes";
import { createExportJobs } from "../../exportJobs";
import { testSwimRunner } from "../../filmCheck/testSwimRunner";
import { acceptanceCheck, acceptanceCheckForFilm, hashFileOrNull } from "../../filmAcceptance/store";
import { writeDescriptionCredits } from "../../masterAudio";
import { REPO_ROOT } from "../../paths";
import { writtenFilmFilePath } from "../../pipeline/filmStore";
import { formatInputs } from "../../reelCut/store";
import { isLocalStudioPage } from "../../studioApiGuard";
import { SAFE_ID as FILM_ID, safeDecodeURIComponent } from "../../studioRequest";
import { getExamplesDir, getVideosDir } from "../../videoPackageLoader";
import { DEFAULT_FPS } from "../../../src/dl/defaults";
import { deliveryTimeline } from "../../../src/dl/delivery";
import type { Film } from "../../../src/dl/schema";
import { readBody, sendJson, serveFileWithRange } from "../http";

// Studio exports run as cancellable jobs; a render still going when the dev server exits is killed with it.
const exportJobs = createExportJobs();

/** Kills a render still going when the dev server exits or is stopped. */
export function stopExportsOnExit(): void {
  process.on('exit', () => { exportJobs.killAll(); testSwimRunner().stopAll(); });
  // The render runs in its own process group, so Ctrl+C on the dev server never reaches it: stop it here.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      exportJobs.killAll();
      testSwimRunner().stopAll();
      process.kill(process.pid, signal);
    });
  }
}

/** Returns the film id of an active in-flight export, or null when no export is running. */
export function exportingFilmId(): string | null {
  return exportJobs.current()?.filmId ?? null;
}

/** Shared Studio export job registry used by both HTTP export routes and Studio Control MCP tools. */
export function studioExportJobs(): ReturnType<typeof createExportJobs> {
  return exportJobs;
}

/** Starts a Studio export job through the shared export gate, end-card voice check and audio master. */
export function startStudioExport(
  postedFilm: Film,
  format: 'long' | 'reel',
  jobs: ReturnType<typeof createExportJobs> = exportJobs,
) {
  const videosDir = getVideosDir();
  const outFormat = format === 'reel' ? 'reel' : 'long';
  const filename = `${outFormat}.mp4`;
  const rendersDir = path.join(videosDir, postedFilm.id, 'renders');
  const outPath = path.join(rendersDir, filename);
  let renderedFilm: Film = postedFilm;
  let endCardNotice: string | undefined;

  return jobs.start({
    film: postedFilm,
    filmId: postedFilm.id,
    format: outFormat,
    filmTitle: postedFilm.title,
    fps: postedFilm.fps || DEFAULT_FPS,
    durationInFrames: deliveryTimeline(postedFilm, outFormat).totalFrames,
    filename,
    outPath,
    deliver: true,
    prepare: async (snapshot) => {
      renderedFilm = snapshot;
      // The end card speaks in the film's own voice: attach its line (synthesizing it when the
      // narration voice is known) before rendering. A failure leaves the card silent.
      try {
        const endCard = await ensureEndCardVoice(snapshot.id, { film: snapshot });
        renderedFilm = endCard.film;
        endCardNotice = endCard.notice;
      } catch (err) {
        endCardNotice = `end card line could not be attached (${err instanceof Error ? err.message : String(err)}); the card stays silent`;
      }
      return renderedFilm;
    },
    onMaster: (master) => {
      writeDescriptionCredits(rendersDir, [renderedFilm]);
      if (master.status === 'skipped') endCardNotice = [endCardNotice, `Master skipped: ${master.reason}`].filter(Boolean).join('; ');
      return endCardNotice;
    },
    onDone: () => {
      pruneUnusedTakesAfterExport(path.join(videosDir, postedFilm.id), outFormat === 'reel' ? 'short' : 'long', {
        filmId: postedFilm.id,
        isRecording: isRecordingFilm,
      });
    },
  });
}

/** Answers one export, acceptance or download request and returns true, or returns false when the request is for another handler. */
export function handleExportRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  jobs: ReturnType<typeof createExportJobs> = exportJobs,
): boolean {
  // The folders are read on each request, after the Studio has loaded .env.
  const videosDir = getVideosDir();
  const examplesDir = getExamplesDir();

  // Export jobs: nothing renders until the studio posts the Start click here. Progress is the
  // renderer's own frame counts, cancel kills the render and deletes the partial video, and a
  // finished job only reports a download URL (the studio waits for the user to click Download).
  if (url === '/api/export' && req.method === 'POST') {
    void readBody(req)
      .then((body) => {
        const { film: postedFilm, format } = (body as { film: Film; format?: string }) || {};
        if (!postedFilm || !postedFilm.id || !FILM_ID.test(postedFilm.id)) {
          sendJson(res, 400, { error: 'Valid film with a valid film.id is required' });
          return;
        }
        const outFormat = format === 'reel' ? 'reel' : 'long';
        if (typeof postedFilm.title !== 'string' || !postedFilm.title.trim()) {
          sendJson(res, 400, { error: 'A film title is required for export' });
          return;
        }
        const { job, busy } = startStudioExport(postedFilm, outFormat, jobs);
        if (busy) {
          const sameFilm = job.filmId === postedFilm.id;
          const error = sameFilm
            ? 'This film is already exporting.'
            : `Another export is already running (${job.filmTitle}).`;
          sendJson(res, 409, { error, job: sameFilm ? job : null });
        } else {
          sendJson(res, 202, { job });
        }
      })
      .catch((err) => {
        sendJson(res, 500, { error: String(err) });
      });
    return true;
  }

  // The acceptance status view (state, six hard gates) of the posted film, used by Films home state chips.
  const acceptanceMatch = /^\/api\/acceptance\/([a-z0-9-]+)$/.exec(url.split('?')[0]);
  if (acceptanceMatch && req.method === 'POST') {
    const id = acceptanceMatch[1];
    const format = new URL(req.url ?? '', 'http://localhost').searchParams.get('format') === 'reel' ? 'reel' : 'long';
    void readBody(req).then(async (body) => {
      const postedFilm = (body as { film?: Film } | null)?.film;
      if (!postedFilm || postedFilm.id !== id) {
        sendJson(res, 400, { error: 'Film payload must match the requested id' });
        return;
      }
      if (format === 'reel') {
        try {
          const reelInputs = formatInputs(id, 'reel');
          if (path.resolve(reelInputs.film) !== path.resolve(writtenFilmFilePath(id))) {
            sendJson(res, 200, { check: acceptanceCheck(path.join(videosDir, id), format, hashFileOrNull(reelInputs.film)) });
            return;
          }
        } catch {
          // No derived reel film exists yet; check the posted film cleanly instead of failing the page.
        }
      }
      sendJson(res, 200, { check: acceptanceCheckForFilm(path.join(videosDir, id), format, postedFilm) });
    }).catch((err) => sendJson(res, 500, { error: String(err) }));
    return true;
  }

  // The export still in flight, scoped to the requested filmId when given so another open tab never adopts a different film's job.
  if (url === '/api/export/current' && req.method === 'GET') {
    const requestedFilmId = new URL(req.url ?? url, 'http://localhost').searchParams.get('filmId');
    if (requestedFilmId !== null && !FILM_ID.test(requestedFilmId)) {
      sendJson(res, 400, { error: 'Invalid filmId.' });
      return true;
    }
    const current = jobs.current() ?? null;
    const job = requestedFilmId ? (current && current.filmId === requestedFilmId ? current : null) : current;
    sendJson(res, 200, { job });
    return true;
  }

  // One export job's live state, or a cancel that kills the render and deletes the partial video.
  const exportJobMatch = /^\/api\/export\/([a-z0-9-]+)(\/cancel|\/download)?$/.exec(url);
  if (exportJobMatch) {
    const [, jobId, action] = exportJobMatch;
    if (action === '/cancel' && req.method === 'POST') {
      void jobs.cancel(jobId).then((job) => {
        if (!job) sendJson(res, 404, { error: 'Unknown export' });
        else sendJson(res, 200, { job });
      });
      return true;
    }
    if (action === '/download' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!isLocalStudioPage(req)) {
        sendJson(res, 403, { error: 'Delivered videos are available from local Studio.' });
        return true;
      }
      const job = jobs.get(jobId);
      if (job?.status === 'done' && job.delivery && fs.existsSync(job.delivery.path) && fs.lstatSync(job.delivery.path).isFile()) {
        serveFileWithRange(req, res, job.delivery.path);
      } else {
        sendJson(res, 404, { error: 'Delivered video not found' });
      }
      return true;
    }
    if (!action && req.method === 'GET') {
      const job = jobs.get(jobId);
      if (!job) sendJson(res, 404, { error: 'Unknown export' });
      else sendJson(res, 200, { job });
      return true;
    }
  }

  // Handle /api/downloads/:filename (Serve rendered video exports from package renders/ with fallback to out/)
  if (url.startsWith('/api/downloads/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const filename = safeDecodeURIComponent(url.slice('/api/downloads/'.length));
    if (!filename || filename.includes('..') || filename.includes('\0')) {
      sendJson(res, 400, { error: 'Invalid filename' });
      return true;
    }

    let filePath: string | null = null;

    const m = /^aideos_([a-z0-9-]+)_/.exec(filename);
    if (m) {
      const candidate = path.join(videosDir, m[1], 'renders', filename);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        filePath = candidate;
      }
    }

    // The videos folder is searched first; the first package holding the file wins. Dot-prefixed folders (such as .deleted) are never searched.
    for (const root of [videosDir, examplesDir]) {
      if (filePath || !fs.existsSync(root)) continue;
      for (const pkg of fs.readdirSync(root)) {
        if (pkg.startsWith('.')) continue;
        const candidate = path.join(root, pkg, 'renders', filename);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          filePath = candidate;
          break;
        }
      }
    }

    const oldOut = path.resolve(REPO_ROOT, 'out', filename);
    if (!filePath && fs.existsSync(oldOut) && fs.statSync(oldOut).isFile()) {
      filePath = oldOut;
    }

    if (filePath) {
      serveFileWithRange(req, res, filePath);
      return true;
    }
    sendJson(res, 404, { error: 'File not found' });
    return true;
  }

  return false;
}
