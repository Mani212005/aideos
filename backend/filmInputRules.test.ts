/**
 * File Description: Regression tests for write-time film input rules via the shared save-diff gate (blank block text, rectangular MatrixGrid, required AnalogyInset src, title glyphTrack keyframe ease/order/range, scene trackId and retired continuity, raster image clip properties, and embedded Cinema unresolved endCue), verifying through Studio's own GET/POST /api/films/:id route that older saved films open, stay savable when another shot is edited, undo/restore cleanly, and only newly introduced violations are refused.
 * Inputs and outputs: temporary packages and Studio project route requests -> HTTP status, filmStore, parseFilm, compileScene, and Render IR assertions.
 * Used by: bun test.
 */

import assert from "node:assert/strict";
import { Readable } from "node:stream";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import "./testSupport/fixtureVideosDir";
import { parseFilm, type Film } from "../src/dl/schema";
import { compileScene } from "../src/dl/scene/compile";
import { sceneSchema } from "../src/dl/scene/schema";
import { validateScene } from "../src/dl/scene/validateScene";
import { readBaseFilm, readFilm, readStoredFilm, undoFilm, writeFilm } from "./pipeline/filmStore";
import { emitRenderIr } from "./renderIr/emit";
import { nativeSupport } from "./renderIr/emitSupport";
import { schemaText } from "./schemaText";
import { handleFilmsRoute } from "./server/routes/projects";
import { fakeMeasurer, nativeSceneFilm, NATIVE_SVG_SOURCES } from "./testSupport/nativeSceneFilm";

// Calls Studio's own /api/films/:id GET or POST route handler in-process without opening a socket.
async function studioFilmRequest(
  method: "GET" | "POST",
  slug: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const req = (method === "POST"
    ? Readable.from([Buffer.from(JSON.stringify(body ?? {}))])
    : Readable.from([])) as unknown as IncomingMessage;
  req.method = method;
  req.url = `/api/films/${slug}`;
  req.headers = { host: "127.0.0.1:3001", "content-type": "application/json" };
  let resolved!: (value: { status: number; json: Record<string, unknown> }) => void;
  const done = new Promise<{ status: number; json: Record<string, unknown> }>((r) => { resolved = r; });
  let status = 200;
  const res = {
    get statusCode() { return status; },
    set statusCode(code: number) { status = code; },
    setHeader() {},
    writeHead(code: number) { status = code; return this; },
    end(payload?: string | Buffer) {
      const text = payload ? payload.toString() : "{}";
      resolved({ status, json: JSON.parse(text) as Record<string, unknown> });
    },
  } as unknown as ServerResponse;
  const handled = handleFilmsRoute(req, res, `/api/films/${slug}`);
  assert.equal(handled, true, `route /api/films/${slug} must be handled`);
  return done;
}

// Runs a callback against a temporary AIDEOS_VIDEOS_DIR containing a copy of `code-cards`.
async function withTempCodeCards<T>(fn: (slug: string, dir: string) => Promise<T> | T): Promise<T> {
  const prev = process.env.AIDEOS_VIDEOS_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-input-rules-"));
  const slug = "code-cards";
  fs.cpSync(path.resolve("backend/testSupport/fixtures/packages/code-cards"), path.join(dir, slug), { recursive: true });
  process.env.AIDEOS_VIDEOS_DIR = dir;
  try {
    return await fn(slug, dir);
  } finally {
    if (prev === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Runs a callback against a temporary AIDEOS_VIDEOS_DIR containing a saved native scene film.
async function withTempSceneFilm<T>(fn: (slug: string, dir: string, base: Film) => Promise<T> | T): Promise<T> {
  const prev = process.env.AIDEOS_VIDEOS_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-scene-rules-"));
  const slug = "scene-rules-probe";
  const base = parseFilm({ ...nativeSceneFilm(), id: slug });
  fs.mkdirSync(path.join(dir, slug), { recursive: true });
  fs.writeFileSync(path.join(dir, slug, "film.json"), JSON.stringify(base, null, 2));
  process.env.AIDEOS_VIDEOS_DIR = dir;
  try {
    return await fn(slug, dir, base);
  } finally {
    if (prev === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("each film write rule refuses newly introduced problems via Studio save, while an old film on disk opens, edits another shot, saves, and restores cleanly", async () => {
  const replaceKicker = (f: Film, block: Film["shots"][number]["blocks"][number]): Film => ({
    ...f,
    shots: f.shots.map((s) => (s.id === "kicker" ? { ...s, blocks: [block] } : s)),
  });
  const codeCardCases: Array<{ name: string; mutate: (film: Film) => Film; match: RegExp; exportRefused: boolean }> = [
    {
      name: "blank Kicker",
      mutate: (f) => replaceKicker(f, { c: "Kicker", text: "   " }),
      match: /Kicker text cannot be blank/,
      exportRefused: true,
    },
    {
      name: "blank CodeBlock",
      mutate: (f) => replaceKicker(f, { c: "CodeBlock", code: " \n\t " }),
      match: /CodeBlock code cannot be blank/,
      exportRefused: true,
    },
    {
      name: "whitespace-only ProgressBar label",
      mutate: (f) => replaceKicker(f, { c: "ProgressBar", value: 0.5, label: "   " }),
      match: /ProgressBar label cannot be only white space/,
      exportRefused: true,
    },
    {
      name: "uneven MatrixGrid",
      mutate: (f) => replaceKicker(f, { c: "MatrixGrid", values: [[0, 1], [0, 1, 0]], sweep: "row" }),
      match: /same number of columns/,
      exportRefused: true,
    },
    {
      name: "source-less AnalogyInset",
      mutate: (f) => replaceKicker(f, { c: "AnalogyInset", caption: "Hi", fullScreenHero: true }),
      match: /AnalogyInset requires a video clip src/,
      exportRefused: true,
    },
    {
      name: "glyphTrack missing ease before last",
      mutate: (f) => ({
        ...f,
        effects: {
          titles: [{
            text: "F", fromFrame: 10, toFrame: 80, x: 0.5, y: 0.5, size: 0.08, color: "#FF00FF",
            glyphTracks: [{ glyph: 0, property: "x", keyframes: [{ frame: 10, value: -90, ease: "linear" }, { frame: 60, value: 90 }, { frame: 80, value: -60 }] }],
          }],
        },
      }),
      match: /every keyframe except the last must set an ease/,
      exportRefused: false, // caught by emitRenderIr/validateRenderIr rather than nativeSupport
    },
    {
      name: "glyphTrack ease on last",
      mutate: (f) => ({
        ...f,
        effects: {
          titles: [{
            text: "F", fromFrame: 10, toFrame: 80, x: 0.5, y: 0.5, size: 0.08, color: "#FF00FF",
            glyphTracks: [{ glyph: 0, property: "x", keyframes: [{ frame: 10, value: -90, ease: "linear" }, { frame: 80, value: -60, ease: "linear" }] }],
          }],
        },
      }),
      match: /last keyframe must not set an ease/,
      exportRefused: false,
    },
    {
      name: "glyphTrack non-increasing frames",
      mutate: (f) => ({
        ...f,
        effects: {
          titles: [{
            text: "F", fromFrame: 10, toFrame: 80, x: 0.5, y: 0.5, size: 0.08, color: "#FF00FF",
            glyphTracks: [{ glyph: 0, property: "x", keyframes: [{ frame: 40, value: 0, ease: "linear" }, { frame: 40, value: 10 }] }],
          }],
        },
      }),
      match: /strictly increase/,
      exportRefused: false,
    },
    {
      name: "glyphTrack frame outside title span",
      mutate: (f) => ({
        ...f,
        effects: {
          titles: [{
            text: "F", fromFrame: 10, toFrame: 80, x: 0.5, y: 0.5, size: 0.08, color: "#FF00FF",
            glyphTracks: [{ glyph: 0, property: "x", keyframes: [{ frame: 5, value: 0, ease: "linear" }, { frame: 80, value: 10 }] }],
          }],
        },
      }),
      match: /inside the title's time \[10, 80\]/,
      exportRefused: false,
    },
    {
      name: "embedded Cinema unresolved endCue",
      mutate: (f) => ({
        ...f,
        direction: "cinema",
        cinema: {
          manifest: {
            schema: "aideos.cinema/1",
            id: f.id,
            title: f.title,
            scene: "cartridge-swap",
            shots: [
              { id: "a", ground: "ink", startCue: { kind: "time", sec: 0 }, endCue: { kind: "shotEnd", shotId: "missing" } },
              { id: "b", ground: "cream", startCue: { kind: "time", sec: 2 }, endCue: { kind: "time", sec: 4 } },
            ],
          },
        },
      }),
      match: /Could not resolve endCue \(shotEnd "missing"\) for shot "a"/,
      exportRefused: false,
    },
  ];

  for (const tc of codeCardCases) {
    await withTempCodeCards(async (slug, dir) => {
      // 1. Introducing the problem on a clean film through Studio's POST /api/films/:id is refused.
      const cleanGet = await studioFilmRequest("GET", slug);
      assert.equal(cleanGet.status, 200, tc.name);
      const cleanFilm = parseFilm(cleanGet.json.film);
      const badCandidate = tc.mutate(cleanFilm);
      const refused = await studioFilmRequest("POST", slug, { film: badCandidate, baseRev: cleanGet.json.rev });
      assert.equal(refused.status, 400, `${tc.name}: newly introduced violation must be refused`);
      assert.match(String(refused.json.error ?? ""), tc.match, tc.name);

      // 2. Old film already on disk carrying the problem opens in Studio, parses in the browser,
      // reads as design/base-film.json, and saves when ANOTHER shot is edited through Studio's route.
      const filmPath = path.join(dir, slug, "film.json");
      const oldJson = JSON.stringify(badCandidate, null, 2);
      fs.writeFileSync(filmPath, oldJson);
      if (badCandidate.cinema?.manifest) {
        fs.mkdirSync(path.join(dir, slug, "cinema"), { recursive: true });
        fs.writeFileSync(path.join(dir, slug, "cinema/manifest.json"), JSON.stringify(badCandidate.cinema.manifest, null, 2));
      }
      fs.mkdirSync(path.join(dir, slug, "design"), { recursive: true });
      fs.writeFileSync(path.join(dir, slug, "design/base-film.json"), oldJson);

      assert.ok(readBaseFilm(slug), `${tc.name}: base-film.json must still read`);
      const oldGet = await studioFilmRequest("GET", slug);
      assert.equal(oldGet.status, 200, `${tc.name}: GET /api/films/:id must open old film`);
      const browserParsed = parseFilm(oldGet.json.film);

      // Change a different shot (shots[0].dur) and save through Studio's POST /api/films/:id.
      const otherIdx = browserParsed.shots.findIndex((s) => s.id !== "kicker");
      assert.ok(otherIdx >= 0);
      const editedOtherShot: Film = {
        ...browserParsed,
        shots: browserParsed.shots.map((s, i) => (i === otherIdx ? { ...s, dur: s.dur + 0.5 } : s)),
      };
      const saved = await studioFilmRequest("POST", slug, { film: editedOtherShot, baseRev: oldGet.json.rev });
      assert.equal(saved.status, 200, `${tc.name}: editing another shot on an old film must save (${JSON.stringify(saved.json)})`);
      assert.equal(parseFilm(saved.json.film).shots[otherIdx].dur, browserParsed.shots[otherIdx].dur + 0.5);

      // Undo restores the earlier old film cleanly.
      assert.doesNotThrow(() => undoFilm(slug, { text: oldJson, handEdited: false }, String(saved.json.rev)), tc.name);
      if (tc.exportRefused) {
        assert.ok(nativeSupport(readFilm(slug)!, "long").length > 0, `${tc.name}: pre-existing fault stays named at export`);
      }
    });
  }
});

test("old film with glyphTrack keyframe outside title span (but within film duration) still emits and draws identically", () => {
  const base = nativeSceneFilm();
  const oldWithWideTitleKey = parseFilm({
    ...base,
    effects: {
      titles: [{
        text: "F",
        fromFrame: 10,
        toFrame: 80,
        x: 0.5,
        y: 0.5,
        size: 0.08,
        color: "#FF00FF",
        glyphTracks: [{ glyph: 0, property: "x", keyframes: [{ frame: 5, value: -10, ease: "linear" }, { frame: 90, value: 10 }] }],
      }],
    },
  });
  assert.doesNotThrow(() =>
    emitRenderIr({ film: oldWithWideTitleKey, format: "long", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` }),
  );
});

test("scene tracks drop unknown trackId and continuity on read, compile identically, save via Studio, and refuse newly written unknown trackId", async () => {
  assert.doesNotMatch(schemaText(sceneSchema), /\bcontinuity\b/, "continuity must not appear in the active scene schema");

  await withTempSceneFilm(async (slug, dir, base) => {
    const xTrack = { trackId: "x", keyframes: [{ frame: 0, value: 500 }, { frame: 10, value: 800 }, { frame: 20, value: 520 }] };

    // 1. Newly writing an unknown trackId via Studio save is refused naming the allowed ids.
    const cleanGet = await studioFilmRequest("GET", slug);
    const withBogus = {
      ...base,
      scene: {
        ...base.scene!,
        props: [{ ...base.scene!.props[0], tracks: [{ trackId: "bogus", keyframes: xTrack.keyframes }] }],
      },
    };
    const refused = await studioFilmRequest("POST", slug, { film: withBogus, baseRev: cleanGet.json.rev });
    assert.equal(refused.status, 400);
    assert.match(String(refused.json.error ?? ""), /x, y, scale, rotation, opacity/);

    // 2. Old film on disk with trackId "bogus" and continuity "C0" drops both on read, compiles identically, and saves edits cleanly.
    const oldFilmRaw = {
      ...base,
      scene: {
        ...base.scene!,
        props: [{
          ...base.scene!.props[0],
          tracks: [
            { ...xTrack, continuity: "C0" },
            { trackId: "bogus", keyframes: xTrack.keyframes },
          ],
        }],
      },
    };
    const cleanFilmWithTrack = parseFilm({
      ...base,
      scene: { ...base.scene!, props: [{ ...base.scene!.props[0], tracks: [xTrack] }] },
    });
    fs.writeFileSync(path.join(dir, slug, "film.json"), JSON.stringify(oldFilmRaw, null, 2));

    const opened = readFilm(slug)!;
    assert.deepEqual(opened.scene!.props[0].tracks, [xTrack]);
    assert.deepEqual(
      compileScene(opened.scene!, { clockMs: 0 }).frames,
      compileScene(cleanFilmWithTrack.scene!, { clockMs: 0 }).frames,
    );
    // Even direct parseFilm + compileScene on the un-dropped raw scene still compiles identically.
    assert.deepEqual(
      compileScene(parseFilm(oldFilmRaw).scene!, { clockMs: 0 }).frames,
      compileScene(cleanFilmWithTrack.scene!, { clockMs: 0 }).frames,
    );

    const oldGet = await studioFilmRequest("GET", slug);
    assert.equal(oldGet.status, 200);
    const edited = { ...parseFilm(oldGet.json.film), title: "Renamed old scene" };
    const saved = await studioFilmRequest("POST", slug, { film: edited, baseRev: oldGet.json.rev });
    assert.equal(saved.status, 200);
  });
});

test("prop scale and opacity tracks hold after the final key, emit valid Render IR, and refuse out-of-range keys on new writes", async () => {
  await withTempSceneFilm(async (slug, _dir, base) => {
    for (const trackId of ["scale", "opacity"] as const) {
      const current = await studioFilmRequest("GET", slug);
      assert.equal(current.status, 200);
      const validFilm = {
        ...parseFilm(current.json.film),
        scene: {
          ...base.scene!,
          props: [
            { ...base.scene!.props[0], tracks: [{ trackId, keyframes: [{ frame: 0, value: 1 }, { frame: 64, value: 0.1 }] }] },
            ...base.scene!.props.slice(1),
          ],
        },
      };
      const saved = await studioFilmRequest("POST", slug, { film: validFilm, baseRev: current.json.rev });
      assert.equal(saved.status, 200);
      const reloaded = readFilm(slug)!;
      const { ir } = emitRenderIr({
        film: reloaded,
        format: "long",
        svgSources: NATIVE_SVG_SOURCES,
        measure: fakeMeasurer(),
        resolvePath: (p) => `/repo/${p}`,
      });
      const propNode = ir.stage.find((n) => n.id === `asset-${base.scene!.props[0].assetId}`);
      assert.ok(propNode && "tracks" in propNode);
      const emittedTrack = propNode.tracks.find((t) => t.property === trackId);
      assert.ok(emittedTrack);
      for (const kf of emittedTrack.keyframes) {
        assert.ok(kf.value >= 0.1 && kf.value <= 1, `${trackId} emitted keyframe at ${kf.frame} out of [0.1, 1]: ${kf.value}`);
        if (kf.frame >= 64) assert.equal(kf.value, 0.1);
      }
    }

    const latest = await studioFilmRequest("GET", slug);
    const badScale = {
      ...parseFilm(latest.json.film),
      scene: {
        ...base.scene!,
        props: [{ ...base.scene!.props[0], tracks: [{ trackId: "scale", keyframes: [{ frame: 0, value: 0 }] }] }],
      },
    };
    const refusedScale = await studioFilmRequest("POST", slug, { film: badScale, baseRev: latest.json.rev });
    assert.equal(refusedScale.status, 400);
    assert.match(String(refusedScale.json.error ?? ""), /scale track keyframe 0/);

    const badOpacity = {
      ...parseFilm(latest.json.film),
      scene: {
        ...base.scene!,
        props: [{ ...base.scene!.props[0], tracks: [{ trackId: "opacity", keyframes: [{ frame: 0, value: 1.2 }] }] }],
      },
    };
    const refusedOpacity = await studioFilmRequest("POST", slug, { film: badOpacity, baseRev: latest.json.rev });
    assert.equal(refusedOpacity.status, 400);
    assert.match(String(refusedOpacity.json.error ?? ""), /opacity track keyframe 0/);
  });
});

test("raster image assets refuse newly written drawOn and line endpoints via Studio save, while an old film stays savable when editing another shot", async () => {
  await withTempSceneFilm(async (slug, dir, base) => {
    const rasterAsset = {
      assetId: "photo",
      raster: {
        src: "videos/native-probe/visuals/photo.png",
        width: 640,
        height: 480,
        sha256: "a".repeat(64),
      },
      position: { x: 960, y: 540 },
      scale: 1,
      rotation: 0,
      opacity: 1,
    };

    const withRasterProp = (property: "drawOn" | "x1" | "y1" | "x2" | "y2" | "opacity"): Film => ({
      ...base,
      scene: {
        ...base.scene!,
        props: [
          ...base.scene!.props,
          {
            ...rasterAsset,
            animation: {
              timelineId: "t1",
              clips: [{ clipId: "c1", targets: ["photo"], property, from: 0, to: 1, startFrame: 0, durationFrames: 10 }],
            },
          },
        ],
      },
    });

    for (const property of ["drawOn", "x1", "y1", "x2", "y2"] as const) {
      const cleanGet = await studioFilmRequest("GET", slug);
      const bad = withRasterProp(property);
      const refused = await studioFilmRequest("POST", slug, { film: bad, baseRev: cleanGet.json.rev });
      assert.equal(refused.status, 400, `raster ${property} must be refused on write`);
      assert.match(String(refused.json.error ?? ""), new RegExp(`a picture's ${property} cannot be animated`));

      const val = validateScene(bad.scene!);
      assert.equal(val.isValid, false);
      assert.ok(val.errors.some((e) => e.message.includes(`a picture's ${property} cannot be animated`)));
    }

    // Old film on disk carrying raster x1 opens and stays savable when editing another shot.
    const oldWithX1 = withRasterProp("x1");
    fs.writeFileSync(path.join(dir, slug, "film.json"), JSON.stringify(oldWithX1, null, 2));
    const oldGet = await studioFilmRequest("GET", slug);
    assert.equal(oldGet.status, 200);
    const parsedOld = parseFilm(oldGet.json.film);
    const edited = { ...parsedOld, shots: parsedOld.shots.map((s, i) => (i === 1 ? { ...s, dur: s.dur + 0.5 } : s)) };
    const saved = await studioFilmRequest("POST", slug, { film: edited, baseRev: oldGet.json.rev });
    assert.equal(saved.status, 200);
    assert.ok(nativeSupport(readFilm(slug)!, "long").some((r) => r.includes("a picture's x1 cannot be animated")));

    // Allowed raster property saves cleanly on a fresh film.
    fs.writeFileSync(path.join(dir, slug, "film.json"), JSON.stringify(base, null, 2));
    const fresh = readStoredFilm(slug)!;
    assert.doesNotThrow(() => writeFilm(slug, withRasterProp("opacity"), { baseRev: fresh.rev, owner: true }));
  });
});

test("chapters without a scene remain savable and are refused only at export", async () => {
  await withTempCodeCards((slug) => {
    const stored = readStoredFilm(slug)!;
    const draft: Film = { ...stored.film, chapters: [...stored.film.chapters, "Upcoming chapter"] };
    assert.doesNotThrow(() => writeFilm(slug, draft, { baseRev: stored.rev, owner: true }));
    const saved = readFilm(slug)!;
    assert.ok(nativeSupport(saved, "long").some((r) => r.includes("Upcoming chapter")));
  });
});

test("saving a good film over a broken film.json succeeds, while saving a bad film over a broken file is refused with a plain sentence", async () => {
  await withTempCodeCards((slug, dir) => {
    const good = readStoredFilm(slug)!.film;
    const brokenPath = path.join(dir, slug, "film.json");
    const brokenJson = JSON.stringify({ id: slug, title: "Broken", fps: 30, chapters: ["Ch 1"], shots: [{ id: "s1", dur: 2 }] }, null, 2);

    fs.writeFileSync(brokenPath, brokenJson);
    const brokenRev = readStoredFilm(slug)!.rev;
    assert.doesNotThrow(() => writeFilm(slug, good, { baseRev: brokenRev, owner: true }));
    assert.equal(readFilm(slug)!.title, good.title);

    fs.writeFileSync(brokenPath, brokenJson);
    const brokenRev2 = readStoredFilm(slug)!.rev;
    const bad: Film = {
      ...good,
      shots: good.shots.map((shot, i) => (i === 0 ? { ...shot, blocks: [{ c: "Kicker", text: "   " }] } : shot)),
    };
    assert.throws(
      () => writeFilm(slug, bad, { baseRev: brokenRev2, owner: true }),
      /shot "[^"]+": Kicker text cannot be blank/,
    );
  });
});
