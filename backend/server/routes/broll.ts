/**
 * File Description: The Studio's B-roll routes: GPU footage jobs on the remote host (start, poll, wire the footage into the film) and their live state with the footage already on disk.
 * Inputs and outputs: Incoming HTTP requests under /api/broll/ -> JSON replies, or false when the request is not one of these.
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { traceBus } from "../../agentBridge/index";
import { createEngine } from "../../engine/index";
import type { VideoJobSpec } from "../../engine/types";
import { shotsAwaitingFootage } from "../../footageReady";
import { readFilm, StaleFilmError } from "../../pipeline/filmStore";
import { isSafeId } from "../../studioRequest";
import { getVideosDir } from "../../videoPackageLoader";
import type { Film } from "../../../src/dl/schema";
import { readBody, sendJson, sendStaleFilm } from "../http";
import { wireStudioFootage, writeFilm } from "../studioFilms";

interface BrollJobRecord {
  jobId: string;
  filmId: string;
  shotId: string;
  prompt: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  progress: number;
  error?: string;
  footageSrc?: string;
  startedAt: number;
  finishedAt?: number;
}

const brollJobs = new Map<string, BrollJobRecord>();

// The longest a GPU B-roll job may run before the poller gives up and marks it failed (ms), so a job the GPU host lost cannot be polled forever.
const BROLL_JOB_MAX_MS = 60 * 60_000;

async function startBrollJob(filmId: string, shotId: string, promptText: string, seconds: number): Promise<BrollJobRecord> {
  // The folder is read when the job starts, after the Studio has loaded .env.
  const videosDir = getVideosDir();
  const engine = createEngine('ssh-wangp');
  const spec: VideoJobSpec = {
    prompt: promptText.replace(/\s*\n+\s*/g, ' ').trim(),
    seconds: Math.min(Math.max(seconds, 3), 8),
    width: 832,
    height: 480,
    fps: 16,
    modelProfile: 'small',
  };

  const handle = await engine.submit(spec);
  const record: BrollJobRecord = {
    jobId: handle.jobId,
    filmId,
    shotId,
    prompt: promptText,
    state: 'running',
    progress: 0.05,
    startedAt: Date.now(),
  };
  brollJobs.set(handle.jobId, record);

  // Background polling loop
  (async () => {
    try {
      while (true) {
        await new Promise((r) => setTimeout(r, 6000));
        if (Date.now() - record.startedAt > BROLL_JOB_MAX_MS) {
          record.state = 'failed';
          record.error = `GPU render did not finish within ${BROLL_JOB_MAX_MS / 60_000} minutes`;
          record.finishedAt = Date.now();
          console.error(`[broll] Job ${handle.jobId} gave up:`, record.error);
          break;
        }
        const st = await engine.status(handle.jobId);

        record.state = st.state;
        if (typeof st.progress === 'number') {
          record.progress = Math.max(record.progress, st.progress);
        }

        if (st.state === 'done') {
          const footageDir = path.join(videosDir, filmId, 'footage');
          if (!fs.existsSync(footageDir)) fs.mkdirSync(footageDir, { recursive: true });
          const relPath = `videos/${filmId}/footage/${shotId}.mp4`;
          const destPath = path.join(footageDir, `${shotId}.mp4`);
          await engine.fetchOutput(handle.jobId, destPath);

          record.footageSrc = relPath;
          record.progress = 1;
          record.finishedAt = Date.now();

          // Auto-wire footage into the film so it persists immediately. videos/<id>/film.json
          // is the authoritative copy the editor reads; the store keeps the generated
          // src/dl/films/<id>.ts shadow in step with it.
          try {
            wireStudioFootage(filmId, shotId, relPath, promptText);
            traceBus.recordStep({
              phase: "broll",
              source: "broll",
              filmId,
              title: `GPU B-Roll: Shot ${shotId}`,
              description: `Rendered and auto-wired GPU footage into shot [${shotId}]`,
              status: "done",
              details: [`Footage: ${relPath}`, `Prompt: ${(promptText || "GPU B-Roll").slice(0, 100)}`],
            });
          } catch (e) {
            console.error(`[broll] Failed to auto-wire footage into film file:`, e);
          }
          break;
        }

        if (st.state === 'failed') {
          record.error = st.error || 'GPU render failed';
          record.finishedAt = Date.now();
          console.error(`[broll] Job ${handle.jobId} failed:`, record.error);
          break;
        }
      }
    } catch (err) {
      record.state = 'failed';
      record.error = (err as { message?: string } | null)?.message || String(err);
      console.error(`[broll] Polling error on ${handle.jobId}:`, err);
    }
  })();

  return record;
}

/** The body of POST /api/broll/generate as the studio sends it; the checks in the route are its only validation. */
interface BrollGenerateBody {
  filmId?: string;
  shotId?: string;
  prompt?: string;
  allPending?: boolean;
  film?: Film;
  baseRev?: string | null;
}

/** Answers one B-roll request and returns true, or returns false when the request is for another handler. */
export function handleBrollRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // The folder is read on each request, after the Studio has loaded .env.
  const videosDir = getVideosDir();

  // Handle /api/broll/generate (Triggers GPU diffusion generation on remote box for B-Roll shots)
  if (url === '/api/broll/generate' && req.method === 'POST') {
    void readBody(req)
      .then(async (body) => {
        const { filmId, shotId, prompt: customPrompt, allPending, film: clientFilm, baseRev } = (body as BrollGenerateBody | null) || {};
        if (!filmId) {
          sendJson(res, 400, { error: 'filmId is required' });
          return;
        }
        if (!isSafeId(filmId) || (shotId !== undefined && !isSafeId(shotId))) {
          sendJson(res, 400, { error: 'filmId and shotId must be lowercase letters, digits and dashes' });
          return;
        }

        // Load film definition (prefer clientFilm if provided)
        const filmObj: Film | null = clientFilm || readFilm(filmId);

        if (!filmObj) {
          sendJson(res, 404, { error: `Film ${filmId} not found` });
          return;
        }
        // Every shot id becomes a footage file name below, including those of a film the client posted.
        if (filmObj.shots.some((s) => !isSafeId(s.id))) {
          sendJson(res, 400, { error: 'every shot id must be lowercase letters, digits and dashes' });
          return;
        }

        // If client passed updated film, persist it first so shot flags are synchronized
        if (clientFilm) {
          try {
            writeFilm(filmId, clientFilm, { owner: false, baseRev: baseRev ?? null });
          } catch (error) {
            if (!(error instanceof StaleFilmError)) throw error;
            sendStaleFilm(res, filmId, error.message);
            return;
          }
        }

        const spawnedJobs: BrollJobRecord[] = [];
        // Reuses a queued or running job of the same shot, or starts one; a prompt given here goes before the shot's own text.
        const reuseOrStart = async (shot: Film['shots'][number], prompt?: string) => {
          const existing = Array.from(brollJobs.values()).find(
            (j) => j.filmId === filmId && j.shotId === shot.id && (j.state === 'running' || j.state === 'queued')
          );
          if (existing) {
            spawnedJobs.push(existing);
          } else {
            const promptText = prompt || shot.visualDirection || shot.scriptText || 'Cinematic photoreal scene';
            const record = await startBrollJob(filmId, shot.id, promptText, shot.dur || 5);
            spawnedJobs.push(record);
          }
        };

        if (allPending) {
          const pendingShots = shotsAwaitingFootage({ ...filmObj, id: filmId });

          if (pendingShots.length === 0) {
            sendJson(res, 200, { ok: true, message: 'All B-roll footage already rendered and available', jobs: [] });
            return;
          }

          for (const shot of pendingShots) {
            await reuseOrStart(shot);
          }
        } else if (shotId) {
          const shot = filmObj.shots.find((s) => s.id === shotId);
          if (!shot) {
            sendJson(res, 404, { error: `Shot ${shotId} not found in film` });
            return;
          }
          await reuseOrStart(shot, customPrompt);
        } else {
          sendJson(res, 400, { error: 'Either shotId or allPending must be provided' });
          return;
        }

        sendJson(res, 200, { ok: true, jobs: spawnedJobs });
      })
      .catch((err) => {
        console.error('[broll] Error in /api/broll/generate:', err);
        sendJson(res, 500, { error: String(err) });
      });
    return true;
  }

  // Handle /api/broll/status (Check live GPU progress and existing footage)
  if (url === '/api/broll/status' && req.method === 'GET') {
    const parsedUrl = new URL(req.url || '', 'http://localhost');
    const filmId = parsedUrl.searchParams.get('filmId');
    if (!isSafeId(filmId)) {
      sendJson(res, 400, { error: 'filmId query parameter is required and must be lowercase letters, digits and dashes' });
      return true;
    }

    const footageDir = path.join(videosDir, filmId, 'footage');
    const existingFootage: Record<string, string> = {};
    if (fs.existsSync(footageDir)) {
      const files = fs.readdirSync(footageDir);
      for (const f of files) {
        if (f.endsWith('.mp4')) {
          const shotId = f.slice(0, -4);
          existingFootage[shotId] = `videos/${filmId}/footage/${f}`;
        }
      }
    }

    const jobs = Array.from(brollJobs.values()).filter((j) => j.filmId === filmId);
    const isGenerating = jobs.some((j) => j.state === 'queued' || j.state === 'running');

    sendJson(res, 200, {
      ok: true,
      jobs,
      isGenerating,
      existingFootage,
    });
    return true;
  }

  return false;
}
