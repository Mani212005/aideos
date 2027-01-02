/**
 * File Description: The Studio's media routes: example artwork under /examples/, package files under /videos/, retimed audio under /.tmp_audio/, waveform peaks, the public/media list and upload, and the audio library preview.
 * Inputs and outputs: Incoming HTTP requests -> streamed files with byte ranges, JSON replies, or false when the request is not one of these (or is a /videos/ or /.tmp_audio/ file that does not exist, which goes on to the next handler).
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { resolveAudioSourcePath } from "../../audioRetime";
import { fetchAudioItem, getAudioItemFilename, loadAudioLibrary, verifyAudioItem } from "../../audioLibrary/library";
import { probeDuration } from "../../media/probe";
import { storeUploadedMedia } from "../../media/uploadStore";
import { REPO_ROOT } from "../../paths";
import { execFileSyncBounded, isProcTimeout } from "../../proc";
import { resolveInside, safeDecodeURIComponent } from "../../studioRequest";
import { extractAudioPeaksAsync } from "../../timeline/waveform";
import { AUDIO_LIBRARY_CACHE_DIR_NAME, getExamplesDir, getVideosDir } from "../../videoPackageLoader";
import { readBody, sendJson, serveFileWithRange } from "../http";

// What a file in public/media is, by its ending: the media list and the upload name it the same way.
function mediaTypeOf(filename: string): 'video' | 'audio' | 'image' {
  const ext = path.extname(filename).toLowerCase();
  return ['.mp4', '.mov', '.webm'].includes(ext) ? 'video' : ['.mp3', '.wav', '.aac'].includes(ext) ? 'audio' : 'image';
}

/** Answers one media request and returns true, or returns false when the request is for another handler. */
export function handleMediaRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // The folders are read on each request, after the Studio has loaded .env.
  const videosDir = getVideosDir();
  const examplesDir = getExamplesDir();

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
    return true;
  }

  // Serve self-contained video package assets (footage, voiceover, script) directly
  // from videos/<slug>/ on disk. staticFile('videos/<slug>/...') resolves to this
  // same URL path under Vite's publicDir, but Vite's own static middleware won't
  // follow the public/videos symlink, so it's served explicitly here instead.
  if (url.startsWith('/videos/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const rel = safeDecodeURIComponent(url.slice('/videos/'.length));
    const segments = rel === null ? [] : rel.split('/');
    const isAudioCacheFile =
      segments.length === 2 &&
      segments[0] === AUDIO_LIBRARY_CACHE_DIR_NAME &&
      /^[A-Za-z0-9][A-Za-z0-9._-]*\.(mp3|wav|ogg|m4a|aac)$/i.test(segments[1]);
    // Never serve dot-prefixed folders or files (such as .deleted/, .hidden-examples.json, .active-film),
    // except verified audio files in the shared .audio-library cache used by soundtrack previews.
    // Only the local posting routes may serve drafts or prepared files, after checking the revision.
    if (
      rel === null ||
      (!isAudioCacheFile && segments.some((seg) => seg.startsWith('.') || /^(posts\.json|post-packages)$/i.test(seg)))
    ) {
      res.writeHead(404).end();
      return true;
    }
    const filePath = resolveInside(videosDir, rel);
    if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      serveFileWithRange(req, res, filePath);
      return true;
    }
    const exampleFile = resolveInside(examplesDir, rel);
    if (exampleFile && fs.existsSync(exampleFile) && fs.statSync(exampleFile).isFile()) {
      serveFileWithRange(req, res, exampleFile);
      return true;
    }
    const m = rel.match(/^([^/]+)\/footage\/([^/]+)$/);
    if (m && !rel.includes('..')) {
      const legacyPath = path.resolve(REPO_ROOT, 'public/footage', `${m[1]}_${m[2]}`);
      if (fs.existsSync(legacyPath) && fs.statSync(legacyPath).isFile()) {
        serveFileWithRange(req, res, legacyPath);
        return true;
      }
    }
  }

  // Serve cached pitch-corrected retimed audio directly from .tmp_audio/
  if (url.startsWith('/.tmp_audio/') && req.method === 'GET') {
    const rel = safeDecodeURIComponent(url.slice('/.tmp_audio/'.length));
    const filePath = rel === null ? null : resolveInside(path.resolve(REPO_ROOT, '.tmp_audio'), rel);
    if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      serveFileWithRange(req, res, filePath);
      return true;
    }
  }

  // Handle /api/audio/peaks (Compute or fetch amplitude envelope peaks for timeline waveforms without blocking the server)
  if (url.startsWith('/api/audio/peaks') && req.method === 'GET') {
    const parsedUrl = new URL(req.url ?? '', 'http://localhost');
    const src = parsedUrl.searchParams.get('src');
    const points = parseInt(parsedUrl.searchParams.get('points') || '100', 10);
    if (!src) {
      sendJson(res, 400, { error: 'src parameter is required' });
      return true;
    }
    const peakCount = Math.max(10, Math.min(5000, Number.isFinite(points) ? points : 100));
    void (async () => {
      try {
        sendJson(res, 200, await extractAudioPeaksAsync(resolveAudioSourcePath(src), peakCount));
      } catch (err) {
        console.error('[audio/peaks] Error extracting audio peaks:', err);
        sendJson(res, 500, { error: (err as Error | null)?.message || 'Failed to extract audio peaks' });
      }
    })();
    return true;
  }

  // Handle /api/media/list (List all uploaded / available media assets)
  if (url === '/api/media/list' && req.method === 'GET') {
    const mediaDir = path.resolve(REPO_ROOT, 'public/media');
    if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });
    const files = fs.readdirSync(mediaDir);
    const assets = files.map((f) => {
      const type = mediaTypeOf(f);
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
    return true;
  }

  // Handle /api/media/upload (Upload external video/audio/image footage)
  if (url === '/api/media/upload' && req.method === 'POST') {
    void readBody(req).then(async (body) => {
      const { filename, base64Data } = (body as { filename?: string; base64Data?: string } | null) || {};
      if (!filename || !base64Data) {
        sendJson(res, 400, { error: 'filename and base64Data are required' });
        return;
      }
      const mediaDir = path.resolve(REPO_ROOT, 'public/media');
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
      const isVideo = mediaTypeOf(storedName) === 'video';
      const isAudio = mediaTypeOf(storedName) === 'audio';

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
    return true;
  }

  // Previews use the same verified shared cache as the render, never the remote source URL.
  const audioPreviewRoute = url.match(/^\/api\/audio-library\/([A-Za-z0-9._-]+)\/preview$/);
  if (audioPreviewRoute) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Use POST to prepare a track preview.' });
      return true;
    }
    void (async () => {
      const item = loadAudioLibrary().items.find((candidate) => candidate.id === audioPreviewRoute[1]);
      if (!item || item.licence.attribution !== null) return sendJson(res, 400, { error: 'Choose a no-credit library item.' });
      await fetchAudioItem(item);
      const result = verifyAudioItem(item);
      if (result.status !== 'valid') return sendJson(res, 400, { error: result.message });
      sendJson(res, 200, { src: `/videos/.audio-library/${getAudioItemFilename(item)}` });
    })().catch((error: unknown) => sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  return false;
}
