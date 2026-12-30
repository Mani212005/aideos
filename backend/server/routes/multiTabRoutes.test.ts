/**
 * File Description: Unit tests proving per-film Studio routes (/api/caption-placement/check, /api/export/current, /api/export) stay scoped to each tab's explicit filmId instead of reading or leaking a single global active film or export job across open tabs.
 * Inputs and outputs: isolated temp AIDEOS_VIDEOS_DIR, real HTTP server wrapping handleCaptionCheckRoute and handleExportRoute -> HTTP status and JSON payload assertions.
 * Used by: npm test, bun run ci unit.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseFilm, type Film } from "../../../src/dl/schema";
import { environment } from "../../env";
import type { ExportJobSnapshot } from "../../exportJobTypes";
import type { createExportJobs } from "../../exportJobs";
import { setActiveFilm } from "../../pipeline/filmStore";
import { handleCaptionCheckRoute } from "./design";
import { handleExportRoute } from "./export";

// Isolates AIDEOS_VIDEOS_DIR to a fresh temp directory for one test.
function withTempVideos(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-multitab-routes-"));
  const prev = environment.AIDEOS_VIDEOS_DIR;
  environment.AIDEOS_VIDEOS_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete environment.AIDEOS_VIDEOS_DIR;
    else environment.AIDEOS_VIDEOS_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

// Writes one minimal valid film package into the isolated temp videos folder and returns its parsed Film.
function seedFilm(videosDir: string, id: string, title: string): Film {
  const film = parseFilm({
    schemaVersion: "1.0.0",
    id,
    title,
    fps: 30,
    chapters: ["Start"],
    canvas: {
      nodes: [
        { id: "n1", label: "Start", x: 100, y: 100, w: 240, h: 120 },
        { id: "n2", label: "End", x: 420, y: 100, w: 240, h: 120 },
      ],
      edges: [{ from: "n1", to: "n2" }],
    },
    shots: [
      {
        id: "beat-01",
        ch: "Start",
        dur: 10,
        stage: "frame",
        look: "n1",
        move: "cut",
        blocks: [{ c: "TextReveal", text: title, size: "headline" }],
      },
    ],
  });
  const dir = path.join(videosDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify(film, null, 2), "utf8");
  return film;
}

// Starts a tiny ephemeral HTTP server forwarding requests to the given Studio route handler.
async function startRouteServer(
  t: test.TestContext,
  handler: (req: http.IncomingMessage, res: http.ServerResponse, url: string) => boolean,
): Promise<string> {
  const server = http.createServer((req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    if (!handler(req, res, url)) {
      res.statusCode = 404;
      res.end("not handled");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

test("POST /api/caption-placement/check checks the tab's requested filmId even when another film is active", async (t) => {
  const videosDir = withTempVideos(t);
  const filmA = seedFilm(videosDir, "film-a", "Film A");
  const filmB = seedFilm(videosDir, "film-b", "Film B");
  // Simulate Tab 2 having opened/saved film-b last so the global active film points to film-b.
  setActiveFilm("film-b");

  const baseUrl = await startRouteServer(t, handleCaptionCheckRoute);

  // Tab 1 checks film-a with explicit filmId query param while global active film is film-b -> must succeed (200, never 409).
  const okWithFilmId = await fetch(`${baseUrl}/api/caption-placement/check?filmId=film-a`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film: filmA, previewFilm: filmA, format: "long", shotId: "beat-01", frame: 0 }),
  });
  assert.equal(okWithFilmId.status, 200);
  const okBody = (await okWithFilmId.json()) as { findings?: unknown[] };
  assert.ok(Array.isArray(okBody.findings));

  // Backwards-compatible payload without query filmId uses film.id instead of global active film.
  const okImplicit = await fetch(`${baseUrl}/api/caption-placement/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film: filmA, previewFilm: filmA, format: "long", shotId: "beat-01", frame: 0 }),
  });
  assert.equal(okImplicit.status, 200);

  // Invalid filmId query param is refused with 400.
  const badFilmId = await fetch(`${baseUrl}/api/caption-placement/check?filmId=../bad`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film: filmA, previewFilm: filmA, format: "long", shotId: "beat-01", frame: 0 }),
  });
  assert.equal(badFilmId.status, 400);

  // Mismatched filmId vs film/previewFilm is refused with 409.
  const mismatch = await fetch(`${baseUrl}/api/caption-placement/check?filmId=film-b`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film: filmA, previewFilm: filmA, format: "long", shotId: "beat-01", frame: 0 }),
  });
  assert.equal(mismatch.status, 409);

  const previewMismatch = await fetch(`${baseUrl}/api/caption-placement/check?filmId=film-a`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film: filmA, previewFilm: filmB, format: "long", shotId: "beat-01", frame: 0 }),
  });
  assert.equal(previewMismatch.status, 409);

  // Nonexistent film on disk returns 404.
  const missingFilm = { ...filmA, id: "no-such-film" };
  const missing = await fetch(`${baseUrl}/api/caption-placement/check?filmId=no-such-film`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film: missingFilm, previewFilm: missingFilm, format: "long", shotId: "beat-01", frame: 0 }),
  });
  assert.equal(missing.status, 404);
});

test("GET /api/export/current and POST /api/export keep another film's active export isolated per filmId", async (t) => {
  const videosDir = withTempVideos(t);
  const filmA = seedFilm(videosDir, "film-a", "Film A");
  const filmB = seedFilm(videosDir, "film-b", "Film B");

  const runningFilmAJob: ExportJobSnapshot = {
    id: "exp-film-a-1",
    filmId: "film-a",
    format: "long",
    filmTitle: "Film A",
    fps: 30,
    durationInFrames: 90,
    status: "rendering",
    progress: 0.4,
    renderedFrames: 36,
    totalFrames: 90,
    filename: "long.mp4",
    startedAt: Date.now(),
  };

  const fakeJobs = {
    start: () => ({ busy: true, job: { ...runningFilmAJob } }),
    current: () => ({ ...runningFilmAJob }),
    get: (id: string) => (id === runningFilmAJob.id ? { ...runningFilmAJob } : undefined),
    cancel: async () => undefined,
    killAll: () => {},
  } as unknown as ReturnType<typeof createExportJobs>;

  const baseUrl = await startRouteServer(t, (req, res, url) => handleExportRoute(req, res, url, fakeJobs));

  // Tab 2 (film-b) asking for its current export must receive null, never film-a's job.
  const currentForB = await fetch(`${baseUrl}/api/export/current?filmId=film-b`);
  assert.equal(currentForB.status, 200);
  assert.deepEqual(await currentForB.json(), { job: null });

  // Tab 1 (film-a) reloading and asking for its current export receives film-a's running job.
  const currentForA = await fetch(`${baseUrl}/api/export/current?filmId=film-a`);
  assert.equal(currentForA.status, 200);
  const bodyForA = (await currentForA.json()) as { job: ExportJobSnapshot | null };
  assert.equal(bodyForA.job?.id, runningFilmAJob.id);
  assert.equal(bodyForA.job?.filmId, "film-a");

  // Invalid filmId query param is rejected with 400.
  const invalidCurrent = await fetch(`${baseUrl}/api/export/current?filmId=../bad`);
  assert.equal(invalidCurrent.status, 400);

  // Starting an export for film-b while film-a is exporting returns 409 naming Film A and job: null (never film-a's job).
  const startB = await fetch(`${baseUrl}/api/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film: filmB, format: "long" }),
  });
  assert.equal(startB.status, 409);
  const startBBody = (await startB.json()) as { error: string; job: ExportJobSnapshot | null };
  assert.match(startBBody.error, /Film A/);
  assert.equal(startBBody.job, null);

  // Starting an export for film-a again while film-a is already exporting returns 409 with film-a's own job.
  const startA = await fetch(`${baseUrl}/api/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film: filmA, format: "long" }),
  });
  assert.equal(startA.status, 409);
  const startABody = (await startA.json()) as { error: string; job: ExportJobSnapshot | null };
  assert.equal(startABody.job?.id, runningFilmAJob.id);
  assert.equal(startABody.job?.filmId, "film-a");
});
