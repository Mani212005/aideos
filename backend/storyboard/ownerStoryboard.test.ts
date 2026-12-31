/**
 * File Description: Tests for the owner's storyboard on the Start page: magic-byte and limit checks, path-traversal and local-only HTTP guards, saving inside a new film package, brief and MCP tool propagation, and honest warnings for text-only models.
 * Inputs and outputs: synthetic PNG/JPEG/WebP buffers, scratch video packages, HTTP route calls, and mock connections -> assertions on storage, briefs, MCP output, and refusals.
 * Used by: npm test (backend/**\/*.test.ts).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import {
  checkOwnerStoryboardFiles,
  MAX_OWNER_STORYBOARD_COUNT,
  MAX_OWNER_STORYBOARD_FILE_BYTES,
  MAX_OWNER_STORYBOARD_TOTAL_BYTES,
} from "../../src/storyboard/ownerStoryboardTypes";
import { ConnectionManager } from "../agentRun/connections";
import { isTextOnlyModel, modelCanSeePictures, type Connection } from "../agentRun/connectionTypes";
import { filmContextText } from "../filmContext";
import { packageDir } from "../pipeline/filmStore";
import { handleProjectsRoute } from "../server/routes/projects";
import { handleStoryboardRoute } from "../server/routes/storyboard";
import { chatPrompt } from "../studioChat/prompt";
import { jobPrompt } from "../team/jobPrompt";
import type { Team, Work } from "../team/types";
import { teamDesk } from "../testSupport/teamDesk";
import { blindStoryboardSeats } from "../../editor/src/components/team/teamModels";
import {
  ownerStoryboardBriefText,
  ownerStoryboardFilePath,
  OwnerStoryboardRefusal,
  parseOwnerStoryboardUploads,
  readOwnerStoryboard,
  saveOwnerStoryboard,
} from "./ownerStoryboard";

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function dataUrl(mime: "image/png" | "image/jpeg" | "image/webp", bytes: Buffer): string {
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

async function runProjectRoute(body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  const req = Readable.from([payload]) as unknown as IncomingMessage;
  req.method = "POST";
  req.url = "/api/projects/new";
  req.headers = { "content-type": "application/json", "content-length": String(payload.length) };
  let status = 200;
  let out = "";
  let done!: () => void;
  const finished = new Promise<void>((resolve) => {
    done = resolve;
  });
  const res = {
    setHeader: () => undefined,
    end: (chunk?: string | Buffer) => {
      if (chunk) out += String(chunk);
      done();
    },
    get statusCode() {
      return status;
    },
    set statusCode(code: number) {
      status = code;
    },
  } as unknown as ServerResponse;

  const handled = handleProjectsRoute(req, res, "/api/projects/new");
  assert.equal(handled, true);
  await finished;
  return { status, json: JSON.parse(out) as Record<string, unknown> };
}

function callStoryboardRoute(
  method: string,
  url: string,
  opts: { remoteAddress?: string; host?: string; forwardedHost?: string } = {},
): { status: number; body?: unknown; servedFile?: string } {
  const req = {
    method,
    url,
    headers: {
      host: opts.host ?? "127.0.0.1:4197",
      ...(opts.forwardedHost ? { "x-forwarded-host": opts.forwardedHost } : {}),
    },
    socket: { remoteAddress: opts.remoteAddress ?? "127.0.0.1" },
  } as unknown as IncomingMessage;
  let result: { status: number; body?: unknown; servedFile?: string } = { status: 0 };
  const res = { setHeader: () => undefined } as unknown as ServerResponse;
  const handled = handleStoryboardRoute(req, res, url, {
    sendJson: (_res, status, body) => {
      result = { status, body };
    },
    serveFile: (_req, _res, filePath) => {
      result = { status: 200, servedFile: filePath };
    },
  });
  assert.equal(handled, true);
  return result;
}

test("checkOwnerStoryboardFiles enforces types, empty files, per-file size, count, and total size", () => {
  const ok = checkOwnerStoryboardFiles(
    [
      { name: "a.png", type: "image/png", size: 1024 },
      { name: "b.jpg", type: "image/jpeg", size: 2048 },
      { name: "c.webp", type: "image/webp", size: 3072 },
      { name: "bad.gif", type: "image/gif", size: 100 },
      { name: "empty.png", type: "image/png", size: 0 },
      { name: "huge.png", type: "image/png", size: MAX_OWNER_STORYBOARD_FILE_BYTES + 1 },
    ],
    0,
    0,
  );
  assert.deepEqual(
    ok.accepted.map((f) => f.name),
    ["a.png", "b.jpg", "c.webp"],
  );
  assert.equal(ok.errors.length, 3);
  assert.match(ok.errors[0], /PNG, JPEG or WebP/);
  assert.match(ok.errors[1], /empty/);
  assert.match(ok.errors[2], /10 MB/);

  const overCount = checkOwnerStoryboardFiles(
    Array.from({ length: 3 }, (_, i) => ({ name: `p${i}.png`, type: "image/png", size: 100 })),
    MAX_OWNER_STORYBOARD_COUNT - 1,
    0,
  );
  assert.equal(overCount.accepted.length, 1);
  assert.match(overCount.errors[0], /up to 24/);

  const overTotal = checkOwnerStoryboardFiles(
    [{ name: "last.png", type: "image/png", size: 5 * 1024 * 1024 }],
    2,
    MAX_OWNER_STORYBOARD_TOTAL_BYTES - 1024,
  );
  assert.equal(overTotal.accepted.length, 0);
  assert.match(overTotal.errors[0], /64 MB/);
});

test("parseOwnerStoryboardUploads verifies magic bytes, sanitizes traversal names, and rejects limits", () => {
  const parsed = parseOwnerStoryboardUploads([
    { name: "../../secret/frame-1.png", dataUrl: dataUrl("image/png", PNG_BYTES) },
    { name: "dir\\frame-2.jpg", dataUrl: dataUrl("image/jpeg", JPEG_BYTES) },
    { name: "frame-3.webp", dataUrl: dataUrl("image/webp", WEBP_BYTES) },
  ]);
  assert.equal(parsed.length, 3);
  assert.deepEqual(
    parsed.map((item) => [item.order, item.name, item.mimeType, item.ext]),
    [
      [1, "frame-1.png", "image/png", "png"],
      [2, "frame-2.jpg", "image/jpeg", "jpg"],
      [3, "frame-3.webp", "image/webp", "webp"],
    ],
  );

  // Spoofed MIME type (PNG bytes claimed as JPEG)
  assert.throws(
    () => parseOwnerStoryboardUploads([{ name: "spoof.jpg", dataUrl: dataUrl("image/jpeg", PNG_BYTES) }]),
    (err: unknown) => err instanceof OwnerStoryboardRefusal && err.status === 400,
  );

  // Non-image data URL
  assert.throws(
    () => parseOwnerStoryboardUploads([{ name: "x.svg", dataUrl: "data:image/svg+xml;base64,PHN2Zy8+" }]),
    (err: unknown) => err instanceof OwnerStoryboardRefusal && err.status === 400,
  );

  // Over count cap
  const tooMany = Array.from({ length: MAX_OWNER_STORYBOARD_COUNT + 1 }, (_, i) => ({
    name: `p${i}.png`,
    dataUrl: dataUrl("image/png", PNG_BYTES),
  }));
  assert.throws(
    () => parseOwnerStoryboardUploads(tooMany),
    (err: unknown) => err instanceof OwnerStoryboardRefusal && err.code === "too_many_pictures",
  );
});

test("POST /api/projects/new saves ordered storyboard pictures inside the film folder and refuses bad ones before writing", async (t) => {
  const badId = "sb-bad-test-film";
  const goodId = "sb-good-test-film";
  t.after(() => {
    fs.rmSync(packageDir(badId), { recursive: true, force: true });
    fs.rmSync(packageDir(goodId), { recursive: true, force: true });
  });

  const vision = {
    channel: "none",
    voice: "own-recording",
    feeling: "You decide",
    audience: "You decide",
    style: "You decide",
    music: "You decide",
    shape: "wide",
    extra: "You decide",
  };
  const bad = await runProjectRoute({
    id: badId,
    title: "Bad Storyboard",
    script: "A test story.",
    vision,
    storyboard: [{ name: "fake.png", dataUrl: "data:image/png;base64,bm90LWEtcG5n" }],
  });
  assert.equal(bad.status, 400);
  assert.equal(fs.existsSync(packageDir(badId)), false, "failed storyboard validation must leave no film folder");

  const good = await runProjectRoute({
    id: goodId,
    title: "Good Storyboard",
    script: "How a prism splits light into colours.",
    vision,
    storyboard: [
      { name: "first-sketch.png", dataUrl: dataUrl("image/png", PNG_BYTES) },
      { name: "second-sketch.webp", dataUrl: dataUrl("image/webp", WEBP_BYTES) },
    ],
  });
  assert.equal(good.status, 200);
  const manifest = readOwnerStoryboard(goodId);
  assert.ok(manifest);
  assert.equal(manifest.items.length, 2);
  assert.equal(manifest.items[0].order, 1);
  assert.equal(manifest.items[0].name, "first-sketch.png");
  assert.equal(manifest.items[1].order, 2);
  assert.equal(manifest.items[1].name, "second-sketch.webp");

  const firstPath = ownerStoryboardFilePath(goodId, manifest.items[0].file);
  assert.ok(firstPath && fs.existsSync(firstPath));
  assert.equal(ownerStoryboardFilePath(goodId, "../film.json"), null, "path traversal must be blocked");

  // Brief propagation: filmContextText, jobPrompt, and chatPrompt all name the pictures in order.
  const ctx = filmContextText(goodId);
  assert.match(ctx, /The owner's storyboard/);
  assert.match(ctx, /1\. storyboard\/owner\/01-.*first-sketch\.png/);
  assert.match(ctx, /2\. storyboard\/owner\/02-.*second-sketch\.webp/);
  assert.match(ctx, /aideos_get_storyboard/);

  const work: Work = { id: "w1", job: "pictures", seat: { agent: "claude" }, state: "waiting", what: "Draw scenes" };
  assert.match(jobPrompt(goodId, work), /THE OWNER'S STORYBOARD[\s\S]*first-sketch\.png[\s\S]*second-sketch\.webp/);

  const film = good.json.film as Parameters<typeof chatPrompt>[0];
  const prompt = chatPrompt(film, { id: "m1", at: new Date().toISOString(), text: "Make the film", pictures: [], state: "working" }, [], false);
  assert.match(prompt, /THE OWNER'S STORYBOARD[\s\S]*first-sketch\.png[\s\S]*second-sketch\.webp/);

  // Local-only route checks & traversal checks
  const localManifest = callStoryboardRoute("GET", `/api/films/${goodId}/storyboard/owner`);
  assert.equal(localManifest.status, 200);
  const localFile = callStoryboardRoute("GET", `/api/films/${goodId}/storyboard/owner/${manifest.items[0].file}`);
  assert.equal(localFile.status, 200);
  assert.equal(localFile.servedFile, firstPath);

  const remoteManifest = callStoryboardRoute("GET", `/api/films/${goodId}/storyboard/owner`, {
    remoteAddress: "203.0.113.10",
    host: "studio.example.com",
    forwardedHost: "studio.example.com",
  });
  assert.equal(remoteManifest.status, 403);

  const traversal = callStoryboardRoute("GET", `/api/films/${goodId}/storyboard/owner/..%2Ffilm.json`);
  assert.equal(traversal.status, 404);
});

test("single storyboard picture wording notes that one picture may show the whole storyboard", (t) => {
  const filmId = "sb-single-pic-test";
  t.after(() => fs.rmSync(packageDir(filmId), { recursive: true, force: true }));
  fs.mkdirSync(packageDir(filmId), { recursive: true });
  saveOwnerStoryboard(filmId, parseOwnerStoryboardUploads([{ name: "sheet.png", dataUrl: dataUrl("image/png", PNG_BYTES) }]));
  const brief = ownerStoryboardBriefText(filmId);
  assert.match(brief, /1 storyboard picture.*whole storyboard/i);
  assert.match(brief, /1\. storyboard\/owner\/01-.*sheet\.png/);
});

test("aideos_get_storyboard MCP tool returns ordered owner storyboard images", async (t) => {
  const { give, until } = await teamDesk(t, "sb-mcp-film");
  saveOwnerStoryboard(
    "sb-mcp-film",
    parseOwnerStoryboardUploads([
      { name: "open.png", dataUrl: dataUrl("image/png", PNG_BYTES) },
      { name: "close.jpg", dataUrl: dataUrl("image/jpeg", JPEG_BYTES) },
    ]),
  );
  const job = await give("pictures", "Check the storyboard");
  const res = await job.call("aideos_get_storyboard", { filmId: "sb-mcp-film" });
  assert.equal(res.isError, false);
  assert.match(res.text, /Picture 1 of 2.*open\.png/);
  assert.match(res.text, /Picture 2 of 2.*close\.jpg/);
  job.turn.end("Looked.");
  await until((all) => all.some((one) => one.id === job.work.id && one.state === "done"));
});

test("text-only models are detected honestly in StartBox checks and ConnectionManager run failures", async (t) => {
  t.after(() => fs.rmSync(packageDir("sb-vision-mgr"), { recursive: true, force: true }));
  assert.equal(isTextOnlyModel("opencode", "opencode/deepseek-v4.1-flash-free", "DeepSeek V4.1 Flash Free"), true);
  assert.equal(isTextOnlyModel("opencode", "opencode/nemotron-3.5-super-vl-free", "Nemotron 3.5 Super VL Free"), false);
  assert.equal(isTextOnlyModel("claude", "claude-opus-4-7", "Opus 4.7"), false);
  assert.equal(isTextOnlyModel("agy", "gemini-4-neon", "Gemini Neon"), false);

  const connections: Connection[] = [
    {
      id: "opencode",
      name: "OpenCode",
      state: "connected",
      enabled: true,
      installUrl: "https://opencode.ai/docs/",
      models: [
        { id: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash Free", efforts: [], free: true, noVision: true },
        { id: "opencode/nemotron-3.5-super-vl-free", name: "OpenCode / Nemotron 3.5 Super VL Free", efforts: [], free: true },
      ],
      can: ["orchestrator", "script", "pictures", "flow", "review"],
      paints: false,
      checkedAt: new Date().toISOString(),
    },
    {
      id: "claude",
      name: "Claude",
      state: "connected",
      enabled: true,
      installUrl: "https://docs.claude.com/",
      models: [{ id: "sonnet", name: "Sonnet", efforts: [], usual: true }],
      can: ["orchestrator", "script", "pictures", "flow", "review"],
      paints: false,
      checkedAt: new Date().toISOString(),
    },
  ];

  assert.equal(modelCanSeePictures({ agent: "opencode", model: "opencode/deepseek-v4.1-flash-free" }, connections), false);
  assert.equal(modelCanSeePictures({ agent: "opencode", model: "opencode/nemotron-3.5-super-vl-free" }, connections), true);
  assert.equal(modelCanSeePictures({ agent: "claude", model: "sonnet" }, connections), true);

  const soloBlind = blindStoryboardSeats("alone", { agent: "opencode", model: "opencode/deepseek-v4.1-flash-free" }, null, connections);
  assert.equal(soloBlind.length, 1);
  assert.match(soloBlind[0].modelLabel, /DeepSeek/i);

  const mixedTeam: Team = {
    orchestrator: { agent: "claude", model: "sonnet" },
    script: { agent: "claude", model: "sonnet" },
    pictures: { agent: "opencode", model: "opencode/deepseek-v4.1-flash-free" },
    flow: { agent: "claude", model: "sonnet" },
    review: { agent: "claude", model: "sonnet" },
  };
  const teamBlind = blindStoryboardSeats("team", null, mixedTeam, connections);
  assert.deepEqual(teamBlind.map((s) => s.job), ["pictures"]);

  const manager = new ConnectionManager({
    configFile: path.join(packageDir("sb-vision-mgr"), "connections.json"),
    probe: async (id) =>
      id === "opencode"
        ? {
            state: "connected",
            models: [
              { id: "opencode/custom-text-free", name: "OpenCode / Custom Text Free", efforts: [], free: true },
              { id: "opencode/nemotron-3.5-super-vl-free", name: "OpenCode / Nemotron 3.5 Super VL Free", efforts: [], free: true },
            ],
          }
        : { state: "not_installed", models: [] },
  });
  await manager.setEnabled("opencode", true);
  const advice = manager.recordRunFailure("opencode", "error", "This model does not support image inputs.", {
    model: "opencode/custom-text-free",
  });
  assert.ok(advice);
  assert.match(advice.message, /cannot look at pictures/i);
  assert.equal(advice.alternatives[0]?.model, "opencode/nemotron-3.5-super-vl-free");
  const updated = (await manager.list()).find((c) => c.id === "opencode")?.models.find((m) => m.id === "opencode/custom-text-free");
  assert.equal(updated?.noVision, true);
});
