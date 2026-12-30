/**
 * File Description: Regression tests for film write-time input rules (blank block text, rectangular MatrixGrid, required AnalogyInset src, title glyphTrack keyframe ease/order/range, scene trackId and retired continuity, raster image clip properties) and old-film read compatibility.
 * Inputs and outputs: synthetic film fixtures and temporary packages -> assertions on writeFilm/parseFilm refusals, readFilm compatibility, and compileScene parity.
 * Used by: bun test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import "./testSupport/fixtureVideosDir";
import { parseFilm, type Film } from "../src/dl/schema";
import { compileScene } from "../src/dl/scene/compile";
import { sceneSchema } from "../src/dl/scene/schema";
import { validateScene } from "../src/dl/scene/validateScene";
import { readFilm, readStoredFilm, writeFilm } from "./pipeline/filmStore";
import { nativeSupport } from "./renderIr/emitSupport";
import { schemaText } from "./schemaText";
import { nativeSceneFilm } from "./testSupport/nativeSceneFilm";

// Runs a callback against a temporary AIDEOS_VIDEOS_DIR containing a copy of `code-cards`.
function withTempCodeCards<T>(fn: (slug: string, dir: string) => T): T {
  const prev = process.env.AIDEOS_VIDEOS_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-input-rules-"));
  const slug = "code-cards";
  const src = path.resolve("backend/testSupport/fixtures/packages/code-cards");
  fs.cpSync(src, path.join(dir, slug), { recursive: true });
  process.env.AIDEOS_VIDEOS_DIR = dir;
  try {
    return fn(slug, dir);
  } finally {
    if (prev === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("blank block text, uneven MatrixGrid, and source-less AnalogyInset are refused on write while old files still open", () => {
  withTempCodeCards((slug, dir) => {
    const stored = readStoredFilm(slug)!;
    const withBlock = (block: unknown): Film => ({
      ...stored.film,
      shots: stored.film.shots.map((shot, i) => (i === 0 ? { ...shot, blocks: [block as Film["shots"][number]["blocks"][number]] } : shot)),
    });

    const invalidCases: Array<{ name: string; block: unknown; match: RegExp }> = [
      { name: "blank Kicker", block: { c: "Kicker", text: "   " }, match: /cannot be blank/ },
      { name: "blank CodeBlock", block: { c: "CodeBlock", code: " \n\t " }, match: /cannot be blank/ },
      { name: "whitespace-only ProgressBar label", block: { c: "ProgressBar", value: 0.5, label: "   " }, match: /white space/ },
      { name: "uneven MatrixGrid", block: { c: "MatrixGrid", values: [[0, 1], [0, 1, 0]] }, match: /same number of columns/ },
      { name: "source-less AnalogyInset", block: { c: "AnalogyInset", caption: "Hi", fullScreenHero: true }, match: /AnalogyInset/ },
    ];

    for (const { name, block, match } of invalidCases) {
      assert.throws(
        () => writeFilm(slug, withBlock(block), { baseRev: stored.rev, owner: true }),
        match,
        `${name} must be refused on write`,
      );
    }

    // An old film already on disk carrying these shapes still opens via readFilm.
    const legacyRaw = withBlock({ c: "MatrixGrid", values: [[0, 1], [0, 1, 0]] });
    fs.writeFileSync(path.join(dir, slug, "film.json"), JSON.stringify(legacyRaw));
    const opened = readFilm(slug);
    assert.ok(opened);
    assert.equal(opened.shots[0].blocks[0].c, "MatrixGrid");
  });
});

test("film.effects.titles glyphTracks keyframes require ease before last, ascending frames, and frames within title span", () => {
  const base = parseFilm(readFilm("code-cards")!);
  const withTitle = (keyframes: Array<{ frame: number; value: number; ease?: "linear" | "hold" }>) => ({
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
        glyphTracks: [{ glyph: 0, property: "x" as const, keyframes }],
      }],
    },
  });

  // Valid keyframes parse cleanly.
  assert.doesNotThrow(() => parseFilm(withTitle([
    { frame: 10, value: -90, ease: "linear" },
    { frame: 60, value: 90, ease: "hold" },
    { frame: 80, value: -60 },
  ])));

  // Missing ease on a non-last keyframe.
  assert.throws(
    () => parseFilm(withTitle([
      { frame: 10, value: -90, ease: "linear" },
      { frame: 60, value: 90 },
      { frame: 80, value: -60 },
    ])),
    /every keyframe except the last must set an ease/,
  );

  // Ease present on the last keyframe.
  assert.throws(
    () => parseFilm(withTitle([
      { frame: 10, value: -90, ease: "linear" },
      { frame: 80, value: -60, ease: "linear" },
    ])),
    /last keyframe must not set an ease/,
  );

  // Non-increasing frames.
  assert.throws(
    () => parseFilm(withTitle([
      { frame: 40, value: 0, ease: "linear" },
      { frame: 40, value: 10 },
    ])),
    /strictly increase/,
  );

  // Frame outside title [fromFrame, toFrame].
  assert.throws(
    () => parseFilm(withTitle([
      { frame: 5, value: 0, ease: "linear" },
      { frame: 80, value: 10 },
    ])),
    /inside the title's time \[10, 80\]/,
  );
  assert.throws(
    () => parseFilm(withTitle([
      { frame: 10, value: 0, ease: "linear" },
      { frame: 81, value: 10 },
    ])),
    /inside the title's time \[10, 80\]/,
  );
});

test("scene tracks restrict trackId to drawn properties and retire continuity while old films still open and draw identically", () => {
  assert.doesNotMatch(schemaText(sceneSchema), /\bcontinuity\b/, "continuity must not appear in the active scene schema");

  const base = nativeSceneFilm();
  const track = { trackId: "x" as const, keyframes: [{ frame: 0, value: 500 }, { frame: 10, value: 800 }, { frame: 20, value: 520 }] };

  // Unknown trackId is refused on write and in validateScene, naming the allowed ids.
  const withBogus = {
    ...base,
    scene: {
      ...base.scene!,
      props: [{ ...base.scene!.props[0], tracks: [{ trackId: "bogus", keyframes: track.keyframes }] }],
    },
  };
  assert.throws(() => parseFilm(withBogus), /x, y, scale, rotation, opacity/);
  const validation = validateScene(withBogus.scene as unknown as NonNullable<Film["scene"]>);
  assert.equal(validation.isValid, false);
  assert.ok(validation.errors.some((e) => e.message.includes("x, y, scale, rotation, opacity")));

  // Legacy continuity is stripped on parse/read and produces the exact same compiled frames as a clean track.
  const cleanFilm = parseFilm({
    ...base,
    scene: { ...base.scene!, props: [{ ...base.scene!.props[0], tracks: [track] }] },
  });
  const legacyFilm = parseFilm({
    ...base,
    scene: { ...base.scene!, props: [{ ...base.scene!.props[0], tracks: [{ ...track, continuity: "C0" }] }] },
  });
  assert.equal("continuity" in legacyFilm.scene!.props[0].tracks![0], false);
  assert.deepEqual(
    compileScene(legacyFilm.scene!, { clockMs: 0 }).frames,
    compileScene(cleanFilm.scene!, { clockMs: 0 }).frames,
  );
});

test("raster image assets refuse drawOn and line endpoint animation clips on write", () => {
  const base = nativeSceneFilm();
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

  for (const property of ["drawOn", "x1", "y1", "x2", "y2"] as const) {
    const candidate = {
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
    };
    assert.throws(
      () => parseFilm(candidate),
      new RegExp(`a picture's ${property} cannot be animated`),
      `raster clip property ${property} must be refused on write`,
    );
    const val = validateScene(candidate.scene as unknown as NonNullable<Film["scene"]>);
    assert.equal(val.isValid, false);
    assert.ok(val.errors.some((e) => e.message.includes(`a picture's ${property} cannot be animated`)));
  }

  // Allowed raster properties still parse cleanly.
  assert.doesNotThrow(() => parseFilm({
    ...base,
    scene: {
      ...base.scene!,
      props: [
        ...base.scene!.props,
        {
          ...rasterAsset,
          animation: {
            timelineId: "t1",
            clips: [{ clipId: "c1", targets: ["photo"], property: "opacity", from: 0, to: 1, startFrame: 0, durationFrames: 10 }],
          },
        },
      ],
    },
  }));
});

test("chapters without a scene remain savable and are refused only at export", () => {
  withTempCodeCards((slug) => {
    const stored = readStoredFilm(slug)!;
    const draft: Film = { ...stored.film, chapters: [...stored.film.chapters, "Upcoming chapter"] };
    assert.doesNotThrow(() => writeFilm(slug, draft, { baseRev: stored.rev, owner: true }));
    const saved = readFilm(slug)!;
    assert.ok(nativeSupport(saved, "long").some((r) => r.includes("Upcoming chapter")));
  });
});
