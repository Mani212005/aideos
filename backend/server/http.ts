/**
 * File Description: The HTTP helpers every Studio server route shares: JSON replies, the capped JSON body reader, file streaming with byte ranges, and the replies for a stale or unreadable film.
 * Inputs and outputs: Node HTTP requests and responses, film ids and file paths -> JSON replies, parsed request bodies and streamed files.
 * Used by: backend/server/studioServer.ts and the route files in backend/server/routes/.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream";
import { traceBus } from "../agentBridge/index";
import { CorruptFilmError, readPackageRevision, StaleFilmError } from "../pipeline/filmStore";
import { applyStudioCorsHeaders, resolveResourcePolicy } from "../studioApiGuard";
import { bodyLimitFor, readJsonBody } from "../studioRequest";

/** What a route file borrows from the Studio server: the body reader, the JSON reply and the check that a request comes from this machine. */
export interface StudioRouteDeps {
  readBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  isLocal: (req: IncomingMessage) => boolean;
}

// Refuses a write that was based on an older film, with the film now on disk, so the caller can keep both versions.
export function sendStaleFilm(res: ServerResponse, id: string, message = 'conflict'): void {
  const stored = readPackageRevision(id);
  if (!stored) message = new StaleFilmError(id, "missing").message;
  sendJson(res, 409, { error: message, code: 'stale_revision', rev: stored?.rev ?? null, order: traceBus.getFilmUpdateOrder(id), film: stored?.film ?? null });
}

// Sends a film-store read failure: a corrupt film.json gets its own code so the studio can say what to repair.
export function sendFilmReadError(res: ServerResponse, error: unknown): void {
  if (error instanceof CorruptFilmError) {
    sendJson(res, 500, { error: error.message, code: 'corrupt_film' });
    return;
  }
  sendJson(res, 500, { error: `Could not read the film: ${error instanceof Error ? error.message : String(error)}` });
}

export const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
};

/** Reads the request's JSON body, refusing more than the route's byte cap (see backend/studioRequest.ts). */
export const readBody = (req: IncomingMessage) => readJsonBody(req, bodyLimitFor(req.url));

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
  '.webp': 'image/webp',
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
export function serveFileWithRange(req: IncomingMessage, res: ServerResponse, filePath: string) {
  const stat = fs.statSync(filePath);
  const contentType = ASSET_MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;

  const allowedOrigin = applyStudioCorsHeaders(req, res, {
    methods: 'GET, HEAD, OPTIONS',
    headers: 'Range, Accept-Ranges, Content-Type',
    exposeHeaders: 'Content-Range, Accept-Ranges, Content-Length',
  });
  res.setHeader('Cross-Origin-Resource-Policy', resolveResourcePolicy(req, allowedOrigin));

  if (range) {
    const match = /bytes=(-?\d*)-(\d*)/.exec(range);
    let start = 0;
    let end = stat.size - 1;

    if (match) {
      if (match[1].startsWith('-')) {
        const suffix = parseInt(match[1].slice(1), 10);
        start = Math.max(0, stat.size - suffix);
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
