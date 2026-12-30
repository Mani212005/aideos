/**
 * File Description: Unit, HTTP route, busy-guard and MCP tests for safe film deletion, Undo restoration, hidden built-in examples and agent deletion requests.
 * Inputs and outputs: isolated temporary AIDEOS_VIDEOS_DIR, synthetic HTTP requests, busy probes and in-memory MCP client -> assertions on disk state, responses and error refusals.
 * Used by: npm test, bun run ci unit.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { environment } from "../env";
import { createMcpServer } from "../mcp/server";
import { readActiveFilmId, readActiveFilmSource, readFilm, setActiveFilm, hasFilm } from "./filmStore";
import {
  confirmFilmDeletionRequest,
  deleteFilm,
  dismissFilmDeletionRequest,
  FilmDeleteRefusalError,
  listDeletedFilms,
  listFilmDeletionRequests,
  listHiddenExamples,
  proposeFilmDeletion,
  restoreDeletedFilm,
  restoreFilmBySlug,
} from "./filmTrash";
import { filmBusyReason } from "../server/filmActivity";
import { handleMediaRoute } from "../server/routes/media";
import { handleFilmsRoute } from "../server/routes/projects";
import { sendJson } from "../server/http";
import { guardStudioApiRequest } from "../studioApiGuard";
import {
  getDeletedFilmsDir,
  getExamplesDir,
  listVideoPackages,
} from "../videoPackageLoader";

// Creates a minimal valid film.json inside the isolated temp videos dir.
function seedFilm(videosDir: string, slug: string, title: string, extraFiles: Record<string, string> = {}): string {
  const dir = path.join(videosDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  const film = {
    schemaVersion: "1.0.0",
    id: slug,
    title,
    fps: 30,
    chapters: ["Start"],
    canvas: {
      nodes: [
        { id: "n1", label: "Start", x: 100, y: 100, w: 240, h: 120 },
      ],
      edges: [],
    },
    shots: [
      {
        id: "beat-01",
        ch: "Start",
        dur: 3,
        stage: "frame",
        look: "n1",
        move: "cut",
        blocks: [{ c: "TextReveal", text: title, size: "headline" }],
      },
    ],
  };
  fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify(film, null, 2), "utf8");
  for (const [rel, content] of Object.entries(extraFiles)) {
    const filePath = path.join(dir, rel);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, "utf8");
  }
  return dir;
}

// Isolates AIDEOS_VIDEOS_DIR to a fresh temp directory for one test.
function withTempVideos(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-trash-test-"));
  const prev = environment.AIDEOS_VIDEOS_DIR;
  environment.AIDEOS_VIDEOS_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete environment.AIDEOS_VIDEOS_DIR;
    else environment.AIDEOS_VIDEOS_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("deleteFilm moves a personal film folder atomically to .deleted and Undo restores every file", (t) => {
  const videosDir = withTempVideos(t);
  seedFilm(videosDir, "demo-ocean", "Ocean Currents", {
    "voiceover.wav": "RIFF-fake-recording-bytes",
    "voice-booth/takes/take-1/raw.wav": "irreplaceable-take",
  });
  setActiveFilm("demo-ocean");

  const receipt = deleteFilm("demo-ocean");
  assert.equal(receipt.id, "demo-ocean");
  assert.equal(receipt.title, "Ocean Currents");
  assert.equal(receipt.kind, "personal");
  assert.ok(receipt.trashName && receipt.trashPath);
  assert.equal(fs.existsSync(path.join(videosDir, "demo-ocean")), false);
  assert.equal(fs.existsSync(path.join(receipt.trashPath, "voiceover.wav")), true);
  assert.equal(fs.readFileSync(path.join(receipt.trashPath, "voice-booth/takes/take-1/raw.wav"), "utf8"), "irreplaceable-take");
  assert.equal(hasFilm("demo-ocean"), false);
  assert.equal(readFilm("demo-ocean"), null);
  assert.equal(listVideoPackages().includes("demo-ocean"), false);
  assert.equal(listVideoPackages().includes(".deleted"), false);
  assert.equal(readActiveFilmSource(), "");
  assert.equal(listDeletedFilms().length, 1);

  const restored = restoreDeletedFilm("demo-ocean", receipt.restore);
  assert.equal(restored.id, "demo-ocean");
  assert.equal(restored.title, "Ocean Currents");
  assert.equal(hasFilm("demo-ocean"), true);
  assert.equal(fs.readFileSync(path.join(videosDir, "demo-ocean/voice-booth/takes/take-1/raw.wav"), "utf8"), "irreplaceable-take");
  assert.equal(readActiveFilmSource(), "demo-ocean");
  assert.equal(listDeletedFilms().length, 0);
});

test("two deleted films with the same slug both survive inside .deleted", (t) => {
  const videosDir = withTempVideos(t);
  seedFilm(videosDir, "same-name", "First Cut", { "notes.txt": "first" });
  const first = deleteFilm("same-name");

  seedFilm(videosDir, "same-name", "Second Cut", { "notes.txt": "second" });
  const second = deleteFilm("same-name");

  assert.notEqual(first.trashName, second.trashName);
  assert.equal(fs.readFileSync(path.join(first.trashPath!, "notes.txt"), "utf8"), "first");
  assert.equal(fs.readFileSync(path.join(second.trashPath!, "notes.txt"), "utf8"), "second");
  assert.equal(listDeletedFilms().filter((entry) => entry.slug === "same-name").length, 2);

  // Restoring the specific earlier entry brings back the first cut while keeping the second safe in .deleted.
  restoreFilmBySlug("same-name", first.trashName!);
  assert.equal(fs.readFileSync(path.join(videosDir, "same-name/notes.txt"), "utf8"), "first");
  assert.equal(fs.existsSync(second.trashPath!), true);
});

test("deleting built-in examples hides them per videos folder without touching examples/ and Undo brings them back", (t) => {
  withTempVideos(t);
  assert.ok(listVideoPackages().includes("hello-scene"));
  assert.ok(listVideoPackages().includes("diagram-parts"));

  const r1 = deleteFilm("hello-scene");
  assert.equal(r1.kind, "example");
  assert.equal(r1.trashName, null);
  assert.equal(r1.restore.unhideExample, true);
  assert.equal(listVideoPackages().includes("hello-scene"), false);
  assert.equal(hasFilm("hello-scene"), false);
  assert.equal(readFilm("hello-scene"), null);
  assert.equal(fs.existsSync(path.join(getExamplesDir(), "hello-scene/film.json")), true, "repo example must stay intact");
  assert.deepEqual(listHiddenExamples(), ["hello-scene"]);

  const r2 = deleteFilm("diagram-parts");
  assert.equal(listVideoPackages().includes("diagram-parts"), false);
  assert.equal(readActiveFilmId(), null, "deleting all films leaves no active film");

  restoreDeletedFilm("hello-scene", r1.restore);
  assert.equal(listVideoPackages().includes("hello-scene"), true);
  assert.equal(hasFilm("hello-scene"), true);
  assert.deepEqual(listHiddenExamples(), ["diagram-parts"]);

  restoreDeletedFilm("diagram-parts", r2.restore);
  assert.equal(listVideoPackages().includes("diagram-parts"), true);
  assert.deepEqual(listHiddenExamples(), []);
});

test("edge cases: double delete, missing/corrupt film.json, odd characters and path traversal", (t) => {
  const videosDir = withTempVideos(t);

  // Double delete: first succeeds, second returns 404 cleanly.
  seedFilm(videosDir, "double-tap", "Double Tap");
  deleteFilm("double-tap");
  assert.throws(
    () => deleteFilm("double-tap"),
    (err: unknown) => err instanceof FilmDeleteRefusalError && err.status === 404 && err.code === "not_found",
  );

  // Folder without film.json still moves safely to .deleted and restores cleanly.
  const noJsonDir = path.join(videosDir, "no-manifest");
  fs.mkdirSync(noJsonDir, { recursive: true });
  fs.writeFileSync(path.join(noJsonDir, "recording.wav"), "precious", "utf8");
  const movedNoJson = deleteFilm("no-manifest");
  assert.equal(movedNoJson.title, "no-manifest");
  assert.equal(fs.existsSync(noJsonDir), false);
  assert.equal(fs.readFileSync(path.join(movedNoJson.trashPath!, "recording.wav"), "utf8"), "precious");
  restoreDeletedFilm("no-manifest", movedNoJson.restore);
  assert.equal(fs.readFileSync(path.join(noJsonDir, "recording.wav"), "utf8"), "precious");

  // Folder with corrupt film.json can still be deleted cleanly.
  const corruptDir = path.join(videosDir, "broken-json");
  fs.mkdirSync(corruptDir, { recursive: true });
  fs.writeFileSync(path.join(corruptDir, "film.json"), "{not-json", "utf8");
  const movedCorrupt = deleteFilm("broken-json");
  assert.equal(movedCorrupt.title, "broken-json");
  assert.equal(fs.existsSync(corruptDir), false);

  // Odd characters, traversal and reserved names are all refused with 400.
  for (const bad of ["", "../etc", "a/b", "a\\b", ".deleted", ".audio-library", "UpperCase", "with spaces", "bad?name"]) {
    assert.throws(
      () => deleteFilm(bad),
      (err: unknown) => err instanceof FilmDeleteRefusalError && err.status === 400 && err.code === "invalid_id",
      `expected 400 for "${bad}"`,
    );
  }

  // Restore rejects traversal trash names.
  for (const badTrash of ["../secret", ".hidden", "foo/bar", "bad"]) {
    assert.throws(
      () => restoreDeletedFilm("double-tap", { trashName: badTrash, unhideExample: false, wasActive: false }),
      (err: unknown) => err instanceof FilmDeleteRefusalError && err.status === 400 && err.code === "invalid_id",
      `expected 400 for trashName "${badTrash}"`,
    );
  }
});

test("filmBusyReason refuses in plain English while exporting, recording, generating voice or worked on by team/agent", (t) => {
  const videosDir = withTempVideos(t);
  seedFilm(videosDir, "busy-film", "Busy Film");

  const idleProbes = {
    exportingFilmId: () => null,
    isRecordingFilm: () => false,
    isCleaningTake: () => false,
    isAttachingTake: () => false,
    isGeneratingVoiceover: () => false,
    isSpeakingLine: () => false,
    teamWorkingOn: () => null,
    teamHasQueuedWork: () => false,
    agentStatus: () => ({ running: undefined, hasWorkFor: () => false }),
  };

  assert.equal(filmBusyReason("busy-film", idleProbes), null);
  assert.match(
    filmBusyReason("busy-film", { ...idleProbes, exportingFilmId: () => "busy-film" }) ?? "",
    /exported.*Wait for the export/i,
  );
  assert.match(
    filmBusyReason("busy-film", { ...idleProbes, isRecordingFilm: (id) => id === "busy-film" }) ?? "",
    /recorded.*Voice Booth/i,
  );
  assert.match(
    filmBusyReason("busy-film", { ...idleProbes, isCleaningTake: (id) => id === "busy-film" }) ?? "",
    /recording.*processed.*Wait/i,
  );
  assert.match(
    filmBusyReason("busy-film", { ...idleProbes, isGeneratingVoiceover: (id) => id === "busy-film" }) ?? "",
    /Narration.*generated.*Wait/i,
  );
  assert.match(
    filmBusyReason("busy-film", { ...idleProbes, teamWorkingOn: () => "The team is working on this film now: Pictures (Claude)." }) ?? "",
    /team is working.*Wait for the team/i,
  );
  assert.match(
    filmBusyReason("busy-film", { ...idleProbes, agentStatus: () => ({ running: { filmId: "busy-film", agentLabel: "Claude" }, hasWorkFor: () => true }) }) ?? "",
    /Claude is working.*Wait/i,
  );
  assert.match(
    filmBusyReason("busy-film", { ...idleProbes, agentStatus: () => ({ running: undefined, hasWorkFor: (id) => id === "busy-film" }) }) ?? "",
    /agent is queued.*Wait/i,
  );

  // deleteFilm throws 409 busy and leaves the folder untouched.
  assert.throws(
    () => deleteFilm("busy-film", { busyReason: () => "This film is being exported right now." }),
    (err: unknown) => err instanceof FilmDeleteRefusalError && err.status === 409 && err.code === "busy",
  );
  assert.equal(hasFilm("busy-film"), true);

  // Built-in examples without a personal folder in videos/ must return null (not throw TeamRefusal 404).
  assert.equal(filmBusyReason("diagram-parts"), null);
  assert.equal(filmBusyReason("hello-scene"), null);
});

test("HTTP delete/restore routes require owner click on local Studio and media route never serves .deleted", async (t) => {
  const videosDir = withTempVideos(t);
  seedFilm(videosDir, "http-demo", "HTTP Demo", { "voiceover.wav": "secret-wav" });

  const server = http.createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0];
    const guard = guardStudioApiRequest(req, url);
    if (!guard.allow) {
      sendJson(res, guard.status, { error: guard.error, code: guard.code });
      return;
    }
    if (handleMediaRoute(req, res, url)) return;
    if (handleFilmsRoute(req, res, url)) return;
    sendJson(res, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  const send = (method: string, pathname: string, headers: Record<string, string>, body?: unknown) =>
    new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, method, path: pathname, headers: { "Content-Type": "application/json", ...headers } },
        (res) => {
          let raw = "";
          res.on("data", (chunk) => { raw += chunk; });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: raw ? JSON.parse(raw) : {} }));
        },
      );
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });

  // Non-local / missing-origin / foreign-origin / proxied / missing sec-fetch-site requests are refused with 403.
  const refusedCases: Array<[string, Record<string, string>]> = [
    ["no origin", {}],
    ["origin without sec-fetch-site", { Origin: origin }],
    ["foreign origin", { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" }],
    ["proxied hosted request", { Origin: origin, "Sec-Fetch-Site": "same-origin", "X-Forwarded-For": "10.0.0.1" }],
    ["hosted domain", { Host: "studio.example", Origin: "https://studio.example", "Sec-Fetch-Site": "same-origin" }],
  ];
  for (const [label, headers] of refusedCases) {
    const res = await send("DELETE", "/api/films/http-demo", headers);
    assert.equal(res.status, 403, `expected 403 for ${label}`);
  }
  assert.equal(hasFilm("http-demo"), true);

  // Local Studio owner click succeeds.
  const ownerHeaders = { Origin: origin, "Sec-Fetch-Site": "same-origin" };
  const deleted = await send("DELETE", "/api/films/http-demo", ownerHeaders);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.ok, true);
  assert.equal(hasFilm("http-demo"), false);

  // Media route refuses to serve anything inside .deleted or dot-files.
  const trashName = String(deleted.body.trashName);
  assert.ok(fs.existsSync(path.join(getDeletedFilmsDir(), trashName, "voiceover.wav")));
  const mediaRes = await send("GET", `/videos/.deleted/${trashName}/voiceover.wav`, {});
  assert.equal(mediaRes.status, 404);
  const hiddenRes = await send("GET", "/videos/.hidden-examples.json", {});
  assert.equal(hiddenRes.status, 404);

  // Undo via POST /api/films/:id/restore brings it back.
  const restored = await send("POST", "/api/films/http-demo/restore", ownerHeaders, { restore: deleted.body.restore });
  assert.equal(restored.status, 200);
  assert.equal(hasFilm("http-demo"), true);
});

test("MCP agent can only propose film deletion and never delete directly; owner confirms or dismisses", async (t) => {
  const videosDir = withTempVideos(t);
  seedFilm(videosDir, "agent-target", "Agent Target");

  const server = createMcpServer();
  const client = new Client({ name: "delete-test", version: "1.0.0" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(far), client.connect(near)]);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const toolNames = (await client.listTools()).tools.map((tool) => tool.name);
  assert.ok(toolNames.includes("aideos_propose_film_deletion"));
  assert.equal(toolNames.some((name) => name === "aideos_delete_film"), false, "no MCP tool may delete a film directly");

  const proposed = await client.callTool({
    name: "aideos_propose_film_deletion",
    arguments: { slug: "agent-target", reason: "Duplicate scratch draft" },
  });
  assert.equal(proposed.isError, undefined);
  assert.equal(hasFilm("agent-target"), true, "proposing must not delete the film");

  const requests = listFilmDeletionRequests();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].film, "agent-target");
  assert.equal(requests[0].reason, "Duplicate scratch draft");

  // Dismiss keeps the film and clears the request.
  assert.equal(dismissFilmDeletionRequest("agent-target"), true);
  assert.equal(listFilmDeletionRequests().length, 0);
  assert.equal(hasFilm("agent-target"), true);

  // Re-propose and confirm with matching revision deletes the film.
  const req = proposeFilmDeletion("agent-target", "Ready to remove");
  assert.throws(
    () => confirmFilmDeletionRequest("agent-target", "wrong-revision"),
    (err: unknown) => err instanceof FilmDeleteRefusalError && err.status === 409,
  );
  const receipt = confirmFilmDeletionRequest("agent-target", req.revision);
  assert.equal(receipt.id, "agent-target");
  assert.equal(hasFilm("agent-target"), false);
  assert.equal(listFilmDeletionRequests().length, 0);
});

test("CLI aideos delete refuses non-interactive shells so an agent cannot bypass owner confirmation", async (t) => {
  const videosDir = withTempVideos(t);
  seedFilm(videosDir, "cli-demo", "CLI Demo");

  const { spawnSyncBounded } = await import("../proc");
  const { REPO_ROOT } = await import("../paths");
  const res = spawnSyncBounded("node", ["--import", "tsx", "backend/cli.ts", "delete", "cli-demo"], {
    cwd: REPO_ROOT,
    env: { ...process.env, AIDEOS_VIDEOS_DIR: videosDir, NODE_DISABLE_COMPILE_CACHE: "1" },
    encoding: "utf8",
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /interactive terminal/i);
  assert.equal(hasFilm("cli-demo"), true, "non-interactive CLI must not delete the film");
});
