/**
 * File Description: The Studio's Test Swim HTTP and SSE routes: read snapshot, start a run, stop a run, stream live milestones over Server-Sent Events, and serve the 24-still contact sheet or failed evidence stills safely.
 * Inputs and outputs: incoming HTTP requests under /api/test-swim/:id -> JSON snapshots, SSE streams, or still images, or false when the request is not a Test Swim route.
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { EVIDENCE_DIR, SHEET } from "../../filmCheck/lines";
import { studioCheckDir } from "../../filmCheck/studioCheck";
import { testSwimRunner, type TestSwimRunner } from "../../filmCheck/testSwimRunner";
import type { TestSwimFormat } from "../../filmCheck/testSwimTypes";
import { SAFE_ID } from "../../studioRequest";
import { readBody, sendJson } from "../http";

const SAFE_STILL_FILE = /^[a-zA-Z0-9._-]+\.(?:jpg|jpeg|png)$/;
const HEARTBEAT_MS = 15_000;

function parseFormat(raw: unknown): TestSwimFormat {
  return raw === "reel" ? "reel" : "long";
}

function queryFormat(reqUrl: string | undefined): TestSwimFormat {
  try {
    return parseFormat(new URL(reqUrl ?? "", "http://localhost").searchParams.get("format"));
  } catch {
    return "long";
  }
}

/** Answers a /api/test-swim/:id request and returns true, or false when the request is for another handler. */
export function handleTestSwimRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  runner: TestSwimRunner = testSwimRunner(),
): boolean {
  const match = /^\/api\/test-swim\/([a-z0-9-]+)(?:\/(stop|stream|still))?$/.exec(url);
  if (!match) return false;

  const filmId = match[1];
  const sub = match[2];
  if (!SAFE_ID.test(filmId)) {
    sendJson(res, 400, { error: "Invalid film id" });
    return true;
  }

  // GET /api/test-swim/:id?format=long|reel -> current snapshot (survives reload)
  if (!sub && req.method === "GET") {
    const format = queryFormat(req.url);
    sendJson(res, 200, runner.getSnapshot(filmId, format));
    return true;
  }

  // POST /api/test-swim/:id -> start a real Test Swim run
  if (!sub && req.method === "POST") {
    void readBody(req)
      .then((body) => {
        const format = parseFormat((body as { format?: unknown } | null)?.format);
        const { busy, snapshot } = runner.start(filmId, format);
        sendJson(res, busy ? 409 : 202, busy ? { error: "Another test swim is already running.", snapshot } : { snapshot });
      })
      .catch((err) => {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  // POST /api/test-swim/:id/stop -> cleanly stop the active run
  if (sub === "stop" && req.method === "POST") {
    void readBody(req)
      .then((body) => {
        const format = parseFormat((body as { format?: unknown } | null)?.format);
        sendJson(res, 200, { snapshot: runner.stop(filmId, format) });
      })
      .catch((err) => {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  // GET /api/test-swim/:id/stream?format=long|reel -> live SSE snapshot stream
  if (sub === "stream" && req.method === "GET") {
    const format = queryFormat(req.url);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });

    const write = (chunk: string): void => {
      if (res.destroyed || res.writableEnded) return;
      try {
        res.write(chunk);
      } catch {
        res.destroy();
      }
    };

    const sendSnapshot = (snap: unknown): void => {
      write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`);
    };

    sendSnapshot(runner.getSnapshot(filmId, format));
    const unsubscribe = runner.subscribe(filmId, format, sendSnapshot);
    const heartbeat = setInterval(() => write(": heartbeat\n\n"), HEARTBEAT_MS);

    res.once("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    return true;
  }

  // GET /api/test-swim/:id/still?format=long|reel&file=stills.jpg|ev-1-...jpg -> serve real still image
  if (sub === "still" && req.method === "GET") {
    const params = new URL(req.url ?? "", "http://localhost").searchParams;
    const format = parseFormat(params.get("format"));
    const file = params.get("file") ?? "";
    if (!SAFE_STILL_FILE.test(file)) {
      sendJson(res, 400, { error: "Invalid still filename" });
      return true;
    }
    const baseDir = studioCheckDir(filmId, format);
    const target = file === SHEET ? path.join(baseDir, SHEET) : path.join(baseDir, EVIDENCE_DIR, file);
    const resolved = path.resolve(target);
    if (!resolved.startsWith(path.resolve(baseDir) + path.sep) || !fs.existsSync(resolved)) {
      sendJson(res, 404, { error: "Still not found" });
      return true;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": ext === ".png" ? "image/png" : "image/jpeg",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(resolved).pipe(res);
    return true;
  }

  sendJson(res, 405, { error: `Method ${req.method} not allowed on ${url}` });
  return true;
}
