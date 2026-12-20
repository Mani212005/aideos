/**
 * File Description: Unit and route tests for Studio's warm Cinema preview engine, /api/cinema/* routes, single-shot preview clips, and 3-Way Look Test generation.
 * Inputs and outputs: Offline Cinema fixture seeded into isolated temp videos dir -> assertions on PNG frames, warm seek speed, look tests, and route responses.
 * Used by: bun run test.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import test from "node:test";
import { parseFilm } from "../../src/dl/schema";
import { synthesizeCadenceNarration } from "../cinema/craft/audioSynth";
import { loadCinemaManifest, loadTimedWords } from "../cinema/runner";
import { encodeWav } from "../pcm";
import { resolvePackageDir } from "../videoPackageLoader";
import { createCinemaPreviewEngine, encodeRgbaToPng } from "./cinemaPreview";
import { handleCinemaRoute } from "./cinemaRoutes";
import { handlePreviewRoute } from "./previewRoutes";

const FIXTURE_DIR = path.resolve(__dirname, "../../test_fixtures/cinema/cartridge-swap");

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
  const headers: Record<string, string | number> = {};
  let status = 200;
  let body: Buffer = Buffer.alloc(0);
  let resolved = false;
  let finish!: () => void;
  const done = new Promise<void>((res) => {
    finish = () => {
      if (!resolved) {
        resolved = true;
        res();
      }
    };
  });

  const res = {
    set statusCode(code: number) {
      status = code;
    },
    get statusCode() {
      return status;
    },
    setHeader(name: string, val: string | number) {
      headers[name.toLowerCase()] = val;
    },
    end(chunk?: Buffer | string) {
      if (chunk) body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      finish();
    },
  } as unknown as ServerResponse;

  return {
    res,
    done,
    getStatus: () => status,
    getHeaders: () => headers,
    getBody: () => body,
  };
}

test("pure TS PNG encoder produces a valid PNG signature and decodable chunks", () => {
  const rgba = Buffer.alloc(4 * 4 * 4, 200);
  const png = encodeRgbaToPng(rgba, 4, 4);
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
        sendJson: (r, st, payload) => {
          r.statusCode = st;
          r.end(JSON.stringify(payload));
        },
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
        sendJson: (r, st, payload) => {
          r.statusCode = st;
          r.end(JSON.stringify(payload));
        },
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
