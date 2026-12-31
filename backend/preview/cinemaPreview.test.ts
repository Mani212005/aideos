/**
 * File Description: Unit and route tests for Studio's warm Cinema preview engine, /api/cinema/* routes, single-shot preview clips, and 3-Way Look Test generation.
 * Inputs and outputs: Offline Cinema fixture seeded into isolated temp videos dir -> assertions on PNG frames, warm seek speed, look tests, and route responses.
 * Used by: bun run test.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import test from "node:test";
import { parseFilm } from "../../src/dl/schema";
import { synthesizeCadenceNarration } from "../testSupport/cadenceVoice";
import { loadCinemaManifest, loadTimedWords } from "../cinema/runner";
import { encodeWav } from "../pcm";
import { sendJson } from "../server/http";
import { resolvePackageDir } from "../videoPackageLoader";
import { createCinemaPreviewEngine, type CinemaPreviewEngine } from "./cinemaPreview";
import { encodeRawPng } from "../pictures/png";
import { handleCinemaRoute } from "./cinemaRoutes";
import { handlePreviewRoute } from "./previewRoutes";

const FIXTURE_DIR = path.resolve(__dirname, "../testSupport/fixtures/cinema/cartridge-swap");

// Seeds a clean offline Cinema package inside the isolated test videos directory.
function seedCinemaPackage(slug: string) {
  const pkgDir = resolvePackageDir(slug);
  const words = loadTimedWords(path.join(FIXTURE_DIR, "words.json"));
  const manifest = loadCinemaManifest(path.join(FIXTURE_DIR, "manifest.json"));
  const wav = encodeWav(synthesizeCadenceNarration(words, 11.1, 48000), 48000);

  fs.mkdirSync(path.join(pkgDir, "cinema"), { recursive: true });
  fs.mkdirSync(path.join(pkgDir, "reel/cinema"), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), wav);
  fs.writeFileSync(path.join(pkgDir, "voiceover_words.json"), JSON.stringify({ words }, null, 2));
  fs.writeFileSync(path.join(pkgDir, "cinema/manifest.json"), JSON.stringify({ ...manifest, width: 1920, height: 1080 }, null, 2));
  fs.writeFileSync(path.join(pkgDir, "reel/cinema/manifest.json"), JSON.stringify(manifest, null, 2));

  const film = parseFilm({
    id: slug,
    title: "Cinema Studio Proof",
    fps: 30,
    direction: "cinema",
    accent: "#ff490c",
    voiceover: { src: `videos/${slug}/voiceover.wav`, durationSec: 11.1 },
    chapters: ["Swap"],
    canvas: {
      nodes: [
        { id: "base", label: "Base Model", x: 0, y: 0 },
        { id: "adapter", label: "Adapter", x: 260, y: 0 },
      ],
      edges: [{ from: "base", to: "adapter" }],
    },
    shots: [
      {
        id: "s1",
        dur: 11.1,
        look: "base",
        move: "cut",
        stage: "none",
        blocks: [],
      },
    ],
  });
  return { pkgDir, film, manifest, words };
}

// Creates a minimal mock HTTP response recorder for testing route handlers without opening sockets.
function createMockResponse() {
  let status = 200;
  let body: Buffer = Buffer.alloc(0);
  let finish!: () => void;
  const done = new Promise<void>((res) => { finish = res; });

  const res = {
    set statusCode(code: number) {
      status = code;
    },
    get statusCode() {
      return status;
    },
    setHeader() {},
    end(chunk?: Buffer | string) {
      if (chunk) body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      finish();
    },
  } as unknown as ServerResponse;

  return {
    res,
    done,
    getStatus: () => status,
    getBody: () => body,
  };
}

test("pure TS PNG encoder produces a valid PNG signature and decodable chunks", () => {
  const rgba = Buffer.alloc(4 * 4 * 4, 200);
  const png = encodeRawPng(4, 4, rgba, 4, 1);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
  assert.equal(png.readUInt32BE(16), 4);
  assert.equal(png.readUInt32BE(20), 4);
});

test("warm Cinema preview engine serves live PNG frames, audio stems, single-shot clips, and 3-Way Look Tests", async () => {
  const slug = "cinema-studio-preview-test";
  const { film } = seedCinemaPackage(slug);
  const engine = createCinemaPreviewEngine();

  try {
    assert.equal(engine.isCinemaFilm(film, "reel"), true);

    // 1. Open session & render warm frames across two different shots.
    const opened = await engine.openSession(film, "reel");
    assert.equal(opened.supported, true);
    if (!opened.supported) throw new Error("expected supported session");
    assert.equal(opened.width, 1080);
    assert.equal(opened.height, 1920);
    assert.equal(opened.fps, 30);
    assert.ok(opened.audio, "expected Cinema soundtrack audio key");
    assert.ok(engine.audio(opened.audio!), "expected Cinema master WAV on disk");

    const f0 = await engine.frame(opened.session, 20, { encoding: "png" });
    assert.equal(f0.contentType, "image/png");
    assert.deepEqual([...f0.bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(f0.captions.length >= 1, "expected live caption box metadata on frame 20");

    const tWarm0 = performance.now();
    const fSwap = await engine.frame(opened.session, 205, { encoding: "png" });
    const warmMs = performance.now() - tWarm0;
    assert.equal(fSwap.frame, 205);
    assert.notEqual(Buffer.compare(f0.bytes, fSwap.bytes), 0, "different shots must render distinct frames");
    assert.ok(warmMs < 2000, `warm seek took too long: ${warmMs.toFixed(1)}ms`);

    // 2. Inspect Cinema project snapshot via /api/cinema/project route.
    const inspectMock = createMockResponse();
    const handledInspect = handleCinemaRoute(
      { method: "GET", url: `/api/cinema/project?slug=${slug}&format=reel` } as IncomingMessage,
      inspectMock.res,
      "/api/cinema/project",
      {
        readBody: async () => ({}),
        sendJson,
        serveFile: () => undefined,
        engine: () => engine,
      },
    );
    assert.equal(handledInspect, true);
    await inspectMock.done;
    assert.equal(inspectMock.getStatus(), 200);
    const snapshot = JSON.parse(inspectMock.getBody().toString("utf8")) as {
      available: boolean;
      timeline: { shots: Array<{ id: string }> };
      hudCheck: { passed: boolean };
    };
    assert.equal(snapshot.available, true);
    assert.equal(snapshot.timeline.shots.length, 5);
    assert.equal(snapshot.hudCheck.passed, true);

    // 3. 3-Way Look Test Style Scout renders all 3 presets with distinct PNG frames.
    const lookRes = await engine.generateLookTests(slug, "reel");
    assert.equal(lookRes.cards.length, 3);
    const presetIds = lookRes.cards.map((c) => c.preset.id);
    assert.deepEqual(presetIds, ["swiss-industrial", "obsidian-blueprint", "editorial-ivory"]);
    for (const card of lookRes.cards) {
      assert.equal(card.frames.length, 3);
      assert.equal(card.hudPassed, true, `expected HUD safe on look preset ${card.preset.id}`);
      assert.ok(card.frames[0].dataUrl.startsWith("data:image/png;base64,"));
    }
    assert.notEqual(
      lookRes.cards[0].frames[0].dataUrl,
      lookRes.cards[1].frames[0].dataUrl,
      "Swiss Industrial and Obsidian Blueprint must render visually distinct frames",
    );

    // 4. Single-shot fast preview render returns playable MP4 clip.
    const shotRes = await engine.renderShotPreview(slug, "reel", "cartridge-swap");
    assert.equal(shotRes.shotId, "cartridge-swap");
    assert.ok(shotRes.frameCount > 30);
    const clipPath = engine.shotClip(shotRes.key);
    assert.ok(clipPath && fs.existsSync(clipPath));

    // 5. /api/preview/session transparently dispatches Cinema films to the Cinema engine.
    const sessMock = createMockResponse();
    const handledPreview = handlePreviewRoute(
      { method: "POST", url: "/api/preview/session" } as IncomingMessage,
      sessMock.res,
      "/api/preview/session",
      {
        readBody: async () => ({ film, format: "reel" }),
        sendJson,
        serveFile: () => undefined,
        cinemaEngine: () => engine,
      },
    );
    assert.equal(handledPreview, true);
    await sessMock.done;
    assert.equal(sessMock.getStatus(), 200);
    const previewInfo = JSON.parse(sessMock.getBody().toString("utf8")) as { supported: boolean; session: string };
    assert.equal(previewInfo.supported, true);
    assert.equal(engine.hasSession(previewInfo.session), true);
  } finally {
    engine.close();
  }
});

test("preview frame route escapes non-ASCII caption text in X-Aideos-Frame and answers cleanly on failure", async (t) => {
  const session = "0123456789abcdef0123456789abcdef";
  const png = encodeRawPng(4, 4, Buffer.alloc(4 * 4 * 4, 180), 4, 1);
  const caption = {
    left: 120,
    top: 820,
    right: 980,
    bottom: 910,
    phraseStartFrame: 0,
    phraseEndFrame: 60,
    text: "It\u2019s \u0928\u092e\u0938\u094d\u0924\u0947 time \u{1f680}",
    opacity: 1,
    words: [
      { left: 120, top: 820, right: 260, bottom: 910, text: "It\u2019s" },
      { left: 280, top: 820, right: 560, bottom: 910, text: "\u0928\u092e\u0938\u094d\u0924\u0947" },
      { left: 580, top: 820, right: 760, bottom: 910, text: "time" },
      { left: 780, top: 820, right: 980, bottom: 910, text: "\u{1f680}" },
    ],
  };

  let shouldFail = false;
  const fakeEngine = {
    hasSession: (id: string) => id === session,
    frame: async () => {
      if (shouldFail) {
        return {
          bytes: png,
          contentType: "image/png" as const,
          frame: 0,
          width: 1920,
          height: 1080,
          get captions() {
            throw new Error("caption serialization failed");
          },
        };
      }
      return { bytes: png, contentType: "image/png" as const, frame: 0, width: 1920, height: 1080, captions: [caption] };
    },
  } as unknown as CinemaPreviewEngine;

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    handlePreviewRoute(req, res, pathname, {
      readBody: async () => ({}),
      sendJson,
      serveFile: () => undefined,
      cinemaEngine: () => fakeEngine,
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));
  const port = (server.address() as { port: number }).port;

  // 1. Caption with curly apostrophe, Hindi word and emoji returns 200 with exact PNG and ASCII-escaped JSON header.
  const okRes = await fetch(`http://127.0.0.1:${port}/api/preview/frame?session=${session}&frame=0&encoding=png`);
  assert.equal(okRes.status, 200);
  const rawHeader = okRes.headers.get("X-Aideos-Frame");
  assert.ok(rawHeader, "X-Aideos-Frame header must be present");
  assert.match(rawHeader, /^[\x20-\x7e]*$/, "X-Aideos-Frame must contain printable ASCII only");
  assert.ok(rawHeader.includes("\\u2019"));
  assert.ok(rawHeader.includes("\\u0928"));
  assert.ok(rawHeader.includes("\\ud83d\\ude80"));
  const meta = JSON.parse(rawHeader) as { frame: number; width: number; height: number; captions: typeof caption[] };
  assert.equal(meta.frame, 0);
  assert.equal(meta.width, 1920);
  assert.equal(meta.height, 1080);
  assert.deepEqual(meta.captions, [caption]);
  const bytes = Buffer.from(await okRes.arrayBuffer());
  assert.deepEqual(bytes, png);

  // 2. A failure while preparing the frame response returns a clean 500 JSON error without stale PNG headers.
  shouldFail = true;
  const errRes = await fetch(`http://127.0.0.1:${port}/api/preview/frame?session=${session}&frame=0&encoding=png`);
  assert.equal(errRes.status, 500);
  assert.equal(errRes.headers.get("cache-control"), null);
  assert.equal(errRes.headers.get("x-aideos-frame"), null);
  const errBody = (await errRes.json()) as { error: string; details: string };
  assert.equal(errBody.error, "This film cannot be shown right now.");
  assert.equal(errBody.details, "caption serialization failed");
});

test("Cinema shot still cache hits on unchanged shots, refreshes real pixels on ground changes, and evicts LRU entries", async () => {
  const slug = "cinema-shot-still-cache-test";
  const { manifest } = seedCinemaPackage(slug);
  const engine = createCinemaPreviewEngine();

  try {
    // 1. First render is a miss and serves a real PNG via /api/cinema/shot-still.
    const postMock = createMockResponse();
    const handledPost = handleCinemaRoute(
      { method: "POST", url: "/api/cinema/shot-still" } as IncomingMessage,
      postMock.res,
      "/api/cinema/shot-still",
      {
        readBody: async () => ({ slug, format: "long", shotId: "ticket-in", width: 320 }),
        sendJson,
        serveFile: () => undefined,
        engine: () => engine,
      },
    );
    assert.equal(handledPost, true);
    await postMock.done;
    assert.equal(postMock.getStatus(), 200);
    const first = JSON.parse(postMock.getBody().toString("utf8")) as {
      key: string;
      url: string;
      cached: boolean;
      width: number;
      height: number;
    };
    assert.equal(first.cached, false);
    assert.equal(first.width, 320);

    const getMock = createMockResponse();
    const handledGet = handleCinemaRoute(
      { method: "GET", url: first.url } as IncomingMessage,
      getMock.res,
      "/api/cinema/shot-still",
      {
        readBody: async () => ({}),
        sendJson,
        serveFile: () => undefined,
        engine: () => engine,
      },
    );
    assert.equal(handledGet, true);
    await getMock.done;
    assert.equal(getMock.getStatus(), 200);
    const firstPng = getMock.getBody();
    assert.deepEqual([...firstPng.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

    // 2. Identical request hits the cache immediately with the same key and bytes.
    const second = await engine.renderShotStill(slug, "long", "ticket-in", undefined, { width: 320 });
    assert.equal(second.cached, true);
    assert.equal(second.key, first.key);
    assert.deepEqual(engine.shotStill(second.key), firstPng);

    // 3. Render shot 2, then change shot 1's ground from cobalt to orange: shot 1 re-renders with new pixels while shot 2 stays cached.
    const shot2Before = await engine.renderShotStill(slug, "long", "billing-dock", undefined, { width: 320 });
    assert.equal(shot2Before.cached, false);

    const orangeManifest = {
      ...manifest,
      width: 1920,
      height: 1080,
      shots: manifest.shots.map((s) => (s.id === "ticket-in" ? { ...s, ground: "orange" } : s)),
    };
    const orangeStill = await engine.renderShotStill(slug, "long", "ticket-in", orangeManifest, { width: 320 });
    assert.equal(orangeStill.cached, false);
    assert.notEqual(orangeStill.key, first.key);
    const orangePng = engine.shotStill(orangeStill.key);
    assert.ok(orangePng);
    assert.notEqual(Buffer.compare(firstPng, orangePng), 0, "ground change must render genuinely different pixels");

    const shot2After = await engine.renderShotStill(slug, "long", "billing-dock", orangeManifest, { width: 320 });
    assert.equal(shot2After.cached, true, "unchanged shot must remain a cache hit");
    assert.equal(shot2After.key, shot2Before.key);

    // 3b. Changing the film's Darkroom finish updates the still cache key and renders graded pixels.
    const noirManifest = { ...manifest, width: 1920, height: 1080, darkroom: "noir-grain" as const };
    const noirStill = await engine.renderShotStill(slug, "long", "ticket-in", noirManifest, { width: 320 });
    assert.equal(noirStill.cached, false);
    assert.notEqual(noirStill.key, first.key, "darkroom finish must change shot still cache key");
    const noirPng = engine.shotStill(noirStill.key);
    assert.ok(noirPng);
    assert.notEqual(Buffer.compare(firstPng, noirPng), 0, "darkroom finish must visibly grade shot still pixels");
    const noirStillHit = await engine.renderShotStill(slug, "long", "ticket-in", noirManifest, { width: 320 });
    assert.equal(noirStillHit.cached, true);
    assert.equal(noirStillHit.key, noirStill.key);

    // 4. Bounded LRU cap evicts the oldest entry when exceeded.
    const capped = await engine.renderShotStill(slug, "long", "billing-output", orangeManifest, {
      width: 320,
      maxCacheEntries: 2,
    });
    assert.equal(capped.cached, false);
    assert.equal(engine.shotStill(first.key), null, "oldest still must be evicted past LRU cap");
    assert.ok(engine.shotStill(capped.key), "most recent still must remain cached");
  } finally {
    engine.close();
  }
});
