/**
 * File Description: Vite configuration and custom development API plugins for Aideos Studio editor server.
 * Inputs and outputs: Vite plugins and API route handlers -> Vite development and API server configuration.
 * Used by: npm run editor, Vite build, and Render container.
 */

import { environment, resolveStudioPort } from "../backend/env.ts";
import { DEFAULT_FPS } from "../src/dl/defaults.ts";

import { z } from 'zod';
import { createHash } from 'node:crypto';
import { releaseChannel } from '../backend/releaseChannel.ts';
import { writeDescriptionCredits } from '../backend/masterAudio.ts';
import { deliverReel } from '../backend/reelCut/writer.ts';
import { loadReelContext, readStudioReelInputs, reelPackageDir } from '../backend/reelCut/brief.ts';
import { checkReelCut } from '../backend/reelCut/check.ts';
import { formatInputs, reelBudgetFor, reelSourceFingerprint } from '../backend/reelCut/store.ts';
import { buildNewProjectFilm } from '../backend/newProjectFilm.ts';
import { acceptanceCheck, acceptanceCheckForFilm, hashFileOrNull } from '../backend/filmAcceptance/store.ts';
import { REEL_MAX_SEC, reelCutSchema } from '../backend/reelCut/schema.ts';
import { deliveryTimeline, DELIVERY_CONFIG } from '../src/dl/delivery.ts';
import { persistStudioSoundtrack, rebuildStudioSoundtrack, studioSoundtrackRequestSchema } from '../backend/designSpec/soundtrackStudio.ts';
import { shortAfterSave } from '../backend/beatTiming/reel.ts';
import { fetchAudioItem, getAudioItemFilename, loadAudioLibrary, verifyAudioItem } from '../backend/audioLibrary/library.ts';
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream'
import { execFileSyncBounded, isProcTimeout } from '../backend/proc.ts'
import { readTranscriptWords } from '../backend/transcribe.ts'
import { applyCaptionPlacementDraft } from '../backend/designCheck/captionPlacement.ts';
import { checkCaptionPlacementDraftAsync } from '../backend/designCheck/captionPlacementDraft.ts';
import { filmSchema } from '../src/dl/schema.ts'
import { withFootage } from '../src/dl/footageWiring.ts'
import { newProjectFilmTheme } from '../src/projectTheme.ts';
import type { Film } from '../src/dl/schema.ts'
import { decideSave, filmRevision, revisionOfFilm } from '../backend/filmRevision.ts';
import { CorruptFilmError, StaleFilmError, readFilm, readStoredFilm, writeFilm as writeStoredFilm, type WriteFilmOptions } from '../backend/pipeline/filmStore.ts';
import { getVideosDir, getExamplesDir, listVideoPackages, resolvePackageDir } from '../backend/videoPackageLoader.ts'
import { DEFAULT_PRONUNCIATION_LEXICON, isNarrationDeliveryError, lexiconVoiceKey, narrationLineNotes, verifyAndPublishNarration, splitSentencesForTTS, stripSpokenMarkup, toSpokenForm, trimSilence, resolveAudioSourcePath, buildCaptionsVtt } from '../backend/audio.ts'
import { setActiveFilm } from '../backend/pipeline/generatedFiles.ts';
import { handlePreviewRoute } from '../backend/preview/previewRoutes.ts';
import { handleCinemaRoute } from '../backend/preview/cinemaRoutes.ts';
import { handleVoiceBoothRoute } from '../backend/preview/voiceBoothRoutes.ts';
import { handleYoutubeRoute } from '../backend/youtube/routes.ts';
import { checkVision, saveVision } from '../backend/vision/store.ts';
import { listChannelProfiles } from '../backend/channels/store.ts';
import { settleFilm } from '../backend/filmSettings.ts';
import { sharedCinemaPreviewEngine } from '../backend/preview/cinemaPreview.ts';
import { agentRunner } from '../backend/agentRun/runner.ts';
import { ensureEndCardVoice } from '../backend/endCard/voice.ts'
import { createExportJobs } from '../backend/exportJobs.ts'
import {
  applyStudioCorsHeaders,
  guardStudioApiRequest,
  isLocalStudioPage,
  resolveAllowedHosts,
  resolveResourcePolicy,
  resolveStudioHost,
} from '../backend/studioApiGuard.ts'
import {
  kokoroWorkerSynthesizer,
  readContainerMemoryLimit,
  requestedVoiceKey,
  sayToWav,
  STUDIO_KOKORO_SPEED,
  synthesizeVoiceover,
  VoiceSynthesisError,
} from '../backend/voiceSynthesis.ts'
import { AideosConfigError, resolveVoiceCloneSettings } from '../backend/aideosConfig.ts'
import {
  VCD_DEFAULT_VOICE_KEY,
  VCD_HINDI_VOICE_KEY,
  VcdUnavailableError,
  isVcdStudioVoice,
  probeVcdService,
  resolveVcdVoiceId,
  vcdStudioVoiceLanguage,
  vcdVoiceCacheKey,
  type VcdLanguagePreference,
} from '../backend/vcdClient.ts'
import { extractAudioPeaksAsync } from '../backend/timeline/waveform.ts'
import { detectFillers } from '../backend/editContext/detectFillers.ts'
import { detectSilences } from '../backend/editContext/detectSilences.ts'
import { buildEditContext } from '../backend/editContext/buildEditContext.ts'
import { planEdits, applyEditProgram } from '../backend/editPlanner/index.ts'
import { assertFilmWriteAssetsExist, assertLayeredAssetsExist, layeredMediaSources } from '../backend/timeline/layerAssetCheck.ts'
import { appendEditProvenanceRecord, readEditProvenanceLog } from '../backend/editPlanner/provenanceLog.ts'
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from '../src/dl/convertFilm.ts'
import {
  extractSpokenBlocks as extractSpokenVoiceoverBlocks,
  buildFilmPartsFromScript,
  plainTextToTaggedScript,
  generateAgentPrompt,
  generateDirectorTaskDocument,
  screenplayFromFilmShots,
} from '../backend/scriptIntake.ts'
import { narrationLines } from '../backend/storyScript.ts'
import { checkVoiceoverIntake } from '../backend/voiceoverIntake.ts'
import { AssetRefusal, type AssetRefusalCode } from '../backend/assets/limits.ts'
import { writablePackageDir } from '../backend/assets/package.ts'
import { listAssets } from '../backend/assets/store.ts'
import { receiveAssetUpload } from '../backend/assets/upload.ts'
import { storeUploadedMedia } from '../backend/media/uploadStore.ts'
import { probeDuration } from '../backend/media/probe.ts'
import { bodyLimitFor, declaredBodyTooLarge, isSafeId, readJsonBody, resolveInside, safeDecodeURIComponent, SAFE_ID } from '../backend/studioRequest.ts'
import { readNarrationLog, readScriptText, syncNarrationLog } from '../backend/narrationLog.ts'
import { recordedStatus, synthesizeLines, resampleLinear, voiceLinesDir, pacedVoiceKey, unpacedVoiceKey, lineSpeakerKeys, narratingVoiceKey, studioSpeakersKey, type SpokenLine } from '../backend/voiceLines.ts'
import { NARRATION_RATE, narrationGapsAt } from '../src/dl/pacingProfile.ts'
import { DEFAULT_KOKORO_SPEED } from '../backend/tts.ts'
import {
  assembleSegments,
  decodeWav,
  deriveShotDurations,
  encodeWav,
  narrationWordTimings,
  normalizePeak,
  timeStretch,
  DEFAULT_ASSEMBLE_OPTIONS,
} from '../backend/pcm.ts'
import {
  dispatchTask,
  paneDelivery,
  traceBus,
} from '../backend/agentBridge/index.ts'
import dotenv from 'dotenv'
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true })
import { createEngine } from '../backend/engine/index.ts'
import type { VideoJobSpec } from '../backend/engine/types.ts'

const captionCheckRequest = z.object({ film: filmSchema, previewFilm: filmSchema, format: z.enum(['long', 'reel']), shotId: z.string(), frame: z.number().finite().min(0) }).strict();

const filmsDir = path.resolve(__dirname, '../src/dl/films');
// The owner's personal, gitignored videos (AIDEOS_VIDEOS_DIR moves it); examples/ is the read-only fallback.
const videosDir = getVideosDir();
// Media sources in a film are relative to public/ (what staticFile() resolves against).
const PUBLIC_DIR = path.resolve(__dirname, '../public')
// Studio exports run as cancellable jobs; a render still going when the dev server exits is killed with it.
const exportJobs = createExportJobs();
// Studio Kokoro runs in its own worker process (backend/kokoroWorker.mjs), shared by every voiceover request.
const studioKokoro = kokoroWorkerSynthesizer();
process.on('exit', () => exportJobs.killAll());
// The render runs in its own process group, so Ctrl+C on the dev server never reaches it: stop it here.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.once(signal, () => {
    exportJobs.killAll();
    process.kill(process.pid, signal);
  });
}

// The voice the studio narrates with when a request does not name one (owner's cloned voice).
const DEFAULT_VOICE_KEY = VCD_DEFAULT_VOICE_KEY;

// Builds the same recording key for Studio cache lookups, status checks and fresh synthesis.
function studioLineCacheKey(speakers: string[], isClonedVoice: boolean, rate: number): string {
  const voiceKey = isClonedVoice ? speakers[0] : studioSpeakersKey(speakers);
  return pacedVoiceKey(lexiconVoiceKey(voiceKey, DEFAULT_PRONUNCIATION_LEXICON), rate);
}

// How fast the narration of a film plays: its own rate, or the house rate for a film from before it had one.
function filmNarrationRate(filmId: string): number {
  return readFilm(filmId)?.production?.narrationRate ?? NARRATION_RATE;
}

// Maps a stored narration backend or voiceLines voiceKey back to a Studio voice selector id.
function mapStoredVoiceToStudioId(raw: string): string | null {
  const key = unpacedVoiceKey(raw.trim());
  if (!key) return null;
  if (key === VCD_DEFAULT_VOICE_KEY || key === VCD_HINDI_VOICE_KEY) return key;
  if (key.startsWith('vcd:')) return key.endsWith(':hi') ? VCD_HINDI_VOICE_KEY : VCD_DEFAULT_VOICE_KEY;
  const head = key.split('|')[0];
  if (head.startsWith('kokoro-') || head.startsWith('aura-') || head.startsWith('macos-')) return head;
  if (head.startsWith('kokoro:')) return `kokoro-${head.slice('kokoro:'.length)}`;
  if (head.startsWith('say:')) return `macos-${head.slice('say:'.length).toLowerCase()}`;
  return null;
}

// Optional voice metadata can disappear during a rebuild. Other failures need a diagnostic.
function warnOnReadFailure(file: string, error: unknown): void {
  if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') console.warn('[Studio] Could not read', file, error);
}

// Detects the voice an existing project previously chose, or null for a new project without prior narration.
function detectProjectVoice(pkgDir: string, film: Film | null): string | null {
  if (film?.voiceover?.voice && film.voiceover.voice.trim()) {
    return film.voiceover.voice.trim();
  }
  const narrationPath = path.join(pkgDir, 'narration.json');
  if (fs.existsSync(narrationPath)) {
    try {
      const narration = JSON.parse(fs.readFileSync(narrationPath, 'utf8')) as { ttsBackend?: string; voice?: string | null };
      if (typeof narration.ttsBackend === 'string') {
        const mapped = mapStoredVoiceToStudioId(narration.ttsBackend);
        if (mapped) return mapped;
      }
    } catch (error) {
      warnOnReadFailure(narrationPath, error);
    }
  }
  const linesDir = voiceLinesDir(pkgDir);
  if (fs.existsSync(linesDir)) {
    try {
      const files = fs
        .readdirSync(linesDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => ({ file: path.join(linesDir, f), mtime: fs.statSync(path.join(linesDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const entry of files) {
        try {
          const meta = JSON.parse(fs.readFileSync(entry.file, 'utf8')) as { voiceKey?: string };
          if (typeof meta.voiceKey === 'string') {
            const mapped = mapStoredVoiceToStudioId(meta.voiceKey);
            if (mapped) return mapped;
          }
        } catch (error) {
          warnOnReadFailure(entry.file, error);
        }
      }
    } catch (error) {
      warnOnReadFailure(linesDir, error);
    }
  }
  return null;
}
const examplesDir = getExamplesDir();

// The schema's own id rule. It also happens to make traversal unrepresentable:
// a film can only ever be written as `<id>.ts` inside src/dl/films.
const FILM_ID = SAFE_ID;

// Revisions this server wrote, so the external-file watcher cannot replay a studio save (or one undone since) as an outside edit.
const studioFilmWrites = new Map<string, string>();

// Writes a film through the one film store (backend/pipeline/filmStore.ts) and returns the film as written with its revision.
// The owner's save also persists the studio soundtrack authoring data before either file lands, and brings the Short along when cuts are on the beat.
function writeFilm(filmId: string, incoming: Film, options: Omit<WriteFilmOptions, 'beforeWrite'>): { film: Film; rev: string } {
  const followShort = options.owner ? shortAfterSave(filmId, incoming) : null;
  const film = writeStoredFilm(filmId, incoming, { ...options, beforeWrite: options.owner ? persistStudioSoundtrack : undefined });
  followShort?.().catch((error: unknown) => console.warn(`[beat] The Short of ${filmId} did not follow: ${error instanceof Error ? error.message : String(error)}`));
  const rev = revisionOfFilm(film);
  studioFilmWrites.set(filmId, rev);
  return { film, rev };
}

// Wires a finished B-roll clip into its shot by the shared footage rule (src/dl/footageWiring.ts), captioned the way the Look lens captions it, and persists the film.
function wireStudioFootage(filmId: string, shotId: string, relPath: string, promptText: string): void {
  const stored = readStoredFilm(filmId);
  if (!stored) throw new Error(`no film found for "${filmId}"`);
  const { film, rev: baseRev } = stored;
  const shot = film.shots.find((s) => s.id === shotId);
  writeFilm(filmId, withFootage(film, shotId, relPath, shot?.visualDirection || promptText || 'GPU B-Roll'), { owner: false, baseRev });
  console.log(`[broll] Successfully wired ${relPath} into shot ${shotId} of ${filmId}`);
}

// Refuses a write that was based on an older film, with the film now on disk, so the caller can keep both versions.
function sendStaleFilm(res: ServerResponse, id: string, message = 'conflict'): void {
  const stored = readStoredFilm(id);
  sendJson(res, 409, { error: message, code: 'stale_revision', rev: stored?.rev ?? null, order: traceBus.getFilmUpdateOrder(id), film: stored?.film ?? null });
}

// Sends a film-store read failure: a corrupt film.json gets its own code so the studio can say what to repair.
function sendFilmReadError(res: ServerResponse, error: unknown): void {
  if (error instanceof CorruptFilmError) {
    sendJson(res, 500, { error: error.message, code: 'corrupt_film' });
    return;
  }
  sendJson(res, 500, { error: `Could not read the film: ${error instanceof Error ? error.message : String(error)}` });
}

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
};

// Writes script.md and records any narration change in the project's visible change list. Narration that
// changed on disk since the last look (an agent edited the file) is attributed to the agent first, then the
// studio's own write is attributed to the user.
const writeScriptWithLog = (pkgDir: string, text: string) => {
  fs.mkdirSync(pkgDir, { recursive: true });
  syncNarrationLog(pkgDir, 'agent');
  fs.writeFileSync(path.join(pkgDir, 'script.md'), text, 'utf8');
  syncNarrationLog(pkgDir, 'user');
};

/** Reads the request's JSON body, refusing more than the route's byte cap (see backend/studioRequest.ts). */
const readBody = (req: IncomingMessage) => readJsonBody(req, bodyLimitFor(req.url));

const ASSET_MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.vtt': 'text/vtt',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

// Streams a file to the response and closes both ends when either fails or the browser goes away mid-download (a bare .pipe() leaves the file handle open when a client aborts a range request, as video scrubbing does constantly).
function streamFileTo(res: ServerResponse, file: fs.ReadStream): void {
  pipeline(file, res, () => {
    /* pipeline has already destroyed both streams; a dropped client is not an error worth logging */
  });
}

// Serves a file from disk with byte-range support, so video/audio scrubbing works for
// per-video package assets that live outside Vite's publicDir (which won't follow the
// public/videos -> ../videos symlink due to its realpath containment check).
function serveFileWithRange(req: IncomingMessage, res: ServerResponse, filePath: string) {
  const stat = fs.statSync(filePath);
  const contentType = ASSET_MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;

  const allowedOrigin = applyStudioCorsHeaders(req, res, {
    methods: 'GET, HEAD, OPTIONS',
    headers: 'Range, Accept-Ranges, Content-Type',
    exposeHeaders: 'Content-Range, Accept-Ranges, Content-Length',
  });
  res.setHeader('Cross-Origin-Resource-Policy', resolveResourcePolicy(req, allowedOrigin));

  if (req.method === 'OPTIONS') {
    if (req.headers.origin && !allowedOrigin) {
      sendJson(res, 403, { error: 'Origin is not allowed by Aideos Studio.', code: 'origin_not_allowed' });
      return;
    }
    res.writeHead(204);
    res.end();
    return;
  }

  if (range) {
    const match = /bytes=(-?\d*)-(\d*)/.exec(range);
    let start = 0;
    let end = stat.size - 1;

    if (match) {
      if (match[1].startsWith('-')) {
        const suffix = parseInt(match[1].slice(1), 10);
        start = Math.max(0, stat.size - suffix);
        end = stat.size - 1;
      } else {
        start = match[1] ? parseInt(match[1], 10) : 0;
        end = match[2] ? parseInt(match[2], 10) : stat.size - 1;
      }
    }

    if (start >= stat.size || end >= stat.size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': contentType,
    });
    streamFileTo(res, fs.createReadStream(filePath, { start, end }));
    return;
  }

  res.writeHead(200, {
    'Content-Length': stat.size,
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
  });
  streamFileTo(res, fs.createReadStream(filePath));
}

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
        const current = brollJobs.get(handle.jobId);
        if (!current) break;
        if (Date.now() - record.startedAt > BROLL_JOB_MAX_MS) {
          current.state = 'failed';
          current.error = `GPU render did not finish within ${BROLL_JOB_MAX_MS / 60_000} minutes`;
          current.finishedAt = Date.now();
          console.error(`[broll] Job ${handle.jobId} gave up:`, current.error);
          break;
        }
        const st = await engine.status(handle.jobId);

        current.state = st.state;
        if (typeof st.progress === 'number') {
          current.progress = Math.max(current.progress, st.progress);
        }

        if (st.state === 'done') {
          const footageDir = path.join(videosDir, filmId, 'footage');
          if (!fs.existsSync(footageDir)) fs.mkdirSync(footageDir, { recursive: true });
          const relPath = `videos/${filmId}/footage/${shotId}.mp4`;
          const destPath = path.join(footageDir, `${shotId}.mp4`);
          await engine.fetchOutput(handle.jobId, destPath);

          current.footageSrc = relPath;
          current.progress = 1;
          current.finishedAt = Date.now();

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
          current.error = st.error || 'GPU render failed';
          current.finishedAt = Date.now();
          console.error(`[broll] Job ${handle.jobId} failed:`, current.error);
          break;
        }
      }
    } catch (err: any) {
      const current = brollJobs.get(handle.jobId);
      if (current) {
        current.state = 'failed';
        current.error = err?.message || String(err);
      }
      console.error(`[broll] Polling error on ${handle.jobId}:`, err);
    }
  })();

  return record;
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
    if (!fs.existsSync(videosDir)) {
      console.warn('[filmWatcher] Videos directory is gone; not re-attaching the watcher.');
      return;
    }
    startFilmWatcher();
    if (filmWatcher) console.warn(`[filmWatcher] Re-attached the watcher on the videos directory (attempt ${filmWatcherRestarts} of ${FILM_WATCHER_MAX_RESTARTS}).`);
  }, FILM_WATCHER_RETRY_DELAY_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

// Watches the videos directory for external modifications to film.json and broadcasts updates
function startFilmWatcher(): void {
  if (filmWatcher) return;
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
      if (!filename || !filename.endsWith('film.json')) return;
      const parts = filename.split(/[/\\]/);
      const slug = parts.length > 1 ? parts[0] : null;
      if (!slug || !FILM_ID.test(slug)) return;

      const existingTimer = debounceTimers.get(slug);
      if (existingTimer) clearTimeout(existingTimer);

      const timer = setTimeout(() => {
        debounceTimers.delete(slug);
        const filmPath = path.join(videosDir, slug, 'film.json');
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

      if (typeof timer.unref === 'function') timer.unref();
      debounceTimers.set(slug, timer);
    });

    filmWatcher = watcher;
    filmWatcherAttachedAt = Date.now();
    watcher.on('error', error => handleFilmWatcherError(watcher, error));
    if (typeof watcher.unref === 'function') {
      watcher.unref();
    }
  } catch (err) {
    console.warn('[filmWatcher] Could not attach watcher on videos directory:', err);
  }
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

// Serves the studio-run agent (backend/agentRun/): which agent runs the studio's tasks, its live status, cancelling a run,
// and the aideos MCP endpoint that agent works through.
async function handleAgentRoutes(req: IncomingMessage, res: ServerResponse, url: string): Promise<void> {
  const runner = agentRunner();

  if (url === '/api/mcp') {
    const { handleMcpRequest } = await import('../backend/agentRun/mcpRoute.ts');
    return handleMcpRequest(req, res, runner);
  }
  if (url === '/api/agent' && req.method === 'GET') {
    return sendJson(res, 200, { ...runner.status(), local: isLocalStudioPage(req) });
  }
  if (url === '/api/agent' && req.method === 'PUT') {
    const body = (await readBody(req).catch(() => ({}))) as { agent?: unknown; model?: unknown };
    try {
      runner.choose(body?.agent, body?.model);
    } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return sendJson(res, 200, { ...runner.status(), local: true });
  }
  if (url === '/api/agent' && req.method === 'DELETE') {
    runner.clear();
    return sendJson(res, 200, { ...runner.status(), local: true });
  }
  if (url === '/api/agent/cancel' && req.method === 'POST') {
    return sendJson(res, 200, { cancelled: runner.cancel() });
  }
  sendJson(res, 404, { error: `${req.method} ${url} is not an agent route` });
}

/** The HTTP status of an asset intake refusal: too large 413, no room 507, a name or file of the wrong kind 415, a missing film or asset 404, a clash 409, anything else 422. */
function assetRefusalStatus(code: AssetRefusalCode): number {
  switch (code) {
    case 'too-large':
      return 413;
    case 'disk-full':
    case 'package-full':
      return 507;
    case 'unsupported-type':
      return 415;
    case 'bad-package':
    case 'unknown-asset':
      return 404;
    case 'conflict':
      return 409;
    default:
      return 422;
  }
}

// Registers all API routes, static video package streaming, audio retiming, and CORS middlewares.
function setupApiMiddlewares(server: { middlewares: any; httpServer?: { address(): unknown } | null }): void {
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
        const activeFilmFile = path.resolve(__dirname, '../src/dl/activeFilm.ts');
        const activeFilmSource = fs.existsSync(activeFilmFile) ? fs.readFileSync(activeFilmFile, 'utf8') : '';
        const activeFilmId = /from\s+["']\.\/films\/([a-z0-9-]+)["']/.exec(activeFilmSource)?.[1];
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
        void deliverReel(slug, { mode: 'inline' }).then((outcome) => {
          if (outcome.status === 'needs_reel_cut') {
            sendJson(res, 422, { error: `${outcome.note}\n${outcome.nextSteps.join('\n')}` });
            return;
          }
          respond();
        }).catch((error) => sendJson(res, 422, { error: error instanceof Error ? error.message : String(error) }));
      }
      return;
    }

    // Handle /api/agent (the agent the studio runs for its tasks) and /api/mcp (the aideos tools that agent works
    // through). See backend/agentRun/runner.ts.
    if (url === '/api/agent' || url === '/api/agent/cancel' || url === '/api/mcp') {
      void handleAgentRoutes(req, res, url).catch((err) => {
        if (!res.headersSent) sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      });
      return;
    }

        // Enable byte-range streaming and caching for audio media to prevent playback stutter
        if (url.endsWith('.wav')) {
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Cache-Control', 'public, max-age=3600');
        } else if (url.endsWith('.vtt')) {
          res.setHeader('Cache-Control', 'no-cache');
        }

        // Shipped films name artwork under examples/. Never substitute a personal package or the SPA.
        if (url.startsWith('/examples/') && (req.method === 'GET' || req.method === 'HEAD')) {
          const rel = safeDecodeURIComponent(url.slice('/examples/'.length));
          const file = rel && /^[a-z0-9-]+\/visuals\/[\w.-]+\.(svg|png|jpe?g)$/i.test(rel)
            ? resolveInside(examplesDir, rel) : null;
          if (file && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
            serveFileWithRange(req, res, file);
          } else {
            res.writeHead(404).end();
          }
          return;
        }

        // Serve self-contained video package assets (footage, voiceover, script) directly
        // from videos/<slug>/ on disk. staticFile('videos/<slug>/...') resolves to this
        // same URL path under Vite's publicDir, but Vite's own static middleware won't
        // follow the public/videos symlink, so it's served explicitly here instead.
        if (url.startsWith('/videos/') && req.method === 'GET') {
          const rel = safeDecodeURIComponent(url.slice('/videos/'.length));
          const filePath = rel === null ? null : resolveInside(videosDir, rel);
          if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            serveFileWithRange(req, res, filePath);
            return;
          }
          const exampleFile = rel === null ? null : resolveInside(examplesDir, rel);
          if (exampleFile && fs.existsSync(exampleFile) && fs.statSync(exampleFile).isFile()) {
            serveFileWithRange(req, res, exampleFile);
            return;
          }
          const m = rel === null ? null : rel.match(/^([^/]+)\/footage\/([^/]+)$/);
          if (m && rel && !rel.includes('..')) {
            const legacyPath = path.resolve(__dirname, '../public/footage', `${m[1]}_${m[2]}`);
            if (fs.existsSync(legacyPath) && fs.statSync(legacyPath).isFile()) {
              serveFileWithRange(req, res, legacyPath);
              return;
            }
          }
        }

        // Serve cached pitch-corrected retimed audio directly from .tmp_audio/
        if (url.startsWith('/.tmp_audio/') && req.method === 'GET') {
          const rel = safeDecodeURIComponent(url.slice('/.tmp_audio/'.length));
          const filePath = rel === null ? null : resolveInside(path.resolve(__dirname, '../.tmp_audio'), rel);
          if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            serveFileWithRange(req, res, filePath);
            return;
          }
        }

        // Handle /api/audio/peaks (Compute or fetch amplitude envelope peaks for timeline waveforms without blocking the server)
        if (url.startsWith('/api/audio/peaks') && req.method === 'GET') {
          const parsedUrl = new URL(req.url ?? '', 'http://localhost');
          const src = parsedUrl.searchParams.get('src');
          const points = parseInt(parsedUrl.searchParams.get('points') || '100', 10);
          if (!src) {
            sendJson(res, 400, { error: 'src parameter is required' });
            return;
          }
          let resolvedPath: string;
          try {
            resolvedPath = resolveAudioSourcePath(src);
          } catch (err: any) {
            console.error('[audio/peaks] Error extracting audio peaks:', err);
            sendJson(res, 500, { error: err?.message || 'Failed to extract audio peaks' });
            return;
          }
          const peakCount = Math.max(10, Math.min(5000, Number.isFinite(points) ? points : 100));
          void extractAudioPeaksAsync(resolvedPath, peakCount)
            .then((peaksData) => sendJson(res, 200, peaksData))
            .catch((err: unknown) => {
              console.error('[audio/peaks] Error extracting audio peaks:', err);
              sendJson(res, 500, { error: err instanceof Error ? err.message : 'Failed to extract audio peaks' });
            });
          return;
        }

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
              const filename = `${outFormat}.mp4`;
              const rendersDir = path.join(videosDir, postedFilm.id, 'renders');
              const outPath = path.join(rendersDir, filename);
              let renderedFilm: Film = postedFilm;
              let endCardNotice: string | undefined;

              const { job, busy } = exportJobs.start({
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
              });
              sendJson(res, busy ? 409 : 202, busy ? { error: 'Another export is already running.', job } : { job });
            })
            .catch((err) => {
              sendJson(res, 500, { error: String(err) });
            });
          return;
        }

        // The Check lens view (state, six hard gates, score against the bar) of the posted film: whether it is the film that was reviewed.
        const acceptanceMatch = /^\/api\/acceptance\/([a-z0-9-]+)$/.exec(url.split('?')[0]);
        if (acceptanceMatch && req.method === 'POST') {
          const id = acceptanceMatch[1];
          if (!FILM_ID.test(id)) {
            sendJson(res, 400, { error: 'Valid film id is required' });
            return;
          }
          const format = new URL(req.url ?? '', 'http://localhost').searchParams.get('format') === 'reel' ? 'reel' : 'long';
          void readBody(req).then(async (body) => {
            const postedFilm = (body as { film?: Film } | null)?.film;
            if (!postedFilm || postedFilm.id !== id) {
              sendJson(res, 400, { error: 'Film payload must match the requested id' });
              return;
            }
            const exportFilm = postedFilm;
            if (format === 'reel') {
              const reelInputs = formatInputs(id, 'reel');
              if (path.resolve(reelInputs.film) !== path.resolve(path.join(videosDir, id, 'film.json'))) {
                sendJson(res, 200, { check: acceptanceCheck(path.join(videosDir, id), format, hashFileOrNull(reelInputs.film)) });
                return;
              }
            }
            sendJson(res, 200, { check: acceptanceCheckForFilm(path.join(videosDir, id), format, exportFilm) });
          }).catch((err) => sendJson(res, 500, { error: String(err) }));
          return;
        }

        // The export still in flight, so a reloaded page can pick the Check lens and header chip back up.
        if (url === '/api/export/current' && req.method === 'GET') {
          sendJson(res, 200, { job: exportJobs.current() ?? null });
          return;
        }

        // One export job's live state, or a cancel that kills the render and deletes the partial video.
        const exportJobMatch = /^\/api\/export\/([a-z0-9-]+)(\/cancel|\/download)?$/.exec(url);
        if (exportJobMatch) {
          const [, jobId, action] = exportJobMatch;
          if (action === '/cancel' && req.method === 'POST') {
            void exportJobs.cancel(jobId).then((job) => {
              if (!job) sendJson(res, 404, { error: 'Unknown export' });
              else sendJson(res, 200, { job });
            });
            return;
          }
          if (action === '/download' && (req.method === 'GET' || req.method === 'HEAD')) {
            if (!isLocalStudioPage(req)) {
              sendJson(res, 403, { error: 'Delivered videos are available from local Studio.' });
              return;
            }
            const job = exportJobs.get(jobId);
            if (job?.status === 'done' && job.delivery && fs.existsSync(job.delivery.path) && fs.lstatSync(job.delivery.path).isFile()) {
              serveFileWithRange(req, res, job.delivery.path);
            } else {
              sendJson(res, 404, { error: 'Delivered video not found' });
            }
            return;
          }
          if (!action && req.method === 'GET') {
            const job = exportJobs.get(jobId);
            if (!job) sendJson(res, 404, { error: 'Unknown export' });
            else sendJson(res, 200, { job });
            return;
          }
        }

        // Handle /api/downloads/:filename (Serve rendered video exports from package renders/ with fallback to out/)
        if (url.startsWith('/api/downloads/') && (req.method === 'GET' || req.method === 'HEAD')) {
          const filename = safeDecodeURIComponent(url.slice('/api/downloads/'.length));
          if (!filename || filename.includes('..') || filename.includes('\0')) {
            sendJson(res, 400, { error: 'Invalid filename' });
            return;
          }

          let filePath: string | null = null;

          const m = /^aideos_([a-z0-9-]+)_/.exec(filename);
          if (m) {
            const candidate = path.join(videosDir, m[1], 'renders', filename);
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              filePath = candidate;
            }
          }

          if (!filePath && fs.existsSync(videosDir)) {
            for (const pkg of fs.readdirSync(videosDir)) {
              const candidate = path.join(videosDir, pkg, 'renders', filename);
              if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                filePath = candidate;
                break;
              }
            }
          }

          if (!filePath && fs.existsSync(examplesDir)) {
            for (const pkg of fs.readdirSync(examplesDir)) {
              const candidate = path.join(examplesDir, pkg, 'renders', filename);
              if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                filePath = candidate;
                break;
              }
            }
          }

          const oldOut = path.resolve(__dirname, '../out', filename);
          if (!filePath && fs.existsSync(oldOut) && fs.statSync(oldOut).isFile()) {
            filePath = oldOut;
          }

          if (filePath) {
            serveFileWithRange(req, res, filePath);
            return;
          }
          sendJson(res, 404, { error: 'File not found' });
          return;
        }

        // Handle /api/broll/generate (Triggers GPU diffusion generation on remote box for B-Roll shots)
        if (url === '/api/broll/generate' && req.method === 'POST') {
          void readBody(req)
            .then(async (body: any) => {
              const { filmId, shotId, prompt: customPrompt, allPending, film: clientFilm, baseRev } = body || {};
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

              if (allPending) {
                const pendingShots = filmObj.shots.filter((s) => {
                  if (!s.needsFootage) return false;
                  return !fs.existsSync(path.join(videosDir, filmId, 'footage', `${s.id}.mp4`));
                });

                if (pendingShots.length === 0) {
                  sendJson(res, 200, { ok: true, message: 'All B-roll footage already rendered and available', jobs: [] });
                  return;
                }

                for (const shot of pendingShots) {
                  const existing = Array.from(brollJobs.values()).find(
                    (j) => j.filmId === filmId && j.shotId === shot.id && (j.state === 'running' || j.state === 'queued')
                  );
                  if (existing) {
                    spawnedJobs.push(existing);
                  } else {
                    const promptText = shot.visualDirection || shot.scriptText || 'Cinematic photoreal scene';
                    const record = await startBrollJob(filmId, shot.id, promptText, shot.dur || 5);
                    spawnedJobs.push(record);
                  }
                }
              } else if (shotId) {
                const shot = filmObj.shots.find((s) => s.id === shotId);
                if (!shot) {
                  sendJson(res, 404, { error: `Shot ${shotId} not found in film` });
                  return;
                }

                const existing = Array.from(brollJobs.values()).find(
                  (j) => j.filmId === filmId && j.shotId === shotId && (j.state === 'running' || j.state === 'queued')
                );
                if (existing) {
                  spawnedJobs.push(existing);
                } else {
                  const promptText = customPrompt || shot.visualDirection || shot.scriptText || 'Cinematic photoreal scene';
                  const record = await startBrollJob(filmId, shot.id, promptText, shot.dur || 5);
                  spawnedJobs.push(record);
                }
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
          return;
        }

        // Handle /api/broll/status (Check live GPU progress and existing footage)
        if (url === '/api/broll/status' && req.method === 'GET') {
          const parsedUrl = new URL(req.url || '', 'http://localhost');
          const filmId = parsedUrl.searchParams.get('filmId');
          if (!isSafeId(filmId)) {
            sendJson(res, 400, { error: 'filmId query parameter is required and must be lowercase letters, digits and dashes' });
            return;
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
          return;
        }

        // Handle /api/narration/:id (the narration change list, and which lines already have a recording)
        if (url.startsWith('/api/narration/') && req.method === 'GET') {
          void (async () => {
            const parsedUrl = new URL(req.url ?? '', 'http://localhost');
            const narrationId = parsedUrl.pathname.slice('/api/narration/'.length);
            if (!narrationId || !FILM_ID.test(narrationId)) {
              sendJson(res, 400, { error: `Invalid project ID: "${narrationId}"` });
              return;
            }
            const pkgDir = path.join(videosDir, narrationId);
            if (!fs.existsSync(pkgDir)) {
              sendJson(res, 404, { error: `Project "${narrationId}" not found` });
              return;
            }
            // Anything that changed script.md since the last look was not made by this studio: it is the agent's.
            syncNarrationLog(pkgDir, 'agent');
            const text = readScriptText(pkgDir);
            const lines = narrationLines(text);
            const projectVoice = detectProjectVoice(pkgDir, readFilm(narrationId));
            const requestedVoice = parsedUrl.searchParams.get('voice') || projectVoice || DEFAULT_VOICE_KEY;
            let cacheVoiceKey = requestedVoiceKey(requestedVoice);
            let voiceService: Awaited<ReturnType<typeof probeVcdService>> | null = null;
            if (isVcdStudioVoice(requestedVoice)) {
              const settings = resolveVoiceCloneSettings();
              voiceService = await probeVcdService({ url: settings.url, voiceId: settings.voiceId });
              if (voiceService.voiceId) {
                cacheVoiceKey = vcdVoiceCacheKey(
                  voiceService.voiceId,
                  vcdStudioVoiceLanguage(requestedVoice, settings.language),
                );
              }
            }
            const recorded = recordedStatus(pkgDir, lines, studioLineCacheKey([cacheVoiceKey], isVcdStudioVoice(requestedVoice), filmNarrationRate(narrationId)));
            sendJson(res, 200, {
              ok: true,
              revision: createHash('sha1').update(text).digest('hex').slice(0, 12),
              entries: (readNarrationLog(pkgDir)?.entries ?? []).slice(-100).reverse(),
              lines: lines.map((line, index) => ({ text: line, recorded: recorded[index] })),
              projectVoice,
              voiceService,
            });
          })().catch((err) => sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) }));
          return;
        }

        // Handle /api/scripts/:id (Read and Save scripts, self-contained under videos/<id>/)
        if (url.startsWith('/api/scripts/')) {
          const scriptId = url.slice('/api/scripts/'.length);
          if (!scriptId || !FILM_ID.test(scriptId)) {
            sendJson(res, 400, { error: `Invalid script ID: "${scriptId}"` });
            return;
          }
          const pkgDir = path.join(videosDir, scriptId);

          if (req.method === 'GET') {
            try {
              const scriptFile = path.join(pkgDir, 'script.md');
              let script: string;
              try {
                script = fs.readFileSync(scriptFile, 'utf8');
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                // A fresh checkout can have only the film. A corrupt film must never open as an empty draft.
                script = screenplayFromFilmShots(readFilm(scriptId)?.shots ?? []);
              }
              sendJson(res, 200, { ok: true, script });
            } catch (error) {
              sendFilmReadError(res, error);
            }
            return;
          }

          if (req.method === 'POST') {
            void readBody(req).then((body: any) => {
              const { script } = body || {};
              // A plain-text story is converted here (no agent); a tagged script is stored exactly as sent.
              writeScriptWithLog(pkgDir, plainTextToTaggedScript(script || ''));
              sendJson(res, 200, { ok: true, file: `videos/${scriptId}/script.md` });
            }).catch(err => sendJson(res, 500, { error: String(err) }));
            return;
          }
        }

        // Handle /api/parse-script-scenes (Intelligently construct shots, visual directions & nodes from screenplay)
        if (url === '/api/parse-script-scenes' && req.method === 'POST') {
          void readBody(req).then(async (body: any) => {
            const { script, filmTitle = "Film", targetDurationSec, projectId = "kvcache" } = body || {};
            if (!projectId || !FILM_ID.test(projectId)) {
              sendJson(res, 400, { error: `Invalid project ID: "${projectId}"` });
              return;
            }
            if (!script || !script.trim()) {
              sendJson(res, 400, { error: 'Script text is required' });
              return;
            }

            // A plain-text story is converted by Aideos itself (deterministic, no agent, no model call); a tagged
            // script comes back unchanged. The agent only ever fills the visual and on-screen slots afterwards.
            const scriptToBuild = plainTextToTaggedScript(script);
            const transformed = scriptToBuild !== script;

            const { shots, nodes, edges, spokenText, wordCount, durationSec } = buildFilmPartsFromScript(scriptToBuild, targetDurationSec);

            if (shots.length === 0) {
              sendJson(res, 422, {
                ok: false,
                error: 'No video scenes could be created from the provided script text.',
                shots: [],
                nodes: [],
                edges: [],
              });
              return;
            }

            const pkgDir = path.join(videosDir, projectId);
            if (!fs.existsSync(pkgDir)) fs.mkdirSync(pkgDir, { recursive: true });

            // Persist screenplay doc
            writeScriptWithLog(pkgDir, scriptToBuild);

            // Generate Creative Director directive & prompt for terminal coding agent
            const taskOpts = {
              projectId,
              filmTitle,
              shotCount: shots.length,
              durationSec,
              spokenWordCount: wordCount,
            };
            const agentPrompt = generateAgentPrompt(taskOpts);
            const taskDoc = generateDirectorTaskDocument(taskOpts);

            const taskPath = path.join(pkgDir, 'director_task.md');
            fs.writeFileSync(taskPath, taskDoc, 'utf8');
            const rootTaskPath = path.resolve(__dirname, '../.aideos_task.md');
            fs.writeFileSync(rootTaskPath, taskDoc, 'utf8');

            // Automatically prompt and dispatch to connected coding agent across channels
            const dispatch = await dispatchTask({
              eventType: "auto_build_scenes",
              filmId: projectId,
              filmTitle,
              scriptText: scriptToBuild,
              durationSec,
              shotCount: shots.length,
            });

            traceBus.recordStep({
              phase: "authoring",
              source: "pipeline",
              filmId: projectId,
              title: "Auto-Build: Scenes & Graph Built",
              description: `Constructed ${shots.length} shots and ${nodes.length} canvas nodes (${durationSec}s total duration)`,
              status: "done",
              details: [
                `Spoken Words: ${wordCount}`,
                `Shots: ${shots.length}`,
                `Canvas Nodes: ${nodes.length}`,
                `Story converted to tagged script: ${transformed ? "yes (deterministic, no agent)" : "no (already tagged)"}`,
              ],
            });

            sendJson(res, 200, {
              ok: true,
              shots,
              nodes,
              edges,
              spokenText,
              wordCount,
              durationSec,
              script: transformed ? scriptToBuild : undefined,
              transformed,
              agentPrompt,
              taskFile: `videos/${projectId}/director_task.md`,
              dispatch,
            });
          }).catch(err => sendJson(res, 500, { error: String(err) }));
          return;
        }

        // Handle /api/prompt-agent (Directly auto-prompts active terminal agent)
        if (url === '/api/prompt-agent' && req.method === 'POST') {
          void readBody(req).then(async (body: any) => {
            const { filmId = "kvcache", filmTitle = "Film", event = "custom_directive", customInstruction, script } = body || {};
            const dispatch = await dispatchTask({
              eventType: event as any || "custom_directive",
              filmId,
              filmTitle,
              customInstruction,
              scriptText: script,
              // A second click (or a client retry) while this task is open reuses it instead of adding another.
              idempotent: true,
            });
            sendJson(res, 200, { ok: true, dispatch, prompt: dispatch.prompt });
          }).catch(err => sendJson(res, 500, { error: String(err) }));
          return;
        }

        // Handle /api/prompt-agent/queue (where a prompt stands in the agent's terminal: queued, sending, sent or failed)
        if (url === '/api/prompt-agent/queue' && req.method === 'GET') {
          const id = new URL(req.url ?? '', 'http://localhost').searchParams.get('id');
          const entry = id ? paneDelivery.get(id) : undefined;
          if (!entry) {
            sendJson(res, 404, { error: 'Unknown prompt delivery' });
            return;
          }
          sendJson(res, 200, { ok: true, entry });
          return;
        }

        // Handle /api/agent/trace (SSE stream for live Agent Trace telemetry)
        if (url === '/api/agent/trace' && req.method === 'GET') {
          const parsedUrl = new URL(req.url ?? '', 'http://localhost');
          const filmId = parsedUrl.searchParams.get('filmId') || undefined;

          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
          });

          // End a broken stream so its close handler releases subscriptions and the heartbeat.
          const writeEvent = (text: string) => {
            if (res.destroyed || res.writableEnded) return;
            try {
              res.write(text);
            } catch (error) {
              console.warn('[Studio] Trace stream write failed', error);
              res.destroy();
            }
          };

          // Handshake connected event
          writeEvent(`event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: new Date().toISOString() })}\n\n`);

          // Send recent steps history so the subscriber has recent context immediately
          const history = traceBus.getRecentSteps({ filmId });
          for (const step of history) {
            writeEvent(`event: step\ndata: ${JSON.stringify(step)}\n\n`);
          }

          // Subscribe to live steps on the trace bus
          const unsubscribe = traceBus.subscribe((step) => {
            if (!filmId || !step.filmId || step.filmId === filmId) {
              writeEvent(`event: step\ndata: ${JSON.stringify(step)}\n\n`);
            }
          });

          // Subscribe to live film updates on the trace bus
          const unsubscribeFilm = traceBus.onFilmUpdate((update) => {
            if (!filmId || update.filmId === filmId) {
              writeEvent(`event: film_updated\ndata: ${JSON.stringify(update)}\n\n`);
            }
          });

          // Keep connection alive with periodic heartbeat
          const heartbeat = setInterval(() => {
            writeEvent(': heartbeat\n\n');
          }, 15000);

          res.once('close', () => {
            clearInterval(heartbeat);
            unsubscribe();
            unsubscribeFilm();
          });
          return;
        }

        // Handle DELETE /api/agent/trace (Reset trace history)
        if (url === '/api/agent/trace' && req.method === 'DELETE') {
          traceBus.clear();
          sendJson(res, 200, { ok: true, message: 'Trace history cleared' });
          return;
        }

        // Handle /api/media/list (List all uploaded / available media assets)
        if (url === '/api/media/list' && req.method === 'GET') {
          const mediaDir = path.resolve(__dirname, '../public/media');
          if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });
          const files = fs.readdirSync(mediaDir);
          const assets = files.map((f) => {
            const ext = path.extname(f).toLowerCase();
            const type = ['.mp4', '.mov', '.webm'].includes(ext) ? 'video' : ['.mp3', '.wav', '.aac'].includes(ext) ? 'audio' : 'image';
            const stats = fs.statSync(path.join(mediaDir, f));
            return {
              id: f,
              filename: f,
              src: `media/${f}`,
              type,
              sizeBytes: stats.size,
            };
          });
          sendJson(res, 200, { ok: true, assets });
          return;
        }

        // Handle /api/media/upload (Upload external video/audio/image footage)
        if (url === '/api/media/upload' && req.method === 'POST') {
          void readBody(req).then(async (body: any) => {
            const { filename, base64Data } = body || {};
            if (!filename || !base64Data) {
              sendJson(res, 400, { error: 'filename and base64Data are required' });
              return;
            }
            const mediaDir = path.resolve(__dirname, '../public/media');
            if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });

            const safeName = String(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
            if (/^\.+$/.test(safeName)) {
              sendJson(res, 400, { error: 'filename must name a file' });
              return;
            }
            // Never overwrite: the same bytes reuse the file, different bytes under a taken name get a versioned name.
            const stored = storeUploadedMedia(mediaDir, safeName, Buffer.from(base64Data, 'base64'));
            const storedName = stored.name;
            const filePath = path.join(mediaDir, storedName);

            let duration = 5.0;
            let width: number | undefined;
            let height: number | undefined;
            let fps: number | undefined;
            const ext = path.extname(storedName).toLowerCase();
            const isVideo = ['.mp4', '.mov', '.webm'].includes(ext);
            const isAudio = ['.mp3', '.wav', '.aac'].includes(ext);

            try {
              if (isVideo || isAudio) {
                duration = probeDuration(filePath);
              }

              if (isVideo) {
                const out = execFileSyncBounded('ffprobe', [
                  '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate',
                  '-of', 'csv=s=x:p=0', filePath,
                ], { encoding: 'utf8', stdio: 'pipe' }).trim();
                if (out) {
                  const [w, h, rate] = out.split('x');
                  width = Number(w);
                  height = Number(h);
                  if (!(width > 0 && height > 0)) throw new Error(`no video size could be read from ${filePath}`);
                  const [num, den] = (rate ?? '').split('/').map(Number);
                  if (num > 0 && den > 0) fps = num / den;
                  else console.warn('[Studio] Unknown frame rate for', storedName);
                }
              }
            } catch (err) {
              console.warn('[Studio] Could not probe uploaded media', storedName, err);
              if (stored.written) {
                try {
                  fs.unlinkSync(filePath);
                } catch (unlinkErr) {
                  console.warn('[Studio] Could not remove failed upload', storedName, unlinkErr);
                }
              }
              const code = (err as NodeJS.ErrnoException | null)?.code;
              if (code === 'ENOENT' || code === 'EACCES' || isProcTimeout(err)) {
                sendJson(res, 503, { error: 'The server cannot inspect media right now (ffprobe unavailable or timed out). Try the upload again later.' });
              } else {
                sendJson(res, 422, { error: `Could not read ${storedName} as ${isVideo ? 'video' : 'audio'}. Export it again and retry the upload.` });
              }
              return;
            }

            sendJson(res, 200, {
              ok: true,
              asset: {
                id: storedName,
                filename: storedName,
                src: `media/${storedName}`,
                type: isVideo ? 'video' : isAudio ? 'audio' : 'image',
                versioned: stored.versioned,
                duration,
                ...(width ? { width } : {}),
                ...(height ? { height } : {}),
                ...(fps ? { fps } : {}),
              },
            });
          }).catch((err) => sendJson(res, 500, { error: String(err) }));
          return;
        }

        // Handle POST /api/assets/upload?film=<slug>&filename=<name> (a streamed upload of one user video or image into the film package's assets/)
        if (url === '/api/assets/upload' && req.method === 'POST') {
          const qs = new URL(req.url ?? '/', 'http://localhost').searchParams;
          void (async () => {
            try {
              const pkg = writablePackageDir(qs.get('film') ?? '');
              const declared = Number(req.headers['content-length']);
              const result = await receiveAssetUpload(req, { pkg, filename: qs.get('filename') ?? '', declaredBytes: Number.isFinite(declared) ? declared : undefined });
              sendJson(res, result.created ? 201 : 200, { ok: true, created: result.created, asset: result.record });
            } catch (err) {
              if (err instanceof AssetRefusal) {
                res.setHeader('Connection', 'close');
                sendJson(res, assetRefusalStatus(err.code), { error: err.message, code: err.code });
              } else {
                sendJson(res, 500, { error: String(err) });
              }
            }
          })();
          return;
        }

        // Handle GET /api/assets/list?film=<slug>[&all=1] (the asset cards of a film: records only, no media)
        if (url === '/api/assets/list' && req.method === 'GET') {
          try {
            const qs = new URL(req.url ?? '/', 'http://localhost').searchParams;
            const listed = listAssets(writablePackageDir(qs.get('film') ?? ''), { includeRetired: qs.get('all') === '1' });
            sendJson(res, 200, { ok: true, assets: listed.assets, problems: listed.problems });
          } catch (err) {
            if (err instanceof AssetRefusal) sendJson(res, assetRefusalStatus(err.code), { error: err.message, code: err.code });
            else sendJson(res, 500, { error: String(err) });
          }
          return;
        }

        // Handle /api/edit-log (Provenance log for a film's AI edit history - Phase 4)
        if (url.startsWith('/api/edit-log') && req.method === 'GET') {
          const qs = new URL(req.url ?? '/', 'http://localhost').searchParams;
          const filmId = qs.get('filmId') || '';
          if (!filmId || !FILM_ID.test(filmId)) {
            sendJson(res, 400, { error: 'filmId query param is required and must be a valid film slug' });
            return;
          }
          const records = readEditProvenanceLog(videosDir, filmId);
          sendJson(res, 200, { filmId, count: records.length, records });
          return;
        }

        if (url.startsWith('/api/edit-log') && req.method === 'POST') {
          void readBody(req).then((body: any) => {
            const { filmId, request, plan, ops, attempts = 1, dryRun = false, source = 'studio', warnings = [] } = body || {};
            if (!filmId || !FILM_ID.test(filmId)) {
              sendJson(res, 400, { error: 'filmId is required and must be a valid film slug' });
              return;
            }
            appendEditProvenanceRecord(videosDir, filmId, {
              request: request || 'Applied AI edit',
              plan: plan || '',
              ops: Array.isArray(ops) ? ops : [],
              attempts: typeof attempts === 'number' ? attempts : 1,
              dryRun: Boolean(dryRun),
              source,
              warnings: Array.isArray(warnings) ? warnings : [],
            });
            sendJson(res, 200, { ok: true, filmId });
          }).catch((err) => sendJson(res, 500, { error: String(err) }));
          return;
        }

        // Handle /api/ai-edit (Model-driven AI editing core, planning and executing EditOp programs)
        if (url === '/api/ai-edit' && req.method === 'POST') {
          void readBody(req).then(async (body: any) => {
            const { film, request, agentHints, transcript: providedTranscript, dryRun = true, baseRev } = body || {};
            if (!film || !request) {
              sendJson(res, 400, { error: 'film and request are required' });
              return;
            }
            if (film.id !== undefined && !isSafeId(film.id)) {
              sendJson(res, 400, { error: 'film.id must be lowercase letters, digits and dashes' });
              return;
            }

            try {
              // Convert Film to LayeredFilm if necessary
              const layered = film.layers && film.clips ? film : convertFilmToLayeredFilm(film);
              const filmId = film.id || 'film';

              // Load or use provided transcript
              const { words: transcript, warning } = Array.isArray(providedTranscript) && providedTranscript.length
                ? { words: providedTranscript, warning: undefined }
                : readTranscriptWords(filmId, videosDir);

              const fillers = detectFillers(transcript);
              const silences = detectSilences(transcript);
              const durationSec = layered.clips.reduce((max: number, c: any) => Math.max(max, c.position + (c.end - c.start)), 0) || 30;

              const context = buildEditContext(layered, transcript, fillers, silences, {
                fps: layered.fps || DEFAULT_FPS,
                durationSec,
                accent: layered.accent,
                theme: layered.theme,
              });

              // Automatically prompt and dispatch to connected coding agent across channels
              const dispatch = await dispatchTask({
                eventType: "ai_edit",
                filmId,
                filmTitle: film.title || filmId,
                customInstruction: request,
                durationSec,
                shotCount: film.shots?.length || 0,
                metadata: { editRequest: request, dryRun },
              });

              traceBus.recordStep({
                phase: "ai_edit",
                source: "pipeline",
                filmId,
                title: `AI Edit Request: "${request.slice(0, 60)}"`,
                description: `Planning video edit program for ${film.title || filmId}`,
                status: "running",
                details: [
                  `Request: ${request}`,
                  `Clips: ${layered.clips.length}`,
                  `Duration: ${durationSec.toFixed(1)}s`,
                ],
              });

              const planResult = await planEdits(request, context, undefined, { agentHints });
              const warnings = warning ? [...planResult.warnings, warning] : planResult.warnings;

              traceBus.recordStep({
                phase: "ai_edit",
                source: "pipeline",
                filmId,
                title: `AI Edit Planned: ${planResult.ops.length} op(s)`,
                description: planResult.plan.slice(0, 100),
                status: "done",
                details: planResult.ops.map((o: any) => `${o.op}`),
              });

              // If dryRun, return plan and ops for client preview/approval
              if (dryRun) {
                appendEditProvenanceRecord(videosDir, filmId, {
                  request,
                  plan: planResult.plan,
                  ops: planResult.ops,
                  attempts: planResult.attempts,
                  dryRun: true,
                  source: "studio",
                  warnings,
                });

                sendJson(res, 200, {
                  ok: true,
                  dryRun: true,
                  plan: planResult.plan,
                  ops: planResult.ops,
                  attempts: planResult.attempts,
                  warnings,
                  context,
                  dispatch,
                });
                return;
              }

              // Apply the edit program
              const appliedResult = applyEditProgram(layered, planResult.ops, context);
              if (appliedResult.rejected.length > 0) {
                sendJson(res, 422, {
                  ok: false,
                  error: 'Failed to apply planned operations',
                  rejected: appliedResult.rejected,
                  plan: planResult.plan,
                  ops: planResult.ops,
                  dispatch,
                });
                return;
              }

              const updatedFilm = convertLayeredFilmToFilm(appliedResult.film, film);
              try {
                const onDisk = readFilm(updatedFilm.id);
                const knownSources = onDisk ? layeredMediaSources(convertFilmToLayeredFilm(onDisk)) : new Set<string>();
                assertLayeredAssetsExist(appliedResult.film, { baseDir: PUBLIC_DIR, knownSources });
              } catch (assetError) {
                sendJson(res, 422, {
                  ok: false,
                  error: assetError instanceof Error ? assetError.message : String(assetError),
                  code: 'missing_asset',
                  plan: planResult.plan,
                  ops: planResult.ops,
                  dispatch,
                });
                return;
              }
              writeFilm(updatedFilm.id, updatedFilm, {
                owner: false,
                baseRev: baseRev ?? null,
                agentEdit: planResult.ops.some((op: { op: string }) => op.op === 'set_caption_placement'),
              });

              appendEditProvenanceRecord(videosDir, filmId, {
                request,
                plan: planResult.plan,
                ops: planResult.ops,
                attempts: planResult.attempts,
                dryRun: false,
                source: "studio",
                warnings,
              });

              traceBus.recordStep({
                phase: "ai_edit",
                source: "pipeline",
                filmId,
                title: `AI Edit Applied: ${planResult.ops.length} op(s)`,
                description: `Successfully applied and saved edit program to ${updatedFilm.id}`,
                status: "done",
              });

              sendJson(res, 200, {
                ok: true,
                dryRun: false,
                plan: planResult.plan,
                ops: planResult.ops,
                attempts: planResult.attempts,
                warnings,
                film: updatedFilm,
                dispatch,
              });
            } catch (err: any) {
              if (err instanceof StaleFilmError) {
                sendStaleFilm(res, film.id, err.message);
                return;
              }
              console.error('[ai-edit] Error planning/applying edit:', err);
              sendJson(res, 500, { error: err?.message || 'Failed to process AI edit request' });
            }
          }).catch((err) => sendJson(res, 500, { error: String(err) }));
          return;
        }

        // Handle /api/generate-voiceover (AI Voice Synthesis with My voice [vcd] / Kokoro / Deepgram / macOS TTS)
        if (url === '/api/generate-voiceover' && req.method === 'POST') {
          void readBody(req).then(async (body: any) => {
            const { script, voice = DEFAULT_VOICE_KEY, projectId = 'kvcache', spokenTextOverride, language: requestedLanguage } = body || {};
            if (!projectId || !FILM_ID.test(projectId)) {
              sendJson(res, 400, { error: `Invalid project ID: "${projectId}"` });
              return;
            }
            if ((!script || !script.trim()) && (!spokenTextOverride || !spokenTextOverride.trim())) {
              sendJson(res, 400, { error: 'Script text or spoken words are required to generate voiceover.' });
              return;
            }

            let intakeNotices: string[] = [];
            const intake = checkVoiceoverIntake(script || '');
            intakeNotices = intake.intakeNotices;
            if (!intake.ok) {
              sendJson(res, intake.status, { error: intake.error, intakeNotices });
              return;
            }

            // The narration lines to record: only the spoken lines of a tagged script, the paragraphs of a plain
            // story, or the spoken text override, one recording per line.
            const narrationLinesToSpeak: string[] = spokenTextOverride && typeof spokenTextOverride === 'string' && spokenTextOverride.trim()
              ? spokenTextOverride.split(/\n\s*\n+/).map((t: string) => t.trim()).filter(Boolean)
              : extractSpokenVoiceoverBlocks(script || '');
            const cleanText = narrationLinesToSpeak.join('\n\n');

            if (!cleanText || !cleanText.trim()) {
              sendJson(res, 400, { error: 'No narration found in the script. Write your story as paragraphs, or ask your agent to write it.' });
              return;
            }

            const pkgDir = path.join(videosDir, projectId);
            if (!fs.existsSync(pkgDir)) fs.mkdirSync(pkgDir, { recursive: true });

            const outFilename = 'voiceover.wav';
            const publicPath = path.join(pkgDir, outFilename);

            let generated = false;
            let synthesisError: VoiceSynthesisError | undefined;
            let vcdError: Error | undefined;
            let narrationError: Error | undefined;

            const deepgramKey = environment.DEEPGRAM_API_KEY || '';

            let lineSummary = { total: narrationLinesToSpeak.length, recorded: 0, reused: 0 };
            const otherVoices: { voice: string; lines: number }[] = [];
            let resolvedVcdVoiceId: string | undefined;
            let resolvedVcdUrl: string | undefined;
            let resolvedVcdLanguage: VcdLanguagePreference | undefined;
            let cacheVoiceKey = requestedVoiceKey(voice);
            let assembledShotDurations: number[] | undefined;
            let narrationChecks: Awaited<ReturnType<typeof verifyAndPublishNarration>> | undefined;
            const isClonedVoice = isVcdStudioVoice(voice);
            const narrationRate = filmNarrationRate(projectId);

            try {
              if (isClonedVoice) {
                const settings = resolveVoiceCloneSettings();
                const resolved = await resolveVcdVoiceId({ url: settings.url, voiceId: settings.voiceId });
                resolvedVcdUrl = resolved.url;
                resolvedVcdVoiceId = resolved.voiceId;
                const resolvedLang: VcdLanguagePreference =
                  requestedLanguage === 'en' || requestedLanguage === 'hi' || requestedLanguage === 'auto'
                    ? requestedLanguage
                    : vcdStudioVoiceLanguage(voice, settings.language);
                resolvedVcdLanguage = resolvedLang;
                cacheVoiceKey = vcdVoiceCacheKey(resolved.voiceId, resolvedLang);
              }

              const synthDeps = {
                fetch,
                kokoro: studioKokoro,
                say: sayToWav,
                memoryLimitBytes: readContainerMemoryLimit,
                platform: process.platform,
              };
              // One recording per line, kept under videos/<id>/voiceover_lines/ by content fingerprint: a line whose
              // words and voice are unchanged is reused as is, so only edited or new lines are recorded again.
              // A line is stored under the voice that actually spoke it, so a fallback voice is never reused as the requested one.
              const recordLine = async (text: string): Promise<SpokenLine> => {
                const sentences = splitSentencesForTTS(text, 1800);
                const chunks: Array<{ text: string; samples: Float32Array }> = [];
                let sampleRate = 24000;
                const speakers: string[] = [];
                for (const sentence of sentences) {
                  const spoken = await synthesizeVoiceover(
                    {
                      text: toSpokenForm(sentence, DEFAULT_PRONUNCIATION_LEXICON),
                      voice,
                      kokoroSpeed: STUDIO_KOKORO_SPEED,
                      ...(resolvedVcdUrl ? { vcdUrl: resolvedVcdUrl } : {}),
                      ...(resolvedVcdVoiceId ? { vcdVoiceId: resolvedVcdVoiceId } : {}),
                      ...(resolvedVcdLanguage ? { language: resolvedVcdLanguage } : {}),
                      deepgramKey,
                      googleKey: environment.GOOGLE_API_KEY || '',
                      chunk: splitSentencesForTTS,
                      trimSilence,
                    },
                    synthDeps,
                  );
                  const wav = decodeWav(spoken.wav);
                  sampleRate = wav.sampleRate;
                  speakers.push(spoken.provider === 'vcd' ? cacheVoiceKey : spoken.voiceKey);
                  // Studio voices have no speaking-rate setting here, so every sentence is re-paced to the film's rate.
                  chunks.push({
                    text: stripSpokenMarkup(sentence),
                    samples: timeStretch(wav.samples, narrationRate, wav.sampleRate),
                  });
                }
                return {
                  audio: { sampleRate, chunks },
                  voiceKey: studioLineCacheKey(speakers, isClonedVoice, narrationRate),
                };
              };
              const requestedLineKey = studioLineCacheKey([cacheVoiceKey], isClonedVoice, narrationRate);
              const lineResult = await synthesizeLines({ pkgDir, texts: narrationLinesToSpeak, voiceKey: requestedLineKey, synthesize: recordLine });
              lineSummary = { total: lineResult.lines.length, recorded: lineResult.recorded, reused: lineResult.reused };
              // Lines another voice spoke because the requested one failed, so the studio can say so.
              for (const line of lineResult.lines) {
                for (const voiceName of lineSpeakerKeys(line.voiceKey)) {
                  if (voiceName === cacheVoiceKey) continue;
                  const entry = otherVoices.find((v) => v.voice === voiceName);
                  if (entry) entry.lines += 1;
                  else otherVoices.push({ voice: voiceName, lines: 1 });
                }
              }

              const rate = lineResult.lines[0].audio.sampleRate;
              const segmentChunks = lineResult.lines.map((line) =>
                line.audio.chunks.map((chunk) => ({
                  text: chunk.text,
                  samples: resampleLinear(chunk.samples, line.audio.sampleRate, rate),
                })),
              );
              const { gapMs, chapterGapMs, chunkGapMs } = narrationGapsAt(narrationRate);
              const assembled = assembleSegments(segmentChunks, {
                ...DEFAULT_ASSEMBLE_OPTIONS,
                segmentGapMs: gapMs,
                chapterGapMs,
                chunkGapMs,
                sampleRate: rate,
              });
              const normalized = normalizePeak(assembled.samples);
              const stagedPath = path.join(pkgDir, 'voiceover.pending.wav');
              fs.writeFileSync(stagedPath, encodeWav(normalized, rate));
              // The same last step the production pipeline runs: cleanup, then the gap and pronunciation checks on the final audio, then publish.
              narrationChecks = await verifyAndPublishNarration({
                stagedPath,
                publishPath: publicPath,
                segments: assembled.segments,
                lexicon: DEFAULT_PRONUNCIATION_LEXICON,
                language: resolvedVcdLanguage,
              });
              console.log(`[TTS] voice cleanup: ${narrationChecks.cleanup.summary}`);
              console.log(`[TTS] flow check: ${narrationChecks.flowCheck.summary}`);
              console.log(`[TTS] pronunciation check (${narrationChecks.pronunciationCheck.status}): ${narrationChecks.pronunciationCheck.reason ?? narrationChecks.pronunciationCheck.method}`);
              for (const note of narrationLineNotes(narrationChecks.pronunciationCheck)) console.log(`[TTS] ${note}`);

              if (isClonedVoice) {
                // Write word timings, WebVTT captions, and narration metadata so the master clock,
                // captions, and end card stay in sync with Studio-recorded audio.
                const shotDurations = deriveShotDurations(assembled.segments, assembled.totalSec);
                assembledShotDurations = shotDurations;
                const { words: absoluteWords, segments } = narrationWordTimings(assembled.segments);
                const vttContent = buildCaptionsVtt(absoluteWords);
                fs.writeFileSync(path.join(pkgDir, 'captions.vtt'), vttContent, 'utf8');
                fs.writeFileSync(path.join(pkgDir, 'voiceover_words.json'), JSON.stringify({ words: absoluteWords }, null, 2), 'utf8');
                fs.writeFileSync(
                  path.join(pkgDir, 'narration.json'),
                  JSON.stringify(
                    {
                      segments,
                      shotDurations,
                      totalAudioDuration: assembled.totalSec,
                      voiceoverPath: publicPath,
                      captionsPath: path.join(pkgDir, 'captions.vtt'),
                      captionsVttContent: vttContent,
                      words: absoluteWords,
                      wordsPath: path.join(pkgDir, 'voiceover_words.json'),
                      // The voice that actually spoke (not the requested one) is the narrator of record.
                      ttsBackend: narratingVoiceKey(lineResult.lines, cacheVoiceKey),
                      voice: resolvedVcdVoiceId,
                      speed: null,
                      lines: { recorded: lineSummary.recorded, reused: lineSummary.reused },
                      ...narrationChecks,
                    },
                    null,
                    2,
                  ),
                  'utf8',
                );
              }

              generated = true;
              console.log(`[TTS] voiceover: ${lineSummary.recorded} line(s) recorded, ${lineSummary.reused} reused (${cleanText.length} chars)`);
            } catch (err) {
              if (err instanceof VcdUnavailableError || err instanceof AideosConfigError) vcdError = err;
              else if (err instanceof VoiceSynthesisError) synthesisError = err;
              else if (isNarrationDeliveryError(err)) narrationError = err;
              console.warn('[TTS] synthesis failed:', err instanceof VcdUnavailableError || err instanceof AideosConfigError || isNarrationDeliveryError(err) ? err.message : err);
            }

            if (generated) {
              if (script) writeScriptWithLog(pkgDir, plainTextToTaggedScript(script));

              // Measure exact audio duration via ffprobe; on failure keep the published audio and leave film.json untouched
              let probedDuration: number;
              try {
                probedDuration = probeDuration(publicPath);
              } catch (probeErr) {
                console.warn('[TTS] Could not measure the published voiceover duration:', probeErr);
                sendJson(res, 500, {
                  error: 'The voiceover was generated, but its duration could not be measured, so the film was not updated. Try again.',
                });
                return;
              }
              const measuredDuration = Number(probedDuration.toFixed(3));

              // Automatically scale film shot durations to match the newly synthesized audio (Axiom 2 / D4 Master Clock Invariant)
              let updatedFilm: Film | undefined = undefined;
              let updatedRev: string | undefined = undefined;
              let updatedShots: any[] | undefined = undefined;

              try {
                // The authoritative film.json, never the generated shadow (which can lag behind it).
                const stored = readStoredFilm(projectId);
                if (stored) {
                  const parsedFilm = stored.film;
                  const computedShots =
                    assembledShotDurations && parsedFilm.shots.length === assembledShotDurations.length
                      ? parsedFilm.shots.map((s: any, idx: number) => ({
                          ...s,
                          dur: Number(assembledShotDurations![idx].toFixed(3)),
                        }))
                      : (() => {
                          const currentTotal = parsedFilm.shots.reduce((sum: number, s: any) => sum + (s.dur || 0), 0);
                          const scale = currentTotal > 0 ? measuredDuration / currentTotal : 1.0;
                          return parsedFilm.shots.map((s: any) => ({
                            ...s,
                            dur: Number(((s.dur || 1) * scale).toFixed(2)),
                          }));
                        })();

                  const sumNew = computedShots.reduce((sum: number, s: any) => sum + s.dur, 0);
                  const diff = measuredDuration - sumNew;
                  if (Math.abs(diff) > 0.001 && computedShots.length > 0) {
                    computedShots[computedShots.length - 1].dur = Number((computedShots[computedShots.length - 1].dur + diff).toFixed(assembledShotDurations ? 3 : 2));
                  }

                  updatedShots = computedShots;
                  updatedFilm = {
                    ...parsedFilm,
                    shots: computedShots,
                    voiceover: {
                      src: `videos/${projectId}/${outFilename}`,
                      volume: 1,
                      speed: 1,
                      version: Date.now().toString(),
                      durationSec: measuredDuration,
                      voice,
                      ...(resolvedVcdLanguage ? { language: resolvedVcdLanguage } : {}),
                    },
                    audioClips: undefined,
                  } as Film;
                  // The studio adopts exactly the film written here at its revision, instead of saving it again on a stale one.
                  const written = writeFilm(projectId, updatedFilm, { owner: false, baseRev: stored.rev });
                  updatedFilm = written.film;
                  updatedRev = written.rev;
                }
              } catch (syncErr) {
                console.warn('[TTS] Automatic shot duration scaling error:', syncErr);
              }

              const taskOpts = {
                projectId,
                filmTitle: updatedFilm?.title || projectId,
                shotCount: updatedShots?.length || (updatedFilm?.shots?.length ?? 0),
                durationSec: measuredDuration,
                spokenWordCount: cleanText.split(/\s+/).filter(Boolean).length,
              };
              const agentPrompt = generateAgentPrompt(taskOpts);
              const taskDoc = generateDirectorTaskDocument(taskOpts);

              fs.writeFileSync(path.join(pkgDir, 'director_task.md'), taskDoc, 'utf8');
              fs.writeFileSync(path.resolve(__dirname, '../.aideos_task.md'), taskDoc, 'utf8');

              // Automatically prompt and dispatch to connected coding agent across channels
              const dispatch = await dispatchTask({
                eventType: "voiceover_ready",
                filmId: projectId,
                filmTitle: taskOpts.filmTitle,
                voiceoverFile: `videos/${projectId}/${outFilename}`,
                durationSec: measuredDuration,
                shotCount: taskOpts.shotCount,
              });

              sendJson(res, 200, {
                ok: true,
                filename: outFilename,
                audioSrc: `/videos/${projectId}/${outFilename}?t=${Date.now()}`,
                scriptFile: `videos/${projectId}/script.md`,
                spokenWordCount: taskOpts.spokenWordCount,
                estimatedDurationSec: Math.round(measuredDuration),
                actualDurationSec: measuredDuration,
                ...(isClonedVoice ? { voice, voiceKey: cacheVoiceKey } : {}),
                lines: lineSummary,
                ...narrationChecks,
                otherVoices,
                intakeNotices,
                shots: updatedShots,
                film: updatedFilm,
                ...(updatedRev ? { rev: updatedRev, order: traceBus.getFilmUpdateOrder(projectId) } : {}),
                agentPrompt,
                taskFile: `videos/${projectId}/director_task.md`,
                dispatch,
              });
            } else if (narrationError) {
              sendJson(res, 503, { error: narrationError.message, code: narrationError.name });
            } else if (vcdError) {
              sendJson(res, 503, {
                error: vcdError.message,
                ...(vcdError instanceof VcdUnavailableError ? { code: vcdError.code } : {}),
                attempts: [{ provider: 'vcd', reason: vcdError.message }],
              });
            } else {
              const vcdOnly = synthesisError?.attempts.length === 1 && synthesisError.attempts[0].provider === 'vcd';
              sendJson(res, 503, {
                error: vcdOnly ? synthesisError!.attempts[0].reason : 'Failed to synthesize voiceover audio.',
                detail: vcdOnly ? undefined : synthesisError?.message,
                attempts: synthesisError?.attempts,
              });
            }
          }).catch(err => sendJson(res, 500, { error: String(err) }));
          return;
        }

        // The channels the Start box offers when it asks what the owner wants.
        if (url === '/api/vision/channels' && req.method === 'GET') {
          sendJson(res, 200, { channels: listChannelProfiles().map(({ slug, displayName }) => ({ slug, displayName })) });
          return;
        }

        // Handle /api/projects/new (Create fresh video project and auto-compile film)
        if (url === '/api/projects/new' && req.method === 'POST') {
          void readBody(req).then((body: any) => {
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
            } = body || {};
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
            if (fs.existsSync(path.join(newPkgDir, 'film.json')) || fs.existsSync(path.join(newPkgDir, 'script.md'))) {
              sendJson(res, 409, { error: `A film named "${cleanId}" exists.` });
              return;
            }
            const storyScript = plainTextToTaggedScript(script, { speed: Number(voiceSpeed) > 0 ? Number(voiceSpeed) : DEFAULT_KOKORO_SPEED });

            // The first film: compiled from the story, or one title shot when the story is under the minimum film length (backend/newProjectFilm.ts).
            const newFilm: Film = {
              ...buildNewProjectFilm({ id: cleanId, title: title.trim(), accent, theme: filmTheme, storyScript, autoCompile: Boolean(autoCompile) }),
              production: settleFilm(answers, undefined).controls,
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
          return;
        }

        // Handle /api/active-film (Get or Set the active film ID)
        if (url === '/api/active-film') {
          const activeFilmFile = path.resolve(__dirname, '../src/dl/activeFilm.ts');
          if (req.method === 'GET') {
            let activeId = 'kvcache';
            if (fs.existsSync(activeFilmFile)) {
              const content = fs.readFileSync(activeFilmFile, 'utf8');
              const match = content.match(/from\s+["']\.\/films\/([a-zA-Z0-9_-]+)["']/);
              if (match) activeId = match[1];
            }
            sendJson(res, 200, { ok: true, activeId });
            return;
          }
          if (req.method === 'POST') {
            void readBody(req).then((body: any) => {
              const { id } = body || {};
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
            return;
          }
        }

        // Previews use the same verified shared cache as the render, never the remote source URL.
        const audioPreviewRoute = url.match(/^\/api\/audio-library\/([A-Za-z0-9._-]+)\/preview$/);
        if (audioPreviewRoute) {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST to prepare a track preview.' });
          void (async () => {
            const item = loadAudioLibrary().items.find((candidate) => candidate.id === audioPreviewRoute[1]);
            if (!item || item.licence.attribution !== null) return sendJson(res, 400, { error: 'Choose a no-credit library item.' });
            await fetchAudioItem(item);
            const result = verifyAudioItem(item);
            if (result.status !== 'valid') return sendJson(res, 400, { error: result.message });
            sendJson(res, 200, { src: `/videos/.audio-library/${getAudioItemFilename(item)}` });
          })().catch((error: unknown) => sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }));
          return;
        }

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
            const posted = body?.film ? filmSchema.safeParse(body.film) : null;
            const file = path.join(videosDir, filmId, 'film.json');
            const film = posted?.success ? posted.data : fs.existsSync(file) ? filmSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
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
          // Dispatch accepts an editor draft or a personal package only.
          const loadDispatchFilm = (posted: unknown): Film | null => {
            const parsed = posted ? filmSchema.safeParse(posted) : null;
            if (parsed?.success) return parsed.data;
            const file = path.join(videosDir, filmId, 'film.json');
            return fs.existsSync(file) ? filmSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
          };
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
              const film = loadDispatchFilm(body?.film);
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

        if (url !== '/api/films' && !url.startsWith('/api/films/')) return next();

        if (url === '/api/films' && req.method === 'GET') {
          const set = new Set<string>();
          if (fs.existsSync(filmsDir)) {
            fs.readdirSync(filmsDir)
              .filter(f => f.endsWith('.ts') && f !== 'index.ts')
              .forEach(f => set.add(f.replace(/\.ts$/, '')));
          }
          for (const slug of listVideoPackages()) {
            if (fs.existsSync(path.join(resolvePackageDir(slug), 'film.json'))) set.add(slug);
          }
          sendJson(res, 200, Array.from(set).sort());
          return;
        }

        const id = url.slice('/api/films/'.length);
        if (!id) {
          sendJson(res, 400, { error: 'Film ID is required.' });
          return;
        }
        if (!FILM_ID.test(id)) {
          sendJson(res, 400, { error: `"${id}" is not a film id (lowercase letters, digits and dashes)` });
          return;
        }

        // Support GET /api/films/:id to fetch any film definition dynamically
        if (req.method === 'GET') {
          let stored: ReturnType<typeof readStoredFilm>;
          try {
            stored = readStoredFilm(id);
          } catch (error) {
            sendFilmReadError(res, error);
            return;
          }
          if (!stored) {
            sendJson(res, 404, { error: `Film "${id}" not found` });
            return;
          }
          sendJson(res, 200, { ok: true, film: stored.film, rev: stored.rev, order: traceBus.getFilmUpdateOrder(id) });
          return;
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { error: `${req.method} ${url} is not allowed` });
          return;
        }

        // The film is parsed here rather than trusted: the editor is the only
        // writer of src/dl/films, so anything that reaches disk has to be
        // something `npm run validate` and the render would accept.
        void readBody(req)
          .then(body => {
            const raw = body as any;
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
            if (parsed.data.cinema?.manifest) {
              try {
                sharedCinemaPreviewEngine().saveManifest(id, 'long', parsed.data.cinema.manifest);
              } catch (syncErr) {
                console.warn(`[Cinema] Could not sync cinema/manifest.json for ${id}:`, syncErr);
              }
            }
            if (parsed.data.cinema?.reelManifest) {
              try {
                sharedCinemaPreviewEngine().saveManifest(id, 'reel', parsed.data.cinema.reelManifest);
              } catch (syncErr) {
                console.warn(`[Cinema] Could not sync reel/cinema/manifest.json for ${id}:`, syncErr);
              }
            }

            setActiveFilm(id);

            // The film as written (caption placement carried, soundtrack prepared), so the studio holds exactly the bytes `rev` names.
            sendJson(res, 200, { ok: true, file: path.relative(path.resolve(__dirname, '..'), file), film: written, rev, order: traceBus.getFilmUpdateOrder(id) });
          })
          .catch((e: unknown) => {
            if (e instanceof StaleFilmError) sendStaleFilm(res, id);
            else sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
          });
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
  plugins: [react(), filmApiPlugin(), audioLibraryOverridePlugin(), publicDirWithoutVideosPlugin()],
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
