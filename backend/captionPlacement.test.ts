/**
 * File Description: Behavioral contracts for owner-placed captions and shared preview/export words.
 * Inputs and outputs: fixture films, placements and gestures -> geometry and persistence assertions.
 * Used by: npm test.
 */
import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { parseFilm } from "../src/dl/schema";
import type { Scene } from "../src/dl/scene/types";
import { captionWordsForFilm } from "../src/dl/captionsParser";
import { buildTimeline, shotAt } from "../src/dl/camera";
import { checkCaptionPlacements } from "./designCheck/captionPlacement";
import {
  REEL_CAPTION_SAFE_ZONE,
  subtitleCardBottom,
  subtitleCardHeight as captionCardHeight,
} from "../src/dl/fullScreenHeroLayout";
import {
  DEFAULT_CAPTION_PLACEMENT_BY_FORMAT,
  resolveCaptionPlacement,
  dragCaption,
  resizeCaption,
  carryCaptionPlacement,
  setCaptionPlacement,
  captionCardRect,
  CAPTION_FRAMES,
  resolveCaptionCardWidth,
  MIN_CAPTION_WIDTH,
} from "../src/dl/captionPlacement";
import { applyCaptionPlacementDraft } from "./designCheck/captionPlacement";
import { buildCaptionPhrases, captionPhraseAtFrame, fitCaptionWordToRow, captionWordRows } from "../src/dl/captionPhrases";
import {
  convertFilmToLayeredFilm,
  convertLayeredFilmToFilm,
} from "../src/dl/convertFilm";
const base = parseFilm(
  JSON.parse(fs.readFileSync("examples/hello-scene/film.json", "utf8")),
);
const top = { x: 0.5, y: 0.2, w: 0.7, locked: false };
// Keeps auto-width cards shrink-to-content and reserves the default envelope for geometry.
test("auto width keeps legacy sizing while explicit w 0.86 uses the fixed card", () => {
  const implicit = resolveCaptionPlacement(base, "long");
  assert.equal(implicit.w, undefined);
  const implicitSizing = resolveCaptionCardWidth(implicit, 1920);
  assert.equal(implicitSizing.fixed, false);
  assert.equal(implicitSizing.width, 1920 * 0.86);
  assert.equal(captionCardRect("long", 1920, 1080, implicit).w, implicitSizing.width);
  const explicit = resolveCaptionPlacement({ ...base, captionPlacement: { long: { ...top, w: 0.86 } } }, "long");
  const sizing = resolveCaptionCardWidth(explicit, 1920);
  assert.equal(sizing.fixed, true);
  assert.equal(sizing.width, 1920 * 0.86);
  assert.equal(captionCardRect("long", 1920, 1080, explicit).w, sizing.width);
  assert.equal(sizing.innerWidth, sizing.width - 58);
});
// Keeps first saves auto-sized for locking, moving and selecting shot scope.
test("first saves retain absent auto width while explicit resize enforces format minimums", () => {
  for (const format of ["long", "reel"] as const) {
    const frameWidth = format === "long" ? 1920 : 1080;
    const implicit = resolveCaptionPlacement(base, format);
    const locked = setCaptionPlacement(base, {
      format,
      scope: { kind: "film" },
      placement: { ...implicit, locked: true },
      owner: true,
    });
    assert.equal(resolveCaptionPlacement(locked, format).w, undefined);
    assert.equal(parseFilm(locked).captionPlacement?.[format]?.w, undefined);
    assert.equal(
      checkCaptionPlacements(locked).some((finding) => finding.rule === "caption-placement" && finding.severity === "error"),
      false,
    );

    const moved = setCaptionPlacement(base, {
      format,
      scope: { kind: "film" },
      placement: dragCaption({
        placement: implicit,
        format,
        dx: frameWidth * 0.01,
        dy: 0,
        scale: 1,
        snap: false,
      }),
      owner: true,
    });
    assert.equal(resolveCaptionPlacement(moved, format).w, undefined);

    const shot = setCaptionPlacement(base, {
      format,
      scope: { kind: "shot", shotId: base.shots[0].id },
      placement: implicit,
      owner: true,
    });
    assert.equal(resolveCaptionPlacement(shot, format, base.shots[0].id).w, undefined);

    const resized = resizeCaption({
      placement: implicit,
      format,
      edge: "right",
      dx: -frameWidth,
      scale: 1,
      snap: false,
    });
    assert.equal(resized.w, MIN_CAPTION_WIDTH[format]);
    for (const w of [0, 0.01]) {
      const explicit = {
        ...base,
        captionPlacement: { [format]: { x: 0.5, y: 0.2, w, locked: false } },
      };
      const parsed = parseFilm(explicit);
      assert.equal(parsed.captionPlacement?.[format]?.w, w);
      const resolved = resolveCaptionPlacement(parsed, format);
      assert.equal(resolved.w, MIN_CAPTION_WIDTH[format]);
      assert.equal(resolved.x, 0.5);
      assert.equal(resolved.y, 0.2);
      assert.equal(captionCardRect(format, CAPTION_FRAMES[format].width, CAPTION_FRAMES[format].height, resolved).w, MIN_CAPTION_WIDTH[format] * CAPTION_FRAMES[format].width);
      const normalized = setCaptionPlacement(base, {
        format,
        scope: { kind: "film" },
        placement: explicit.captionPlacement[format],
        owner: true,
      });
      assert.equal(normalized.captionPlacement?.[format]?.w, MIN_CAPTION_WIDTH[format]);
    }
    const negative = { ...base, captionPlacement: { [format]: { x: 0.5, y: 0.2, w: -0.1, locked: false } } };
    assert.throws(() => parseFilm(negative));
    const aboveOne = { ...base, captionPlacement: { [format]: { x: 0.5, y: 0.2, w: 1.1, locked: false } } };
    assert.throws(() => parseFilm(aboveOne));
  }
});
// Restricts caption checks to server-loaded scene assets for the active package.
test("caption check applies draft placements to active disk film without body scene data", () => {
  const active = {
    ...base,
    id: "active-film",
    scene: { renderer: "svg", props: [{ assetId: "trusted" }] },
    captionPlacement: { long: top },
  } as typeof base;
  const request = {
    ...base,
    id: "active-film",
    scene: { renderer: "svg", props: [{ assetId: "body-injected" }] },
    captionPlacement: { long: { ...top, x: 0.4 } },
    shots: base.shots.map((shot, index) => ({
      ...shot,
      captionPlacement: index === 0 ? { long: { ...top, y: 0.3 } } : undefined,
    })),
  } as typeof base;
  const draft = applyCaptionPlacementDraft(request, active);
  assert.equal(draft.scene, active.scene);
  assert.equal(draft.title, active.title);
  assert.deepEqual(draft.captionPlacement, request.captionPlacement);
  assert.deepEqual(draft.shots[0].captionPlacement, request.shots[0].captionPlacement);
  assert.deepEqual(draft.shots[1].captionPlacement, active.shots[1].captionPlacement);
  assert.throws(() => applyCaptionPlacementDraft({ ...request, id: "other-film" }, active), /active film/);
});
// Keeps the legacy default and each format independent while resolving shot exceptions first.
test("caption resolver: defaults, format independence, shot precedence and lock", () => {
  assert.deepEqual(resolveCaptionPlacement(base, "long"), {
    x: 0.5,
    y: 0.78,
    locked: false,
    source: "default",
  });
  const film = {
    ...base,
    captionPlacement: { reel: top },
    shots: base.shots.map((s) => ({
      ...s,
      captionPlacement: { reel: { ...top, y: 0.4, locked: true } },
    })),
  };
  assert.equal(resolveCaptionPlacement(film, "long").source, "default");
  assert.equal(resolveCaptionPlacement(film, "reel").y, 0.2);
  assert.equal(resolveCaptionPlacement(film, "reel", film.shots[0].id).y, 0.4);
  assert.equal(
    resolveCaptionPlacement(film, "reel", film.shots[0].id).locked,
    true,
  );
});
// Parses placement fields instead of silently dropping them and rejects malformed hand edits.
test("schema retains both scopes and rejects invalid or unknown placement fields", () => {
  const film = {
    ...base,
    captionPlacement: { long: top },
    shots: base.shots.map((s) => ({ ...s, captionPlacement: { reel: top } })),
  };
  assert.deepEqual(parseFilm(film).captionPlacement, film.captionPlacement);
  assert.deepEqual(parseFilm(film).shots[0].captionPlacement, { reel: top });
  assert.throws(() =>
    parseFilm({ ...base, captionPlacement: { reel: { ...top, y: 1.1 } } }),
  );
  assert.throws(() =>
    parseFilm({
      ...base,
      captionPlacement: { reel: { ...top, surprise: true } },
    }),
  );
});
// Exercises scaled pointer movement, edge-anchored resize, snapping and safe limits.
test("move and resize use composition coordinates and preserve the opposite edge", () => {
  const moved = dragCaption({
    placement: top,
    format: "long",
    dx: 96,
    dy: 54,
    scale: 0.5,
    snap: false,
  });
  assert.equal(moved.x, 0.6);
  assert.ok(Math.abs(moved.y - 0.3) < 1e-9);
  const resized = resizeCaption({
    placement: top,
    format: "long",
    edge: "right",
    dx: -96,
    scale: 0.5,
    snap: false,
  });
  assert.ok(resized.w !== undefined);
  assert.ok(Math.abs(resized.x - resized.w / 2 - (top.x - top.w / 2)) < 1e-9);
  const clamped = dragCaption({
    placement: top,
    format: "reel",
    dx: 10000,
    dy: 10000,
    scale: 1,
    snap: false,
  });
  const rect = captionCardRect("reel", 1080, 1920, clamped, 2);
  // Captain's reel caption safe-zone rule: keep card inside x 6-84% and bottom <= 60% (default y = 0.50).
  assert.ok(rect.x >= 1080 * REEL_CAPTION_SAFE_ZONE.left - 1e-6 && rect.x + rect.w <= 1080 * REEL_CAPTION_SAFE_ZONE.right + 1e-6);
  assert.ok(clamped.y >= REEL_CAPTION_SAFE_ZONE.defaultY);
  assert.ok(rect.y + rect.h <= 1920 * REEL_CAPTION_SAFE_ZONE.bottom + 1e-6);
  const snapped = dragCaption({
    placement: { ...top, x: 0.49 },
    format: "long",
    dx: 0,
    dy: 0,
    scale: 1,
    snap: true,
  });
  assert.equal(snapped.x, 0.49);
  const vertical = dragCaption({
    placement: { ...top, x: 0.51, y: 0.44 },
    format: "long",
    dx: 0,
    dy: 8,
    scale: 1,
    snap: true,
  });
  assert.equal(vertical.x, 0.51);
  const unchangedResize = resizeCaption({
    placement: { ...top, w: 0.85 },
    format: "long",
    edge: "right",
    dx: 0,
    scale: 1,
    snap: true,
  });
  assert.equal(unchangedResize.w, 0.85);
});

// Keeps legacy phrase tails while preventing an explicitly placed phrase from overlapping its successor.
test("default phrases keep the legacy tail and placed phrases stop at the next phrase", () => {
  const words = [
    { text: "hello,", startFrame: 0, endFrame: 10 },
    { text: "world", startFrame: 11, endFrame: 20 },
  ];
  const build = (placement: ReturnType<typeof resolveCaptionPlacement>) =>
    buildCaptionPhrases({
      words,
      fps: 30,
      width: 1920,
      placementAt: () => placement,
      measure: () => 100,
    });
  const legacy = build(resolveCaptionPlacement(base, "long"));
  assert.equal(legacy[0].endFrame, 18);
  assert.equal(captionPhraseAtFrame(legacy, 15)?.words[0].text, "hello,");
  const placed = build({ ...top, source: "film" });
  assert.equal(placed[0].endFrame, 10);
  assert.equal(captionPhraseAtFrame(placed, 11)?.words[0].text, "world");
  const defaultToPlaced = buildCaptionPhrases({
    words,
    fps: 30,
    width: 1920,
    placementAt: (frame) =>
      frame === 0
        ? resolveCaptionPlacement(base, "long")
        : { ...top, source: "shot" },
    measure: () => 100,
  });
  assert.equal(defaultToPlaced[0].endFrame, 10);
  assert.equal(captionPhraseAtFrame(defaultToPlaced, 11)?.placement.source, "shot");
});

// Keeps the visible phrase overlay and shot-only edit target on its phrase-start shot across a cut.
test("shot caption scope targets the phrase owner across a shot cut", () => {
  const nextShotPlacement = { ...top, y: 0.6 };
  const film = {
    ...base,
    shots: base.shots.slice(0, 2).map((shot, index) => ({
      ...shot,
      captionPlacement: index === 1 ? { long: nextShotPlacement } : undefined,
    })),
  };
  const timeline = buildTimeline(film);
  const playhead = timeline[0].to + 1;
  const phraseStart = timeline[0].to - 2;
  const phraseShotId = shotAt(timeline, phraseStart).shot.id;
  const playheadShotId = shotAt(timeline, playhead).shot.id;
  const phrase = buildCaptionPhrases({
    words: [{ text: "crossing", startFrame: phraseStart, endFrame: playhead + 2 }],
    fps: film.fps,
    width: 1920,
    placementAt: (frame) => resolveCaptionPlacement(film, "long", shotAt(timeline, frame).shot.id),
    measure: () => 100,
  })[0];
  assert.equal(phraseShotId, film.shots[0].id);
  assert.equal(playheadShotId, film.shots[1].id);
  assert.equal(phrase.startFrame < playhead && playhead <= phrase.endFrame, true);
  assert.equal(phrase.placement.source, "default");

  const next = setCaptionPlacement(film, {
    format: "long",
    scope: { kind: "shot", shotId: phraseShotId },
    placement: top,
    owner: true,
  });
  assert.deepEqual(next.shots[0].captionPlacement?.long, top);
  assert.deepEqual(next.shots[1].captionPlacement?.long, nextShotPlacement);
});

// Keeps the approved format default y reachable when dragging down in either output format (captain's reel safe-zone rule).
test("bottom clamp never pushes a drag above the approved default position", () => {
  for (const format of ["long", "reel"] as const) {
    const frame = CAPTION_FRAMES[format];
    const defaultY = DEFAULT_CAPTION_PLACEMENT_BY_FORMAT[format].y;
    const moved = dragCaption({
      placement: { ...resolveCaptionPlacement(base, format), y: defaultY },
      format,
      dx: 0,
      dy: 1,
      scale: 1,
      snap: false,
    });
    assert.ok(moved.y >= defaultY, `${format}: ${moved.y}`);
    assert.ok(moved.y <= 1 - 96 / frame.height);
    if (format === "reel") {
      assert.ok(moved.y + captionCardHeight(frame.width, frame.height) / frame.height <= REEL_CAPTION_SAFE_ZONE.bottom + 1e-9);
    }
  }
});

test("owner saves preserve unchanged positions while agent and movement writes clamp", () => {
  for (const format of ["long", "reel"] as const) {
    const expectedDefault = DEFAULT_CAPTION_PLACEMENT_BY_FORMAT[format];
    const initial = resolveCaptionPlacement(base, format);
    const locked = setCaptionPlacement(base, {
      format,
      scope: { kind: "film" },
      placement: { ...initial, locked: true },
      owner: true,
    });
    assert.equal(locked.captionPlacement?.[format]?.x, expectedDefault.x);
    assert.equal(locked.captionPlacement?.[format]?.y, expectedDefault.y);
    assert.equal(resolveCaptionPlacement(locked, format).x, expectedDefault.x);
    assert.equal(resolveCaptionPlacement(locked, format).y, expectedDefault.y);

    const shotId = base.shots[0].id;
    const scoped = setCaptionPlacement(locked, {
      format,
      scope: { kind: "shot", shotId },
      placement: resolveCaptionPlacement(locked, format, shotId),
      owner: true,
    });
    assert.equal(scoped.shots[0].captionPlacement?.[format]?.x, expectedDefault.x);
    assert.equal(scoped.shots[0].captionPlacement?.[format]?.y, expectedDefault.y);
    assert.equal(resolveCaptionPlacement(scoped, format, shotId).x, expectedDefault.x);
    assert.equal(resolveCaptionPlacement(scoped, format, shotId).y, expectedDefault.y);

    const moved = dragCaption({
      placement: initial,
      format,
      dx: format === "long" ? 1920 : 1080,
      dy: format === "long" ? 1080 : 1920,
      scale: 1,
      snap: false,
    });
    const movedSave = setCaptionPlacement(base, {
      format,
      scope: { kind: "film" },
      placement: moved,
      owner: true,
    });
    assert.equal(movedSave.captionPlacement?.[format]?.x, moved.x);
    assert.equal(movedSave.captionPlacement?.[format]?.y, moved.y);

    const agentSave = setCaptionPlacement(base, {
      format,
      scope: { kind: "film" },
      placement: { ...initial, x: 0.99, y: 0.99 },
      owner: false,
    });
    assert.notEqual(agentSave.captionPlacement?.[format]?.x, 0.99);
    assert.notEqual(agentSave.captionPlacement?.[format]?.y, 0.99);
  }
});

test("explicit default width is clamped while absent width stays auto", () => {
  const implicit = resolveCaptionPlacement(base, "reel");
  const explicit = setCaptionPlacement(base, {
    format: "reel",
    scope: { kind: "film" },
    owner: true,
    placement: {
      x: 0.5,
      y: 0.78,
      w: 0.86,
      locked: false,
    },
  });
  const fixed = resolveCaptionPlacement({
    ...base,
    captionPlacement: explicit.captionPlacement,
  }, "reel");
  // Captain's reel caption safe-zone rule: default reel centre is 0.45 (x 6-84%).
  assert.equal(implicit.x, REEL_CAPTION_SAFE_ZONE.centerX);
  assert.equal(implicit.w, undefined);
  assert.notEqual(fixed.w, 0.86);
  assert.equal(explicit.captionPlacement?.reel?.w, fixed.w);
});

test("caption editor shot selection follows the visible timeline and saves source shot id", () => {
  assert.ok(base.shots.length > 1);
  const firstShotId = base.shots[0].id;
  const visibleShotId = base.shots[1].id;
  const hiddenLayerId = "layer-animation-hidden-test";
  const layered = convertFilmToLayeredFilm(base);
  const hiddenLayer = {
    id: hiddenLayerId,
    number: 11,
    label: "Hidden first shot",
    locked: false,
    hidden: true,
    muted: false,
    height: 76,
  };
  const renderFilm = convertLayeredFilmToFilm(
    {
      ...layered,
      layers: [...layered.layers, hiddenLayer],
      clips: layered.clips
        .map((clip) =>
          clip.id === `clip-anim-${firstShotId}`
            ? { ...clip, layerId: hiddenLayerId }
            : clip,
        )
        .filter((clip) => clip.layerId !== hiddenLayerId),
    },
    base,
  );
  const previewTimeline = buildTimeline(renderFilm);
  assert.deepEqual(
    previewTimeline.map((timed) => timed.shot.id),
    base.shots.slice(1).map((shot) => shot.id),
  );
  const phrase = buildCaptionPhrases({
    words: [{ text: "Visible", startFrame: 0, endFrame: 12 }],
    fps: base.fps,
    width: CAPTION_FRAMES.long.width,
    placementAt: (frame) =>
      resolveCaptionPlacement(
        renderFilm,
        "long",
        shotAt(previewTimeline, frame).shot.id,
      ),
    measure: () => 60,
  })[0];
  const targetShotId = shotAt(previewTimeline, phrase.startFrame).shot.id;
  assert.equal(targetShotId, visibleShotId);
  const sourceTimelineFilm = {
    ...base,
    captions: "WEBVTT\n\n00:00:06.200 --> 00:00:06.600\nVisible phrase\n",
    shots: [
      { ...base.shots[0], id: "hidden-a", dur: 6, position: 0, scriptText: "Hidden" },
      { ...base.shots[0], id: "source-b", dur: 6, position: 6, scriptText: "Source B", stage: "inset", captionPlacement: { long: { ...top, y: 0.5, w: 0.86 } } },
      { ...base.shots[0], id: "source-c", dur: 6, position: 12, scriptText: "Source C" },
    ],
  } as typeof base;
  const previewForCheck = {
    ...sourceTimelineFilm,
    shots: sourceTimelineFilm.shots.slice(1).map((shot, index) => ({
      ...shot,
      position: index * 6,
      stage: "none" as const,
      captionPlacement: undefined,
    })),
  } as typeof base;
  assert.equal(shotAt(buildTimeline(sourceTimelineFilm), 186).shot.id, "source-b");
  assert.equal(shotAt(buildTimeline(previewForCheck), 186).shot.id, "source-c");
  const collisionTarget = checkCaptionPlacements(
    sourceTimelineFilm,
    undefined,
    { format: "long", shotId: "source-c", frame: 186 },
    previewForCheck,
  );
  assert.ok(collisionTarget.some((finding) => finding.where === "CanvasGraph / long"));
  assert.ok(!collisionTarget.some((finding) => /overlaps the device inset/.test(finding.message)), JSON.stringify(collisionTarget));
  const positioned = setCaptionPlacement(sourceTimelineFilm, {
    format: "long",
    scope: { kind: "shot", shotId: "source-c" },
    placement: {
      ...resolveCaptionPlacement(sourceTimelineFilm, "long", "source-c"),
      y: 0.4,
    },
    owner: true,
  });
  assert.equal(positioned.shots[1].captionPlacement?.long?.y, 0.5);
  assert.equal(positioned.shots[2].captionPlacement?.long?.y, 0.4);
});

test("caption checks select the next shot in gaps and the final shot after the timeline", () => {
  const film = {
    ...base,
    captions: "WEBVTT\n\n00:00:01.500 --> 00:00:02.000\nA phrase\n",
    shots: [
      { ...base.shots[0], id: "gap-a", dur: 1, position: 0, scriptText: "First" },
      { ...base.shots[0], id: "gap-b", dur: 1, position: 2, scriptText: "Second", stage: "inset", captionPlacement: { long: { ...top, y: 0.5, w: 0.86 } } },
    ],
  } as typeof base;
  const gapFindings = checkCaptionPlacements(film, undefined, { format: "long", shotId: "gap-b", frame: 45 });
  assert.ok(gapFindings.some((finding) => finding.where === "shot gap-b / long" && /inset/.test(finding.message)), JSON.stringify(gapFindings));

  const afterFilm = { ...film, captions: "WEBVTT\n\n00:00:03.500 --> 00:00:04.000\nA phrase\n" };
  const afterFindings = checkCaptionPlacements(afterFilm, undefined, { format: "long", shotId: "gap-b", frame: 105 });
  assert.ok(afterFindings.some((finding) => finding.where === "shot gap-b / long" && /inset/.test(finding.message)), JSON.stringify(afterFindings));
});

// Keeps an untouched gesture axis fixed when safe-area clamping would otherwise shift it.
test("horizontal drag and width resize preserve the original vertical position", () => {
  const implicit = resolveCaptionPlacement(base, "long");
  assert.equal(dragCaption({ placement: implicit, format: "long", dx: 12, dy: 0, scale: 1, snap: false }).y, implicit.y);
  assert.equal(dragCaption({ placement: implicit, format: "long", dx: 0, dy: 12, scale: 1, snap: false }).x, implicit.x);
  assert.equal(resizeCaption({ placement: implicit, format: "long", edge: "right", dx: -12, scale: 1, snap: false }).y, implicit.y);
});
// Verifies rebuild carry-forward, owner reset and agent protection for locked placements.
test("rebuild and agent writes preserve locks while owners can reset them", () => {
  const previous = {
    ...base,
    captionPlacement: { long: { ...top, locked: true }, reel: top },
  };
  assert.deepEqual(
    carryCaptionPlacement(previous, base, { owner: false }).captionPlacement,
    previous.captionPlacement,
  );
  const changed = { ...base, captionPlacement: { long: { ...top, y: 0.4 } } };
  assert.equal(
    carryCaptionPlacement(previous, changed, { owner: false }).captionPlacement
      ?.long?.y,
    0.2,
  );
  const bypass = {
    ...base,
    shots: base.shots.map((s) => ({
      ...s,
      captionPlacement: { long: { ...top, y: 0.4 } },
    })),
  };
  assert.equal(
    resolveCaptionPlacement(
      carryCaptionPlacement(previous, bypass, { owner: false }),
      "long",
      base.shots[0].id,
    ).y,
    0.2,
  );
  assert.equal(
    carryCaptionPlacement(previous, base, { owner: true }).captionPlacement,
    undefined,
  );
  const unlocked = { ...base, captionPlacement: { long: top } };
  const movedFilm = { ...base, captionPlacement: { long: { ...top, y: 0.4 } } };
  assert.equal(
    carryCaptionPlacement(unlocked, movedFilm, { owner: false, agentEdit: true }).captionPlacement?.long?.y,
    0.4,
  );
  const unlockedShot = {
    ...base,
    shots: base.shots.map((shot, index) => index === 0 ? { ...shot, captionPlacement: { reel: top } } : shot),
  };
  const movedShot = {
    ...unlockedShot,
    shots: unlockedShot.shots.map((shot, index) => index === 0 ? { ...shot, captionPlacement: { reel: { ...top, y: 0.4 } } } : shot),
  };
  assert.equal(
    carryCaptionPlacement(unlockedShot, movedShot, { owner: false, agentEdit: true }).shots[0].captionPlacement?.reel?.y,
    0.4,
  );
  const lockedFilm = { ...unlocked, captionPlacement: { long: { ...top, locked: true } } };
  assert.equal(
    carryCaptionPlacement(lockedFilm, movedFilm, { owner: false, agentEdit: true }).captionPlacement?.long?.y,
    top.y,
  );
  const lockedShot = {
    ...base,
    shots: base.shots.map((shot, index) => index === 0
      ? { ...shot, captionPlacement: { reel: { ...top, locked: true } } }
      : shot),
  };
  const movedLockedShot = {
    ...lockedShot,
    shots: lockedShot.shots.map((shot, index) => index === 0
      ? { ...shot, captionPlacement: { reel: { ...top, y: 0.4 } } }
      : shot),
  };
  assert.equal(
    carryCaptionPlacement(lockedShot, movedLockedShot, { owner: false }).shots[0].captionPlacement?.reel?.y,
    top.y,
  );
  assert.equal(
    carryCaptionPlacement(lockedShot, movedLockedShot, { owner: false, agentEdit: true }).shots[0].captionPlacement?.reel?.y,
    top.y,
  );
  assert.throws(
    () =>
      setCaptionPlacement(previous, {
        format: "long",
        scope: { kind: "film" },
        placement: top,
        owner: false,
      }),
    /locked/i,
  );
});
// Keeps both fields through the actual timeline conversion boundary.
test("timeline round trip carries film and shot placement", () => {
  const film = {
    ...base,
    captionPlacement: { long: top },
    shots: base.shots.map((s) => ({ ...s, captionPlacement: { reel: top } })),
  };
  const next = convertLayeredFilmToFilm(convertFilmToLayeredFilm(film), film);
  assert.deepEqual(next.captionPlacement, film.captionPlacement);
  assert.deepEqual(
    next.shots[0].captionPlacement,
    film.shots[0].captionPlacement,
  );
});
// Makes caption on/off behavior identical for every preview and export caller.
test("shared caption words respect subtitles false and captions off", () => {
  assert.ok(captionWordsForFilm(base).length > 0);
  assert.deepEqual(captionWordsForFilm({ ...base, subtitles: false }), []);
  assert.deepEqual(captionWordsForFilm({ ...base, captions: "off" }), []);
});
// Includes inline word margins on both lines and the card borders in the measured height.
test("two-line card height includes word margins and borders", () => {
  // Worked by hand: font 45 px (4.2% of the 1080 short side), each row 45 * 1.35 line height + 8 px word margins = 68.75,
  // two rows 137.5, plus 12 px padding on each side and a 1 px border on each side: a 163.5 px card in both formats.
  // Long cards start at 78% of 1080 (842.4), reel cards at 50% of 1920 (960).
  assert.equal(subtitleCardBottom(1920, 1080, "long"), 842.4 + 163.5);
  assert.equal(subtitleCardBottom(1080, 1920, "reel"), 960 + 163.5);
});

// Uses real OCR geometry to recognize placed captions and reject a missing caption.
test("review recognizes a moved band without accepting text elsewhere", async () => {
  const { analyzeSample } = await import("./review/ocr");
  const rect = { x: 100, y: 200, w: 800, h: 160 };
  const words = ["Moved", "caption", "here"].map((text, i) => ({
    text,
    conf: 99,
    left: 140 + i * 160,
    top: 230,
    width: 120,
    height: 40,
  }));
  assert.equal(
    analyzeSample(words, null, 1920, 1080, 1, rect).hasCaption,
    true,
  );
  assert.equal(analyzeSample([], null, 1920, 1080, 1, rect).hasCaption, false);
  assert.equal(analyzeSample(words, null, 1920, 1080, 1).hasCaption, false);
});

// Pins a crossing phrase to its start shot, and narrows into shorter phrases at a fixed font size.
test("phrase layout keeps start placement across a cut and splits narrow cards", () => {
  const words = Array.from({ length: 7 }, (_, i) => ({
    text: "readable",
    startFrame: i * 10,
    endFrame: i * 10 + 9,
  }));
  const result = buildCaptionPhrases({
    words,
    fps: 30,
    width: 1920,
    placementAt: (frame) => ({ ...top, y: frame < 20 ? 0.2 : 0.6, w: 0.4 }),
    measure: () => 180,
  });
  assert.equal(result[0].placement.y, 0.2);
  assert.equal(captionPhraseAtFrame(result, 25)?.placement.y, 0.2);
  assert.ok(result.every((p) => p.words.length <= 6));
  assert.equal(result.flatMap((p) => p.words).length, words.length);
  assert.ok(result.slice(0, -1).every((phrase, i) => phrase.endFrame < result[i + 1].startFrame));
  assert.equal(captionPhraseAtFrame(result, result[1].startFrame)?.startFrame, result[1].startFrame);
});

// Checks current shot art against the card anchored by the phrase's first word.
test("full design check uses the phrase start placement against art in the next shot", () => {
  const film = {
    ...base,
    captions: "WEBVTT\n\n00:00:00.800 --> 00:00:01.300\nA phrase\n",
    shots: [
      { ...base.shots[0], id: "caption-origin", dur: 1, scriptText: "A phrase", captionPlacement: { long: top } },
      { ...base.shots[0], id: "art-shot", dur: 1, scriptText: "Next shot", captionPlacement: { long: { ...top, y: 0.6 } } },
    ],
  } as typeof base;
  const scene: Scene = {
    ...(base.scene as Scene),
    durationFrames: 60,
    audioDurationMs: 2000,
    props: [{
      ...base.scene!.props[0],
      position: { x: 960, y: 640 },
      scale: 1,
      animation: {
        timelineId: "enter-in-shot-b",
        clips: [{ clipId: "enter", targets: ["nodes"], property: "opacity", from: 0, to: 1, startFrame: 30, durationFrames: 1, easing: "linear" }],
      },
    }],
  };
  const findings = checkCaptionPlacements(film, scene);
  assert.ok(findings.some((finding) => finding.where === "shot caption-origin / long / nodes" && /frame 3[0-9]/.test(finding.message)), JSON.stringify(findings));
});

test("CanvasGraph placement reports that graph art needs manual review", () => {
  const graphFilm = { ...base, scene: undefined, captionPlacement: { long: top } };
  const findings = checkCaptionPlacements(graphFilm);
  assert.ok(findings.some((finding) =>
    finding.rule === "caption-placement" &&
    finding.severity === "warning" &&
    finding.where === "CanvasGraph / long" &&
    /not checked against CanvasGraph art/.test(finding.message),
  ), JSON.stringify(findings));
});

test("two-row caption tokens isolate neighboring words in both formats", () => {
  const longToken = "vectorquantizationcachemissrecovery";
  for (const format of ["long", "reel"] as const) {
    const width = format === "long" ? 1920 : 1080;
    const placement = { ...top, w: MIN_CAPTION_WIDTH[format], source: "film" as const };
    const innerWidth = resolveCaptionCardWidth(placement, width).innerWidth;
    const measure = (text: string) => text === longToken ? innerWidth + 80 : 60;
    const expectedMaxWidth = Math.min(innerWidth - 12, (innerWidth + 44) / 1.12);
    assert.deepEqual(fitCaptionWordToRow(longToken, innerWidth, measure), {
      kind: "fits",
      rowWidth: innerWidth,
      maxWidth: expectedMaxWidth,
    });
    assert.deepEqual(captionWordRows([
      { text: longToken, startFrame: 0, endFrame: 10 },
      { text: "next", startFrame: 11, endFrame: 20 },
    ], innerWidth, measure), [1]);
    const phrases = buildCaptionPhrases({
      words: [
        { text: "before", startFrame: 0, endFrame: 10 },
        { text: longToken, startFrame: 11, endFrame: 20 },
        { text: "next", startFrame: 21, endFrame: 30 },
      ],
      fps: 30,
      width,
      placementAt: () => placement,
      measure,
    });
    assert.deepEqual(
      phrases.map((phrase) => phrase.words.map((word) => word.text)),
      [["before"], [longToken], ["next"]],
    );
    assert.deepEqual(phrases[1].unfittableWords, []);
  }
});

test("unfittable caption words produce a named design warning", () => {
  const longToken = "x".repeat(200);
  const film = {
    ...base,
    scene: undefined,
    captions: `WEBVTT\n\n00:00:00.000 --> 00:00:00.700\n${longToken}`,
    captionPlacement: {
      long: { ...top, w: MIN_CAPTION_WIDTH.long },
    },
  };
  const finding = checkCaptionPlacements(film).find((entry) =>
    entry.rule === "caption-placement" &&
    entry.severity === "warning" &&
    entry.where === `shot ${base.shots[0].id} / long` &&
    entry.message.includes(longToken),
  );
  assert.ok(finding, "expected the design check to name the shot and impossible word");
});

// Rejects arbitrary filesystem paths at the geometry reader boundary.
test("caption geometry rejects absolute and traversing SVG sources", async () => {
  const path = await import("node:path");
  const { resolveCaptionSvgSource } = await import("./designCheck/insetRegion");
  assert.throws(() => resolveCaptionSvgSource("/etc/passwd.svg", "demo"), /only accepts package visuals SVG paths/);
  assert.throws(() => resolveCaptionSvgSource("examples/demo/visuals/../../../../etc/passwd.svg", "demo"), /only accepts package visuals SVG paths/);
  assert.throws(() => resolveCaptionSvgSource("examples/hello-scene/visuals/nodes.svg", "inset-stage"), /must belong to package/);
  const videosDir = fs.mkdtempSync(path.join(process.cwd(), ".caption-svg-scope-test-"));
  const packageDir = path.join(videosDir, "caption-scope-test");
  const otherPackageDir = path.join(videosDir, "other-package");
  const visualsDir = path.join(packageDir, "visuals");
  const priorVideosDir = process.env.AIDEOS_VIDEOS_DIR;
  fs.mkdirSync(packageDir, { recursive: true });
  fs.mkdirSync(path.join(otherPackageDir, "visuals"), { recursive: true });
  fs.writeFileSync(path.join(packageDir, "film.json"), "{}");
  fs.writeFileSync(path.join(otherPackageDir, "film.json"), "{}");
  fs.writeFileSync(path.join(otherPackageDir, "visuals", "private.svg"), '<svg><text id="other-film-secret">private label</text></svg>');
  fs.symlinkSync(path.join(otherPackageDir, "visuals"), visualsDir);
  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  try {
    assert.throws(
      () => resolveCaptionSvgSource("videos/caption-scope-test/visuals/private.svg", "caption-scope-test"),
      (error: Error) => {
        assert.match(error.message, /authorized package/);
        assert.doesNotMatch(error.message, /other-film-secret|private label/);
        return true;
      },
    );
  } finally {
    if (priorVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = priorVideosDir;
    fs.rmSync(videosDir, { recursive: true, force: true });
  }
});

// Disabled caption sources do not create a review region that unrelated text could satisfy.
test("caption review omits placement geometry when rendering is disabled", async () => {
  const { prepareCaptionReview } = await import("./review/captionRegion");
  const { analyzeSample } = await import("./review/ocr");
  const placed = { ...base, captionPlacement: { long: top } };
  const captionsOff = prepareCaptionReview({ ...placed, captions: "off" }, 1920, 1080);
  const subtitlesOff = prepareCaptionReview({ ...placed, subtitles: false }, 1920, 1080);
  assert.equal(captionsOff, null);
  assert.equal(subtitlesOff, null);
  const words = ["one", "two", "three"].map((text, index) => ({ text, left: 100 + index * 100, top: 900, width: 70, height: 45, conf: 95 }));
  assert.equal(analyzeSample(words, null, 1920, 1080, 1, captionsOff).hasCaption, false);
});

test("caption review reports measurement unavailability instead of a default region", async () => {
  const { prepareCaptionReview } = await import("./review/captionRegion");
  const longOnly = { ...base, captionPlacement: { long: { ...top, w: 0.86 } } };
  const unavailable = () => { throw new Error("Chrome unavailable"); };
  const result = prepareCaptionReview(
    longOnly,
    1920,
    1080,
    unavailable,
  );
  assert.deepEqual(result, { unavailable: "Chrome unavailable" });
  assert.equal(prepareCaptionReview(longOnly, 1080, 1920, unavailable), undefined);

  const reelOnly = { ...base, captionPlacement: { reel: { ...top, w: 0.7 } } };
  assert.deepEqual(prepareCaptionReview(reelOnly, 1080, 1920, unavailable), {
    unavailable: "Chrome unavailable",
  });
  assert.equal(prepareCaptionReview(reelOnly, 1920, 1080, unavailable), undefined);

  const shotOnly = {
    ...base,
    shots: base.shots.map((shot, index) => index === 0
      ? { ...shot, captionPlacement: { long: { ...top, w: 0.7 } } }
      : shot),
  };
  assert.deepEqual(prepareCaptionReview(shotOnly, 1920, 1080, unavailable), {
    unavailable: "Chrome unavailable",
  });
  assert.equal(prepareCaptionReview(shotOnly, 1080, 1920, unavailable), undefined);
});

test("caption review without dimensions is unavailable only when a placement exists", async () => {
  const { prepareCaptionReview } = await import("./review/captionRegion");
  assert.deepEqual(
    prepareCaptionReview({ ...base, captionPlacement: { long: top } }, undefined, undefined),
    { unavailable: "Output dimensions are required to review placed captions." },
  );
  assert.deepEqual(
    prepareCaptionReview({ ...base, captionPlacement: { reel: top } }, undefined, undefined),
    { unavailable: "Output dimensions are required to review placed captions." },
  );
  const shotPlacement = {
    ...base,
    shots: base.shots.map((shot, index) => index === 0
      ? { ...shot, captionPlacement: { reel: top } }
      : shot),
  };
  assert.deepEqual(
    prepareCaptionReview(shotPlacement, undefined, undefined),
    { unavailable: "Output dimensions are required to review placed captions." },
  );
  assert.equal(prepareCaptionReview(base, undefined, undefined), undefined);
});

test("review uses the legacy bottom band for phrases without a format placement", async () => {
  const { prepareCaptionReview } = await import("./review/captionRegion");
  const timeline = buildTimeline(base, base.voiceover?.durationSec);
  const fps = base.fps;
  const placedFrame = timeline[0].from + 3;
  const defaultFrame = timeline[1].from + 3;
  const toTimestamp = (frame: number) => {
    const seconds = frame / fps;
    const minutes = Math.floor(seconds / 60);
    return `${String(minutes).padStart(2, "0")}:${(seconds - minutes * 60).toFixed(3).padStart(6, "0")}`;
  };
  const film = {
    ...base,
    captions: `WEBVTT\n\n${toTimestamp(placedFrame)} --> ${toTimestamp(placedFrame + 12)}\nPlaced.\n\n${toTimestamp(defaultFrame)} --> ${toTimestamp(defaultFrame + 12)}\nDefault.\n`,
    shots: base.shots.map((shot, index) => index === 0
      ? { ...shot, captionPlacement: { long: { ...top, w: 0.7 } } }
      : shot),
  };
  const regionAt = prepareCaptionReview(film, 1920, 1080, (words) =>
    Object.fromEntries(words.map((word) => [word, 48])),
  );
  assert.equal(typeof regionAt, "function");
  if (typeof regionAt !== "function") return;
  assert.deepEqual(
    regionAt(placedFrame / fps),
    captionCardRect("long", 1920, 1080, resolveCaptionPlacement(film, "long", timeline[0].shot.id)),
  );
  assert.equal(regionAt(defaultFrame / fps), undefined);
});

// Executes the closed AI operation and its atomic rollback on a locked target.
test("AI caption operation validates, applies, refuses locks and rolls back", async () => {
  const { editProgramSchema } = await import("./editPlanner/schema");
  const { applyEditProgram } = await import("./editPlanner/interpreter");
  const op = {
    op: "set_caption_placement",
    format: "long",
    scope: { kind: "film" },
    placement: { x: top.x, y: top.y, w: top.w },
  };
  const program = editProgramSchema.parse([op]);
  const autoProgram = editProgramSchema.parse([{ ...op, placement: { x: 0.5, y: 0.2 } }]);
  const autoApplied = applyEditProgram(convertFilmToLayeredFilm(base), autoProgram);
  assert.equal(autoApplied.film.captionPlacement?.long?.w, undefined);
  for (const format of ["long", "reel"] as const) {
    for (const w of [0, 0.01]) {
      const explicitProgram = editProgramSchema.parse([{
        ...op,
        format,
        placement: { x: 0.5, y: 0.2, w },
      }]);
      const explicitApplied = applyEditProgram(convertFilmToLayeredFilm(base), explicitProgram);
      assert.equal(explicitApplied.film.captionPlacement?.[format]?.w, MIN_CAPTION_WIDTH[format]);
    }
    assert.throws(() => editProgramSchema.parse([{
      ...op,
      format,
      placement: { x: 0.5, y: 0.2, w: -0.1 },
    }]));
    assert.throws(() => editProgramSchema.parse([{
      ...op,
      format,
      placement: { x: 0.5, y: 0.2, w: 1.1 },
    }]));
  }
  const narrowProgram = editProgramSchema.parse([{
    ...op,
    placement: { x: 0.5, y: 0.2, w: 0.2 },
  }]);
  const narrowApplied = applyEditProgram(convertFilmToLayeredFilm(base), narrowProgram);
  assert.equal(narrowApplied.film.captionPlacement?.long?.w, MIN_CAPTION_WIDTH.long);
  const stored = { ...base, captionPlacement: { long: { ...top, y: 0.4 } } };
  const layered = convertFilmToLayeredFilm(stored);
  const applied = applyEditProgram(layered, program);
  assert.deepEqual(applied.film.captionPlacement?.long, top);
  const updatedFilm = convertLayeredFilmToFilm(applied.film, stored);
  assert.equal(carryCaptionPlacement(stored, updatedFilm, { owner: false }).captionPlacement?.long?.y, 0.4);
  assert.equal(carryCaptionPlacement(stored, updatedFilm, { owner: false, agentEdit: true }).captionPlacement?.long?.y, top.y);
  const shotStored = {
    ...base,
    shots: base.shots.map((shot, index) => index === 0 ? { ...shot, captionPlacement: { reel: { ...top, y: 0.4 } } } : shot),
  };
  const shotProgram = editProgramSchema.parse([{
    ...op,
    format: "reel",
    scope: { kind: "shot", shotId: shotStored.shots[0].id },
    placement: { x: top.x, y: top.y, w: top.w },
  }]);
  const shotApplied = applyEditProgram(convertFilmToLayeredFilm(shotStored), shotProgram);
  const updatedShotFilm = convertLayeredFilmToFilm(shotApplied.film, shotStored);
  assert.equal(updatedShotFilm.shots[0].captionPlacement?.reel?.y, top.y);
  assert.equal(carryCaptionPlacement(shotStored, updatedShotFilm, { owner: false, agentEdit: true }).shots[0].captionPlacement?.reel?.y, top.y);
  const locked = convertFilmToLayeredFilm({
    ...base,
    captionPlacement: { long: { ...top, locked: true } },
  });
  const refused = applyEditProgram(locked, program);
  assert.equal(refused.applied.length, 0);
  assert.match(refused.rejected[0].reason, /locked/i);
  assert.deepEqual(refused.film, locked);
  const lockedShot = convertFilmToLayeredFilm({
    ...base,
    shots: base.shots.map((shot, index) => index === 0
      ? { ...shot, captionPlacement: { reel: { ...top, y: 0.4, locked: true } } }
      : shot),
  });
  const refusedShot = applyEditProgram(lockedShot, shotProgram);
  assert.equal(refusedShot.applied.length, 0);
  assert.match(refusedShot.rejected[0].reason, /locked/i);
  assert.deepEqual(refusedShot.film, lockedShot);
});

// Validates caption-specific limits and inset collisions through the design gate.
test("design check names invalid placement and colliding inset", async () => {
  const { checkFilmDesign } = await import("./designCheck/designCheck");
  const invalid = checkFilmDesign({
    ...base,
    captionPlacement: { long: { ...top, y: 0.99 } },
  });
  assert.ok(
    invalid.findings.some(
      (f) =>
        f.rule === "caption-placement" && /limit|bounds|range/i.test(f.message),
    ),
  );
  const insetBase = parseFilm(
    JSON.parse(
      fs.readFileSync("backend/testSupport/fixtures/packages/inset-stage/film.json", "utf8"),
    ),
  );
  const inset = checkFilmDesign({
    ...insetBase,
    captionPlacement: { long: { x: 0.7, y: 0.3, w: 0.4, locked: true } },
  });
  assert.ok(
    inset.findings.some(
      (f) => f.rule === "caption-placement" && /inset/i.test(f.message),
    ),
  );
});

// The scene-art cutoff y > 1260 is the intentional legacy default for every format whenever
// no placement is saved; per-format projection applies only where a placement is saved.
test("scene SVG preserves the intentional legacy y > 1260 default cutoff in Wide and Reel", async () => {
  const { checkFilmDesign } = await import("./designCheck/designCheck");
  for (const placed of ["long", "reel"] as const) {
    const defaultFormat = placed === "long" ? "reel" : "long";
    const film = structuredClone(base);
    film.captions = "bottom";
    film.subtitles = true;
    film.captionPlacement = { [placed]: top };
    const asset = film.scene!.props[0];
    asset.position.y = 1300;
    const findings = checkFilmDesign(film).findings;
    assert.ok(findings.some((f) => f.rule === "safe-area" && f.where === asset.assetId && f.message.includes(defaultFormat)), JSON.stringify(findings));
    film.captionPlacement = { long: top, reel: top };
    assert.equal(checkFilmDesign(film).findings.some((f) => f.rule === "safe-area" && f.where === asset.assetId), false);
  }
});

// Persists through the real writer and reports orphaned exceptions instead of dropping them.
test("disk writer preserves placement and reports orphaned shot exceptions", async () => {
  const { readFilm } = await import("./pipeline/filmStore");
  const { writeFixtureFilm: writeFilm } = await import("./testSupport/writeFixtureFilm");
  const id = "caption-writer-test";
  const saved = {
    ...base,
    id,
    captionPlacement: { long: { ...top, locked: true } },
    shots: base.shots.map((s) => ({ ...s, captionPlacement: { reel: top } })),
  };
  writeFilm(id, saved, { owner: true });
  writeFilm(id, { ...base, id });
  assert.deepEqual(readFilm(id)?.captionPlacement, saved.captionPlacement);
  assert.throws(
    () =>
      writeFilm(id, {
        ...base,
        id,
        shots: base.shots.map((s) => ({ ...s, id: s.id + "-new" })),
      }),
    /caption-placement.*removes shots/i,
  );
  writeFilm(id, { ...base, id }, { owner: true });
  assert.equal(readFilm(id)?.captionPlacement, undefined);
});

// Uses real timeline operations to retain exceptions through split, move and retime.
test("shot exceptions survive split move and retime", async () => {
  const { splitLayerClipAtTime, moveLayerClip } =
    await import("./timeline/layer_engine");
  const film = {
    ...base,
    shots: base.shots.map((s) => ({ ...s, captionPlacement: { reel: top } })),
  };
  const layered = convertFilmToLayeredFilm(film);
  const clip = layered.clips.find((c) => c.kind === "animation")!;
  const split = splitLayerClipAtTime(
    layered,
    clip.id,
    clip.position + (clip.end - clip.start) / 2,
  ).film;
  assert.equal(
    convertLayeredFilmToFilm(split, film).shots.filter(
      (s) => s.captionPlacement?.reel?.y === 0.2,
    ).length,
    film.shots.length + 1,
  );
  const moved = moveLayerClip(
    split,
    split.clips.find((c) => c.kind === "animation")!.id,
    1,
  );
  const roundTrip = convertLayeredFilmToFilm(moved.film, film);
  assert.ok(roundTrip.shots.every((s) => s.captionPlacement?.reel?.y === 0.2));
});

// Persists an AI split through the normal interpreter and non-owner writer path.
test("AI split descendants retain shot placement through film persistence", async () => {
  const { applyEditProgram } = await import("./editPlanner/interpreter");
  const { readFilm } = await import("./pipeline/filmStore");
  const { writeFixtureFilm: writeFilm } = await import("./testSupport/writeFixtureFilm");
  const id = "caption-ai-split-placement";
  const original = {
    ...base,
    id,
    shots: base.shots.map((shot, index) => index === 0
      ? { ...shot, captionPlacement: { long: top } }
      : shot),
  };
  writeFilm(id, original, { owner: true });
  const layered = convertFilmToLayeredFilm(readFilm(id)!);
  const source = layered.clips.find((clip) =>
    clip.kind === "animation" &&
    (clip.payload as { shotId?: string }).shotId === original.shots[0].id,
  )!;
  const split = applyEditProgram(layered, [{
    op: "split_at",
    clipId: source.id,
    atSec: source.position + (source.end - source.start) / 2,
  }]);
  assert.equal(split.rejected.length, 0);
  const updated = convertLayeredFilmToFilm(split.film, original);
  writeFilm(id, updated);
  const persisted = readFilm(id)!;
  const descendants = persisted.shots.filter((shot) => shot.id.startsWith(`${original.shots[0].id}-`));
  assert.equal(descendants.length, 2);
  assert.ok(descendants.every((shot) => shot.captionPlacement?.long?.y === top.y));
});

// Rebuilds from the saved base design and keeps owner placements before the design gate runs.
test("design rebuild keeps locked and unlocked owner placements", async () => {
  const { readFilm } = await import("./pipeline/filmStore");
  const { writeFixtureFilm: writeFilm } = await import("./testSupport/writeFixtureFilm");
  const { buildDesign } = await import("./designSpec/build");
  const { applyEditProgram } = await import("./editPlanner/interpreter");
  const { editProgramSchema } = await import("./editPlanner/schema");
  const id = "speculative-decoding-designed";
  const original = readFilm(id)!;
  const { resolvePackageDir } = await import("./videoPackageLoader");
  const lookFile = `${resolvePackageDir(id)}/design/look.json`;
  const look = fs.readFileSync(lookFile, "utf8");
  // This legacy design exercises the documented build path without a look plan.
  fs.rmSync(lookFile);
  try {
    writeFilm(
      id,
      {
        ...original,
        captionPlacement: { long: { ...top, locked: true }, reel: top },
      },
      { owner: true },
    );
    const built = buildDesign(id);
    assert.equal(built.state, "passed", JSON.stringify(built.errors));
    assert.deepEqual(readFilm(id)?.captionPlacement, {
      long: { ...top, locked: true },
      reel: top,
    });
    // Reel placements in the Shorts action zone (y >= 0.4) stay inside x 6-84% and bottom <= 60% (captain's reel safe-zone rule).
    const reelSafeMid = { ...top, x: REEL_CAPTION_SAFE_ZONE.centerX, y: 0.4 };
    const reelSafeDefault = { ...top, x: REEL_CAPTION_SAFE_ZONE.centerX, y: REEL_CAPTION_SAFE_ZONE.defaultY };
    writeFilm(
      id,
      { ...readFilm(id)!, captionPlacement: { long: { ...top, locked: true }, reel: reelSafeMid } },
      { owner: true },
    );
    const rebuilt = buildDesign(id);
    assert.equal(rebuilt.state, "passed", JSON.stringify(rebuilt.errors));
    assert.deepEqual(readFilm(id)?.captionPlacement, {
      long: { ...top, locked: true },
      reel: reelSafeMid,
    });

    const active = readFilm(id)!;
    const splitParentId = active.shots[0].id;
    const ownerPlaced = {
      ...active,
      captionPlacement: { long: { ...top, locked: true }, reel: top },
      shots: active.shots.map((shot, index) => index === 0
        ? { ...shot, captionPlacement: { long: { ...top, y: 0.3 }, reel: reelSafeDefault } }
        : shot),
    };
    writeFilm(id, ownerPlaced, { owner: true });
    const layered = convertFilmToLayeredFilm(readFilm(id)!);
    const source = layered.clips.find((clip) =>
      clip.kind === "animation" &&
      (clip.payload as { shotId?: string }).shotId === splitParentId,
    )!;
    const split = applyEditProgram(layered, editProgramSchema.parse([{
      op: "split_at",
      clipId: source.id,
      atSec: source.position + (source.end - source.start) / 2,
    }]));
    assert.equal(split.rejected.length, 0);
    writeFilm(id, convertLayeredFilmToFilm(split.film, ownerPlaced), { owner: true });
    const splitChildren = readFilm(id)!.shots.filter((shot) => shot.id.startsWith(`${splitParentId}-`));
    assert.equal(splitChildren.length, 2);
    const splitBuild = buildDesign(id);
    assert.equal(splitBuild.state, "passed", JSON.stringify(splitBuild.errors));
    const rebuiltChildren = readFilm(id)!.shots.filter((shot) => shot.id.startsWith(`${splitParentId}-`));
    assert.equal(rebuiltChildren.length, 2);
    assert.ok(rebuiltChildren.every((shot) =>
      shot.captionPlacement?.long?.y === 0.3 && shot.captionPlacement?.reel?.y === REEL_CAPTION_SAFE_ZONE.defaultY,
    ));
    assert.deepEqual(readFilm(id)?.captionPlacement, { long: { ...top, locked: true }, reel: top });
  } finally {
    writeFilm(id, original, { owner: true });
    fs.writeFileSync(lookFile, look);
  }
});

// Keeps the default hero label in place, moving it below a top caption when explicitly placed.
test("hero label follows an explicit top caption", async () => {
  const { getFullScreenHeroLayout } =
    await import("../src/dl/fullScreenHeroLayout");
  const input = {
    format: "long" as const,
    width: 1920,
    height: 1080,
    margin: { top: 96, bottom: 96, left: 96, right: 96 },
    labelHeight: 24,
  };
  assert.equal(getFullScreenHeroLayout(input).caption.top, 96);
  assert.equal(
    getFullScreenHeroLayout({
      ...input,
      captionRect: captionCardRect("long", 1920, 1080, top),
    }).caption.top,
    960,
  );
});

// Uses the pinned browser measurement for narrow-card review instead of a different font weight.
test("review phrase measurement matches rendered word widths", async () => {
  const { findChromeBinary } = await import("./scene/chromeBinary");
  if (!findChromeBinary()) return;
  const { measureCaptionWords, measureCaptionWordsAsync } = await import(
    "./review/captionMeasurements"
  );
  const measured = measureCaptionWords(["MMMM", "iiii", "readable"], 45);
  assert.ok(measured.MMMM > measured.iiii * 3);
  assert.equal(
    measureCaptionWords(["readable"], 45).readable,
    measured.readable,
  );
  const parityWords = ["RunnerParityWordQZ731", "DifferentWidthsQZ731"];
  // Await the async Chrome launch first so launches never overlap, then reload the module so the sync
  // call starts with an empty measurement cache and measures independently instead of reading the async result.
  const asynchronous = await measureCaptionWordsAsync(parityWords, 47);
  // Before Node 22.22.3 tsx answers the ?independent= import from the require cache, so that entry goes first.
  delete require.cache[require.resolve("./review/captionMeasurements")];
  const freshSpecifier = `./review/captionMeasurements.ts?independent=${Date.now()}`;
  const independent = (await import(freshSpecifier)) as typeof import("./review/captionMeasurements");
  assert.notEqual(independent.measureCaptionWords, measureCaptionWords);
  const synchronous = independent.measureCaptionWords(parityWords, 47);
  assert.deepEqual(asynchronous, synchronous);
});

// Owner decision: the retired reel default (0.5, 0.78) is not an owner choice and resolves to the reel safe default.
test("saved legacy reel default resolves to the safe default and passes the placement check", () => {
  const film = {
    ...base,
    captionPlacement: { reel: { x: 0.5, y: 0.78, locked: true } },
  };
  const resolved = resolveCaptionPlacement(film, "reel");
  assert.equal(resolved.x, REEL_CAPTION_SAFE_ZONE.centerX);
  assert.equal(resolved.y, REEL_CAPTION_SAFE_ZONE.defaultY);
  assert.equal(resolved.locked, true);
  assert.equal(resolved.source, "film");
  assert.deepEqual(
    checkCaptionPlacements(film, undefined, undefined, film, ["reel"]).filter((f) => f.severity === "error"),
    [],
  );
});

// Owner decision: any other saved reel placement stays as saved and the check flags it inside the Shorts exclusion zone.
test("custom saved reel placement stays as saved and is flagged in the Shorts exclusion zone", () => {
  const custom = { x: 0.5, y: 0.7, locked: true };
  const film = { ...base, captionPlacement: { reel: custom } };
  const resolved = resolveCaptionPlacement(film, "reel");
  assert.equal(resolved.x, custom.x);
  assert.equal(resolved.y, custom.y);
  assert.equal(resolved.locked, true);
  const errors = checkCaptionPlacements(film, undefined, undefined, film, ["reel"]).filter(
    (f) => f.severity === "error",
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /outside the format bounds/);
});

// Fault 12: when a centred card in a Short fails the bounds check, the message names the allowed place and width.
test("Short caption bounds check names the allowed place and max centred width", () => {
  const centred = { x: 0.5, y: 0.5, locked: false };
  const film = { ...base, captionPlacement: { reel: centred } };
  const errors = checkCaptionPlacements(film, undefined, undefined, film, ["reel"]).filter(
    (f) => f.severity === "error",
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /outside the format bounds/);
  assert.match(errors[0].message, /x=0\.45/);
  assert.match(errors[0].message, /y=0\.50/);
  assert.match(errors[0].message, /w <= 0\.68/);
});

// Fault 6: design build must not keep an old unlocked placement from film.json when base-film.json changed, and any failure must name the file holding it.
test("design build uses updated base-film caption placement, drops stale invalid unlocked placements, and names the source file on error", async () => {
  const { readFilm } = await import("./pipeline/filmStore");
  const { writeFixtureFilm: writeFilm } = await import("./testSupport/writeFixtureFilm");
  const { buildDesign } = await import("./designSpec/build");
  const { resolvePackageDir } = await import("./videoPackageLoader");
  const id = "speculative-decoding-designed";
  const pkg = resolvePackageDir(id);
  const original = readFilm(id)!;
  const baseFile = `${pkg}/design/base-film.json`;
  const uneditedFile = `${pkg}/design/unedited-film.json`;
  const lookFile = `${pkg}/design/look.json`;
  const originalBase = fs.existsSync(baseFile) ? fs.readFileSync(baseFile, "utf8") : null;
  const originalUnedited = fs.existsSync(uneditedFile) ? fs.readFileSync(uneditedFile, "utf8") : null;
  const originalLook = fs.existsSync(lookFile) ? fs.readFileSync(lookFile, "utf8") : null;
  if (originalLook !== null) fs.rmSync(lookFile);
  try {
    const staleOutOfBounds = { x: 0.5, y: 0.5, locked: false };
    const fixedInBase = { x: REEL_CAPTION_SAFE_ZONE.centerX, y: 0.5, w: 0.68, locked: false };
    const baseData = JSON.parse(originalBase ?? JSON.stringify(original)) as typeof original;

    // Case A: no prior passing build (unedited-film.json absent); film.json has an old unlocked out-of-bounds placement; base-film.json was fixed with a valid placement.
    fs.rmSync(uneditedFile, { force: true });
    writeFilm(id, { ...original, captionPlacement: { reel: staleOutOfBounds } }, { owner: true });
    fs.writeFileSync(baseFile, JSON.stringify({ ...baseData, captionPlacement: { reel: fixedInBase } }, null, 2));
    const fixedBuild = buildDesign(id);
    assert.equal(fixedBuild.state, "passed", JSON.stringify([...fixedBuild.errors, ...fixedBuild.findings]));
    assert.deepEqual(readFilm(id)?.captionPlacement?.reel, fixedInBase);

    // Case B: no prior passing build; film.json has an old unlocked out-of-bounds placement; base-film.json removed captionPlacement.
    fs.rmSync(uneditedFile, { force: true });
    writeFilm(id, { ...original, captionPlacement: { reel: staleOutOfBounds } }, { owner: true });
    const clearedBase = { ...baseData };
    delete clearedBase.captionPlacement;
    fs.writeFileSync(baseFile, JSON.stringify(clearedBase, null, 2));
    const clearedBuild = buildDesign(id);
    assert.equal(clearedBuild.state, "passed", JSON.stringify([...clearedBuild.errors, ...clearedBuild.findings]));
    assert.equal(readFilm(id)?.captionPlacement?.reel, undefined);

    // Case C: film.json has a locked out-of-bounds placement -> lock stays, build fails and names videos/<id>/film.json.
    writeFilm(id, { ...original, captionPlacement: { reel: { ...staleOutOfBounds, locked: true } } }, { owner: true });
    const lockedFail = buildDesign(id);
    assert.equal(lockedFail.state, "failed");
    const lockedErr = lockedFail.findings.find((f) => f.rule === "caption-placement" && f.severity === "error");
    assert.ok(lockedErr, JSON.stringify(lockedFail));
    assert.match(lockedErr.message, new RegExp(`videos/${id}/film\\.json`));

    // Case D: base-film.json itself holds an out-of-bounds placement -> build fails and names videos/<id>/design/base-film.json.
    writeFilm(id, { ...original, captionPlacement: undefined }, { owner: true });
    fs.writeFileSync(baseFile, JSON.stringify({ ...baseData, captionPlacement: { reel: staleOutOfBounds } }, null, 2));
    const baseFail = buildDesign(id);
    assert.equal(baseFail.state, "failed");
    const baseErr = baseFail.findings.find((f) => f.rule === "caption-placement" && f.severity === "error");
    assert.ok(baseErr, JSON.stringify(baseFail));
    assert.match(baseErr.message, new RegExp(`videos/${id}/design/base-film\\.json`));
  } finally {
    if (originalBase !== null) fs.writeFileSync(baseFile, originalBase);
    else fs.rmSync(baseFile, { force: true });
    if (originalUnedited !== null) fs.writeFileSync(uneditedFile, originalUnedited);
    else fs.rmSync(uneditedFile, { force: true });
    if (originalLook !== null) fs.writeFileSync(lookFile, originalLook);
    writeFilm(id, original, { owner: true });
  }
});

// Valid unlocked owner, chat, and pre-existing unedited-film placements survive a rebuild even when base-film.json holds another place or none.
test("design build keeps valid unlocked owner, chat and old-film caption placements", async () => {
  const { readFilm } = await import("./pipeline/filmStore");
  const { writeFixtureFilm: writeFilm } = await import("./testSupport/writeFixtureFilm");
  const { buildDesign } = await import("./designSpec/build");
  const { resolvePackageDir } = await import("./videoPackageLoader");
  const { applyEditProgram } = await import("./editPlanner/interpreter");
  const { editProgramSchema } = await import("./editPlanner/schema");
  const id = "speculative-decoding-designed";
  const pkg = resolvePackageDir(id);
  const original = readFilm(id)!;
  const baseFile = `${pkg}/design/base-film.json`;
  const uneditedFile = `${pkg}/design/unedited-film.json`;
  const lookFile = `${pkg}/design/look.json`;
  const originalBase = fs.existsSync(baseFile) ? fs.readFileSync(baseFile, "utf8") : null;
  const originalUnedited = fs.existsSync(uneditedFile) ? fs.readFileSync(uneditedFile, "utf8") : null;
  const originalLook = fs.existsSync(lookFile) ? fs.readFileSync(lookFile, "utf8") : null;
  if (originalLook !== null) fs.rmSync(lookFile);
  try {
    const placeA = { x: REEL_CAPTION_SAFE_ZONE.centerX, y: 0.25, w: 0.72, locked: false };
    const placeB = { x: REEL_CAPTION_SAFE_ZONE.centerX, y: 0.4, w: 0.68, locked: false };
    const baseData = JSON.parse(originalBase ?? JSON.stringify(original)) as typeof original;

    // Seed base-film.json with place A and build once so unedited-film.json and film.json both record place A.
    fs.rmSync(uneditedFile, { force: true });
    writeFilm(id, { ...original, captionPlacement: { reel: placeA } }, { owner: true });
    fs.writeFileSync(baseFile, JSON.stringify({ ...baseData, captionPlacement: { reel: placeA } }, null, 2));
    assert.equal(buildDesign(id).state, "passed");
    assert.deepEqual(readFilm(id)?.captionPlacement?.reel, placeA);

    // (a) Owner moves caption to B (unlocked) in Studio -> rebuild must keep B even though base-film.json has A.
    writeFilm(id, { ...readFilm(id)!, captionPlacement: { reel: placeB } }, { owner: true });
    const afterStudioMove = buildDesign(id);
    assert.equal(afterStudioMove.state, "passed", JSON.stringify([...afterStudioMove.errors, ...afterStudioMove.findings]));
    assert.deepEqual(readFilm(id)?.captionPlacement?.reel, placeB);

    // (b) Reset film to A, build, then move caption to B (unlocked) via chat/interpreter -> rebuild must keep B.
    writeFilm(id, { ...readFilm(id)!, captionPlacement: { reel: placeA } }, { owner: true });
    assert.equal(buildDesign(id).state, "passed");
    const currentBeforeChat = readFilm(id)!;
    const chatProgram = editProgramSchema.parse([{
      op: "set_caption_placement",
      format: "reel",
      scope: { kind: "film" },
      placement: { x: placeB.x, y: placeB.y, w: placeB.w },
    }]);
    const chatApplied = applyEditProgram(convertFilmToLayeredFilm(currentBeforeChat), chatProgram);
    assert.equal(chatApplied.rejected.length, 0);
    writeFilm(id, convertLayeredFilmToFilm(chatApplied.film, currentBeforeChat), { owner: false, agentEdit: true });
    assert.deepEqual(readFilm(id)?.captionPlacement?.reel, placeB);
    const afterChatMove = buildDesign(id);
    assert.equal(afterChatMove.state, "passed", JSON.stringify([...afterChatMove.errors, ...afterChatMove.findings]));
    assert.deepEqual(readFilm(id)?.captionPlacement?.reel, placeB);

    // (c) Old-film case: unedited-film.json and film.json both recorded the owner's valid unlocked place B (as earlier builds did), while base-film.json holds A or nothing -> rebuild must keep B.
    writeFilm(id, { ...readFilm(id)!, captionPlacement: { reel: placeB } }, { owner: true });
    fs.writeFileSync(uneditedFile, JSON.stringify({ ...readFilm(id)!, captionPlacement: { reel: placeB } }, null, 2));
    fs.writeFileSync(baseFile, JSON.stringify({ ...baseData, captionPlacement: { reel: placeA } }, null, 2));
    const oldFilmWithBaseA = buildDesign(id);
    assert.equal(oldFilmWithBaseA.state, "passed", JSON.stringify([...oldFilmWithBaseA.errors, ...oldFilmWithBaseA.findings]));
    assert.deepEqual(readFilm(id)?.captionPlacement?.reel, placeB);

    fs.writeFileSync(uneditedFile, JSON.stringify({ ...readFilm(id)!, captionPlacement: { reel: placeB } }, null, 2));
    const clearedBase = { ...baseData };
    delete clearedBase.captionPlacement;
    fs.writeFileSync(baseFile, JSON.stringify(clearedBase, null, 2));
    const oldFilmWithNoBase = buildDesign(id);
    assert.equal(oldFilmWithNoBase.state, "passed", JSON.stringify([...oldFilmWithNoBase.errors, ...oldFilmWithNoBase.findings]));
    assert.deepEqual(readFilm(id)?.captionPlacement?.reel, placeB);

    // (d) Owner reset one format (long) while keeping/moving the other (reel), although base-film.json has both -> rebuild must not bring the reset format back.
    const longA = { x: 0.5, y: 0.2, locked: false };
    fs.writeFileSync(baseFile, JSON.stringify({ ...baseData, captionPlacement: { long: longA, reel: placeA } }, null, 2));
    writeFilm(id, { ...readFilm(id)!, captionPlacement: { reel: placeB } }, { owner: true });
    const afterResetLong = buildDesign(id);
    assert.equal(afterResetLong.state, "passed", JSON.stringify([...afterResetLong.errors, ...afterResetLong.findings]));
    assert.equal(readFilm(id)?.captionPlacement?.long, undefined);
    assert.deepEqual(readFilm(id)?.captionPlacement?.reel, placeB);
  } finally {
    if (originalBase !== null) fs.writeFileSync(baseFile, originalBase);
    else fs.rmSync(baseFile, { force: true });
    if (originalUnedited !== null) fs.writeFileSync(uneditedFile, originalUnedited);
    else fs.rmSync(uneditedFile, { force: true });
    if (originalLook !== null) fs.writeFileSync(lookFile, originalLook);
    writeFilm(id, original, { owner: true });
  }
});
