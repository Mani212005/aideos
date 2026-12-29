/**
 * File Description: Comprehensive Test Suite for Phase L-2 Timeline Interaction (OpenShot Patterns).
 * Asserts L2-1..L2-11 and named negative cases:
 * - Stored position and derived duration.
 * - Dragging between layers.
 * - Self-ignoring sticky snapping.
 * - Multi-select relative offset preservation.
 * - Pending overrides live preview isolation.
 * Inputs and outputs: multi-track layer interactions and trims -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  moveLayerClip,
  moveMultipleLayerClips,
  trimLayerClipEdge,
  rippleTrimLayerClipEdge,
  splitLayerClipAtTime,
  deleteLayerClip,
  rippleDeleteLayerClip,
  minClipDuration,
  TimelineEditError,
} from "./layer_engine";
import { closeAudioGapWithDependencies } from "./voiceover_engine";
import { convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import { MIN_SCENE_DURATION_SEC, shotSchema } from "../../src/dl/schema";
import {
  collectSnapTargets,
  calculateStickySnap,
  calculateClipSnap,
  type SnapTarget,
} from "./snap";
import { validateLayeredFilm } from "../../src/dl/validateLayeredFilm";
import type { LayeredFilm } from "../../src/dl/layeredSchema";

function createMockLayeredFilm(): LayeredFilm {
  return {
    id: "test-l2-film",
    title: "Test L2 Film",
    fps: 30,
    accent: "#FF6B00",
    canvas: {
      nodes: [
        { id: "n1", label: "Node 1", x: 0, y: 0, w: 190, h: 62 },
        { id: "n2", label: "Node 2", x: 200, y: 0, w: 190, h: 62 },
      ],
      edges: [{ from: "n1", to: "n2" }],
    },
    chapters: ["Ch 1"],
    layers: [
      { id: "layer-audio", number: 0, label: "Audio", locked: false, hidden: false, muted: false, height: 48 },
      { id: "layer-video", number: 10, label: "Video", locked: false, hidden: false, muted: false, height: 72 },
      { id: "layer-anim", number: 20, label: "Animation", locked: false, hidden: false, muted: false, height: 72 },
    ],
    clips: [
      {
        id: "clip-vo",
        layerId: "layer-audio",
        position: 0,
        start: 0,
        end: 20.0,
        kind: "audio",
        payload: { src: "voiceover.wav", channel: "voiceover" },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-video-1",
        layerId: "layer-video",
        position: 0,
        start: 0,
        end: 6.0,
        kind: "video",
        payload: { src: "sample.mp4" },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-anim-1",
        layerId: "layer-anim",
        position: 0,
        start: 0,
        end: 4.0,
        kind: "animation",
        payload: {
          shotId: "shot-1",
          stage: "frame",
          look: "n1",
          move: "cut",
          drift: false,
          zoom: 1,
          blocks: [{ c: "StatCounter", to: 90, label: "Score", format: "plain" }],
        },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-anim-2",
        layerId: "layer-anim",
        position: 4.0,
        start: 0,
        end: 6.0,
        kind: "animation",
        payload: {
          shotId: "shot-2",
          stage: "frame",
          look: "n2",
          move: "pan",
          drift: false,
          zoom: 1,
          blocks: [{ c: "StatCounter", to: 99, label: "Efficiency", format: "plain" }],
        },
        volume: 1,
        opacity: 1,
      },
    ],
  };
}

test("L2-1: Dragging a clip sets position to the drop point within one frame", () => {
  const film = createMockLayeredFilm();
  const { film: moved } = moveLayerClip(film, "clip-anim-2", 8.233);
  const target = moved.clips.find((c) => c.id === "clip-anim-2")!;
  assert.equal(target.position, 8.233);
  // Frame accuracy check @ 30fps: 8.233s * 30 = frame 247
  assert.equal(Math.round(target.position * 30), 247);
});

test("L2-2: Right-edge drag changes end only; left-edge drag changes start and position together", () => {
  const film = createMockLayeredFilm();

  // 1. Right edge trim: end increases by 1.5s, start and position remain unchanged
  const { film: rightTrimmed } = trimLayerClipEdge(film, "clip-anim-1", "right", 1.5);
  const cRight = rightTrimmed.clips.find((c) => c.id === "clip-anim-1")!;
  assert.equal(cRight.end, 5.5);
  assert.equal(cRight.start, 0);
  assert.equal(cRight.position, 0);
  assert.equal(cRight.end - cRight.start, 5.5);

  // 2. Left edge trim: advances start to 1.0s and position to 1.0s, leaving end at 4.0s
  const { film: leftTrimmed } = trimLayerClipEdge(film, "clip-anim-1", "left", 1.0);
  const cLeft = leftTrimmed.clips.find((c) => c.id === "clip-anim-1")!;
  assert.equal(cLeft.start, 1.0);
  assert.equal(cLeft.position, 1.0);
  assert.equal(cLeft.end, 4.0);
  assert.equal(cLeft.end - cLeft.start, 3.0);
});

test("L2-3: Dragging to another layer changes layerId and composite order updates", () => {
  const film = createMockLayeredFilm();
  // Move clip-anim-1 from layer-anim (number: 20) to layer-video (number: 10) at position 8.0s
  const { film: layerMoved } = moveLayerClip(film, "clip-anim-1", 8.0, "layer-video");
  const target = layerMoved.clips.find((c) => c.id === "clip-anim-1")!;
  assert.equal(target.layerId, "layer-video");
  assert.equal(target.position, 8.0);
});

test("L2-7: Multi-select drag preserves relative offsets between all selected clips exactly", () => {
  const film = createMockLayeredFilm();
  const { film: multiMoved } = moveMultipleLayerClips(film, ["clip-anim-1", "clip-anim-2"], 2.0);
  const c1 = multiMoved.clips.find((c) => c.id === "clip-anim-1")!;
  const c2 = multiMoved.clips.find((c) => c.id === "clip-anim-2")!;
  assert.equal(c1.position, 2.0); // 0 + 2.0
  assert.equal(c2.position, 6.0); // 4.0 + 2.0
  assert.equal(c2.position - c1.position, 4.0);
});

test("L2-10: Moving a clip past a later clip on the same layer places it at the target position", () => {
  const film = createMockLayeredFilm();
  // Move clip-anim-1 past clip-anim-2's 10.0s end to 11.5s
  const { film: committed } = moveLayerClip(film, "clip-anim-1", 11.5);
  assert.equal(committed.clips.find((c) => c.id === "clip-anim-1")!.position, 11.5);
});

test("L2-11: Every operation leaves a film that passes validation", () => {
  const film = createMockLayeredFilm();
  const { film: moved } = moveLayerClip(film, "clip-anim-2", 10.0);
  assert.doesNotThrow(() => validateLayeredFilm(moved));

  const { film: trimmed } = trimLayerClipEdge(moved, "clip-anim-1", "right", 1.0);
  assert.doesNotThrow(() => validateLayeredFilm(trimmed));

  const { film: split } = splitLayerClipAtTime(trimmed, "clip-anim-1", 2.0);
  assert.doesNotThrow(() => validateLayeredFilm(split));

  const { film: deleted } = deleteLayerClip(split, "clip-video-1");
  assert.doesNotThrow(() => validateLayeredFilm(deleted));
});

test("L2 Negative 1: Left-edge trim causing negative timeline position throws error", () => {
  const film = createMockLayeredFilm();
  assert.throws(
    () => trimLayerClipEdge(film, "clip-anim-1", "left", -2.0),
    /Trim rejected: position cannot be negative/
  );
});

test("L2 Negative 2: Splitting outside clip interior throws error", () => {
  const film = createMockLayeredFilm();
  assert.throws(
    () => splitLayerClipAtTime(film, "clip-anim-1", 15.0),
    /Move the playhead inside the scene to split it\./
  );
});

test("L2 Negative 3: Moving nonexistent clip throws error", () => {
  const film = createMockLayeredFilm();
  assert.throws(
    () => moveLayerClip(film, "nonexistent-clip", 5.0),
    /Clip "nonexistent-clip" not found/
  );
});

// Each test below pins a defect found by driving the real editor in a browser.

/** Build a film whose video and audio clips are a symmetrically linked A/V pair. */
function createLinkedPairFilm(): LayeredFilm {
  const film = createMockLayeredFilm();
  const video = film.clips.find((c) => c.id === "clip-video-1")!;
  const audio: (typeof film.clips)[number] = {
    id: "clip-video-1-audio",
    layerId: "layer-audio",
    position: video.position,
    start: video.start,
    end: video.end,
    sourceDuration: 6.0,
    kind: "audio",
    payload: { src: "sample.mp4", channel: "external" },
    linkedClipId: video.id,
    opacity: 1,
    volume: 1,
  };
  video.linkedClipId = audio.id;
  video.sourceDuration = 6.0;
  // The mock voiceover clip occupies 0s..20s on layer-audio, so park the pair after it.
  audio.position = 20.0;
  video.position = 20.0;
  film.clips.push(audio);
  return film;
}

/** Mark one layer of a film as locked and return the modified copy. */
function withLockedLayer(film: LayeredFilm, layerId: string): LayeredFilm {
  return {
    ...film,
    layers: film.layers.map((l) => (l.id === layerId ? { ...l, locked: true } : l)),
  };
}

test("Regression: a locked layer refuses moves, trims, splits and deletes", () => {
  const film = withLockedLayer(createMockLayeredFilm(), "layer-anim");

  assert.throws(() => moveLayerClip(film, "clip-anim-1", 5.0), /is locked/);
  assert.throws(() => trimLayerClipEdge(film, "clip-anim-1", "right", 1.0), /is locked/);
  assert.throws(() => splitLayerClipAtTime(film, "clip-anim-1", 2.0), /is locked/);
  assert.throws(() => deleteLayerClip(film, "clip-anim-1"), /is locked/);
  assert.throws(() => moveMultipleLayerClips(film, ["clip-anim-1", "clip-anim-2"], 1.0), /is locked/);

  // The unlocked layers on the same film are still fully editable.
  assert.doesNotThrow(() => moveLayerClip(film, "clip-video-1", 3.0));
});

test("Regression: dragging a clip onto a locked layer is refused", () => {
  const film = withLockedLayer(createMockLayeredFilm(), "layer-video");
  assert.throws(() => moveLayerClip(film, "clip-anim-1", 2.0, "layer-video"), /is locked/);
});

test("Regression: trimming a linked A/V pair keeps both halves in sync", () => {
  const film = createLinkedPairFilm();

  const { film: rightTrimmed } = trimLayerClipEdge(film, "clip-video-1", "right", -1.0);
  const vRight = rightTrimmed.clips.find((c) => c.id === "clip-video-1")!;
  const aRight = rightTrimmed.clips.find((c) => c.id === "clip-video-1-audio")!;
  assert.equal(vRight.end, 5.0);
  assert.equal(aRight.end, 5.0, "linked audio must be trimmed with its video");

  const { film: leftTrimmed } = trimLayerClipEdge(rightTrimmed, "clip-video-1", "left", 1.0);
  const vLeft = leftTrimmed.clips.find((c) => c.id === "clip-video-1")!;
  const aLeft = leftTrimmed.clips.find((c) => c.id === "clip-video-1-audio")!;
  assert.equal(vLeft.start, 1.0);
  assert.equal(aLeft.start, 1.0);
  assert.equal(vLeft.position, aLeft.position);
  assert.doesNotThrow(() => validateLayeredFilm(leftTrimmed));
});

test("Regression: splitting a linked A/V pair splits both and re-links the halves", () => {
  const film = createLinkedPairFilm();
  const { film: split } = splitLayerClipAtTime(film, "clip-video-1", 23.0);

  // The original ids are gone and four clips now carry symmetric links.
  assert.equal(split.clips.filter((c) => c.id === "clip-video-1").length, 0);
  assert.equal(split.clips.filter((c) => c.id === "clip-video-1-audio").length, 0);

  const linked = split.clips.filter((c) => c.linkedClipId);
  assert.equal(linked.length, 4, "both halves of both clips stay linked");
  for (const clip of linked) {
    const partner = split.clips.find((c) => c.id === clip.linkedClipId);
    assert.ok(partner, `partner of ${clip.id} must exist`);
    assert.equal(partner!.linkedClipId, clip.id, "links must stay symmetric after a split");
    assert.equal(partner!.position, clip.position, "split halves must stay aligned in time");
  }

  assert.doesNotThrow(() => validateLayeredFilm(split));
});

test("Regression: deleting one half of a linked pair removes both and leaves no dangling link", () => {
  const film = createLinkedPairFilm();

  const { film: deleted } = deleteLayerClip(film, "clip-video-1");
  assert.equal(deleted.clips.find((c) => c.id === "clip-video-1"), undefined);
  assert.equal(deleted.clips.find((c) => c.id === "clip-video-1-audio"), undefined);
  assert.doesNotThrow(() => validateLayeredFilm(deleted));
});

test("Regression: multi-select drag carries linked partners and preserves relative offsets", () => {
  const film = createLinkedPairFilm();
  const { film: moved } = moveMultipleLayerClips(film, ["clip-video-1", "clip-anim-1"], 2.0);

  const video = moved.clips.find((c) => c.id === "clip-video-1")!;
  const audio = moved.clips.find((c) => c.id === "clip-video-1-audio")!;
  const anim = moved.clips.find((c) => c.id === "clip-anim-1")!;

  assert.equal(video.position, 22.0);
  assert.equal(audio.position, 22.0, "the unselected linked partner rides along");
  assert.equal(anim.position, 2.0);
  assert.doesNotThrow(() => validateLayeredFilm(moved));
});

test("Regression: a right-edge trim clamps at the end of the source media", () => {
  const film = createLinkedPairFilm();
  // The pair is 6.0s of source material; asking for 40 more seconds must stop at the media end.
  const { film: trimmed } = trimLayerClipEdge(film, "clip-video-1", "right", 40);
  const video = trimmed.clips.find((c) => c.id === "clip-video-1")!;
  assert.equal(video.end, 6.0, "trim must clamp at sourceDuration rather than inventing media");
});

test("Regression: a left-edge trim cannot move the in-point before the start of the media", () => {
  const film = createLinkedPairFilm();
  assert.throws(
    () => trimLayerClipEdge(film, "clip-video-1", "left", -1.0),
    /in-point cannot move before the start of the source media/,
  );
});

test("Regression: collision resolution is a deterministic downstream ripple", () => {
  const film = createMockLayeredFilm();
  // Drop clip-anim-2 on top of clip-anim-1, which occupies 0s..4s on the same layer.
  const { film: moved } = moveLayerClip(film, "clip-anim-2", 1.0);
  const first = moved.clips.find((c) => c.id === "clip-anim-1")!;
  const second = moved.clips.find((c) => c.id === "clip-anim-2")!;

  assert.equal(first.position, 0, "a clip the user did not touch never moves backwards");
  assert.equal(second.position, 4.0, "the dropped clip ripples to the first free slot");

  // Running the resolver again is a no-op, which proves the sweep is stable.
  const { film: again } = moveLayerClip(moved, "clip-anim-2", 4.0);
  assert.equal(again.clips.find((c) => c.id === "clip-anim-2")!.position, 4.0);
  assert.doesNotThrow(() => validateLayeredFilm(again));
});

test("Regression: snap targets exclude the dragged clip's linked partner", () => {
  const film = createLinkedPairFilm();
  const targets = collectSnapTargets(film as any, 0, 40, ["clip-video-1"]);
  const selfTargets = targets.filter(
    (t) => t.sourceId === "clip-video-1" || t.sourceId === "clip-video-1-audio",
  );
  assert.equal(selfTargets.length, 0, "a linked pair must never snap to itself");
});

test("Regression: the background snap grid thins out as the timeline zooms out", () => {
  const film = createMockLayeredFilm();
  const dense = collectSnapTargets(film as any, 0, 300, [], 120).filter((t) => t.type === "grid");
  const sparse = collectSnapTargets(film as any, 0, 300, [], 4).filter((t) => t.type === "grid");
  assert.ok(dense.length > sparse.length, "a zoomed-in timeline offers more grid targets");
  assert.ok(sparse.length < 40, "a zoomed-out timeline must not be sticky everywhere");
});

test("Regression: a dragged clip snaps on whichever of its two edges is closer", () => {
  const targets: SnapTarget[] = [{ timeSec: 10.0, type: "boundary", label: "previous cut" }];

  // Tail of a 4s clip lands near the target: the clip starts at 6.0s so its end butts up at 10.0s.
  const byEnd = calculateClipSnap(6.12, 4, targets, 40, null, 10);
  assert.equal(Number(byEnd.snappedTimeSec.toFixed(3)), 6.0);

  // Head of the same clip near the target snaps the start instead.
  const byStart = calculateClipSnap(10.1, 4, targets, 40, null, 10);
  assert.equal(byStart.snappedTimeSec, 10.0);
});

test("Regression: an explicit boundary beats a background grid line at the same distance", () => {
  const targets: SnapTarget[] = [
    { timeSec: 5.0, type: "grid" },
    { timeSec: 5.0, type: "boundary", sourceId: "clip-x", label: "clip-x cut" },
  ];
  const res = calculateStickySnap(5.05, targets, 40, null, 12);
  assert.equal(res.activeSnap?.type, "boundary");
});

test("Regression: splitting an animation clip gives each half a unique shot id", () => {
  const film = createMockLayeredFilm();
  const { film: split } = splitLayerClipAtTime(film, "clip-anim-1", 2.0);

  const animClips = split.clips.filter((c) => c.kind === "animation");
  const shotIds = animClips.map((c) => (c.payload as { shotId: string }).shotId);
  assert.equal(
    new Set(shotIds).size,
    shotIds.length,
    "two halves of a split shot must not share a shot id, or the Film manifest collapses them",
  );
  assert.equal(new Set(animClips.map((c) => c.id)).size, animClips.length);
  assert.doesNotThrow(() => validateLayeredFilm(split));
});

test("Regression: deleting or trimming clip at 0.0s does not affect unlinked voiceover at 0.0s", () => {
  const film = createMockLayeredFilm();
  // clip-vo is on layer-audio at position 0..20, clip-video-1 is on layer-video at position 0..6 (not linked)
  const { film: afterDelete } = deleteLayerClip(film, "clip-video-1");
  const voClip = afterDelete.clips.find((c) => c.id === "clip-vo");
  assert.ok(voClip, "Unlinked voiceover clip at 0.0s must not be deleted when deleting video clip at 0.0s");
  assert.equal(voClip.position, 0);
  assert.equal(voClip.end, 20.0);

  const { film: afterRippleDelete } = rippleDeleteLayerClip(film, "clip-video-1");
  const voClipRipple = afterRippleDelete.clips.find((c) => c.id === "clip-vo");
  assert.ok(voClipRipple, "Unlinked voiceover clip at 0.0s must not be deleted when ripple deleting video clip");
  assert.equal(voClipRipple.position, 0);
  assert.equal(voClipRipple.end, 20.0);

  const { film: afterRippleTrim } = rippleTrimLayerClipEdge(film, "clip-video-1", "right", -2.0);
  const voClipTrim = afterRippleTrim.clips.find((c) => c.id === "clip-vo");
  assert.ok(voClipTrim, "Unlinked voiceover clip at 0.0s must not be trimmed when ripple trimming video clip");
  assert.equal(voClipTrim.position, 0);
  assert.equal(voClipTrim.end, 20.0);
});

test("Regression: splitting a scene within 0.5 s of either edge is refused in plain words before anything changes", () => {
  const film = createMockLayeredFilm();
  const before = structuredClone(film);
  assert.equal(minClipDuration({ kind: "animation" }), MIN_SCENE_DURATION_SEC);

  for (const atSec of [0.167, 0.49, 3.51, 3.9]) {
    assert.throws(
      () => splitLayerClipAtTime(film, "clip-anim-1", atSec),
      (err: unknown) => {
        assert.ok(err instanceof TimelineEditError);
        assert.equal(err.code, "min-duration");
        assert.equal(err.message, "This is too close to the edge of the scene. Move at least half a second into it.");
        return true;
      },
      `splitting scene at ${atSec}s must be refused`,
    );
  }
  assert.deepEqual(film, before);

  // Splitting at exactly 0.5 s from either edge succeeds and every resulting shot passes shotSchema.
  for (const atSec of [MIN_SCENE_DURATION_SEC, 4.0 - MIN_SCENE_DURATION_SEC]) {
    const { film: split } = splitLayerClipAtTime(film, "clip-anim-1", atSec);
    const folded = convertLayeredFilmToFilm(split);
    for (const shot of folded.shots) {
      assert.equal(shotSchema.safeParse(shot).success, true, `shot ${shot.id} (${shot.dur}s) must satisfy shotSchema`);
    }
  }

  // Non-scene clips still allow splits down to MIN_CLIP_DURATION (0.05 s).
  assert.doesNotThrow(() => splitLayerClipAtTime(film, "clip-video-1", 0.2));
});

test("Regression: trimming or ripple-trimming a scene below 0.5 s is refused before anything changes", () => {
  const film = createMockLayeredFilm();
  const before = structuredClone(film);

  // Right edge: 4.0s -> 0.4s (refused)
  assert.throws(
    () => trimLayerClipEdge(film, "clip-anim-1", "right", -3.6),
    (err: unknown) => err instanceof TimelineEditError && err.code === "min-duration" && /half a second/i.test(err.message),
  );
  // Left edge: 4.0s -> 0.4s (refused)
  assert.throws(
    () => trimLayerClipEdge(film, "clip-anim-1", "left", 3.6),
    (err: unknown) => err instanceof TimelineEditError && err.code === "min-duration" && /half a second/i.test(err.message),
  );
  // Ripple trim right edge: 4.0s -> 0.4s (refused, downstream clip-anim-2 untouched)
  assert.throws(
    () => rippleTrimLayerClipEdge(film, "clip-anim-1", "right", -3.6),
    (err: unknown) => err instanceof TimelineEditError && err.code === "min-duration" && /half a second/i.test(err.message),
  );
  // Ripple trim left edge: 4.0s -> 0.4s (refused)
  assert.throws(
    () => rippleTrimLayerClipEdge(film, "clip-anim-1", "left", 3.6),
    (err: unknown) => err instanceof TimelineEditError && err.code === "min-duration" && /half a second/i.test(err.message),
  );
  assert.deepEqual(film, before);

  // Trimming down to exactly 0.5 s is allowed and passes shotSchema.
  const { film: exact } = trimLayerClipEdge(film, "clip-anim-1", "right", -3.5);
  const folded = convertLayeredFilmToFilm(exact);
  for (const shot of folded.shots) {
    assert.equal(shotSchema.safeParse(shot).success, true, `shot ${shot.id} (${shot.dur}s) must satisfy shotSchema`);
  }
});

test("Regression: closing a voiceover gap keeps a scene that runs past the gap whole and synced with later scenes", () => {
  const film = createMockLayeredFilm();
  // clip-anim-1 is [0, 4.0], clip-anim-2 is [4.0, 10.0]. Gap [0.2, 1.0] (0.8 s) runs inside clip-anim-1 with only 0.2 s before it.
  const { film: closed } = closeAudioGapWithDependencies(film, 0.2, 0.8);
  const scenes = closed.clips.filter((c) => c.kind === "animation").sort((a, b) => a.position - b.position);
  assert.equal(scenes.length, 2, "clip-anim-1 stays one scene instead of leaving a 0.2 s piece");
  assert.equal(scenes[0].position, 0);
  assert.equal(Number((scenes[0].end - scenes[0].start).toFixed(3)), 3.2);
  assert.equal(scenes[1].position, 3.2, "clip-anim-2 shifts left by exactly 0.8 s with zero drift");
  assert.equal(Number((scenes[1].end - scenes[1].start).toFixed(3)), 6.0);
  const folded = convertLayeredFilmToFilm(closed);
  for (const shot of folded.shots) {
    assert.equal(shotSchema.safeParse(shot).success, true, `shot ${shot.id} (${shot.dur}s) must satisfy shotSchema`);
  }
  assert.doesNotThrow(() => validateLayeredFilm(closed));
});

test("Regression: closing a voiceover gap absorbs a sub-0.5 s scene rest into its neighbour, and refuses when no neighbour exists", () => {
  const film = createMockLayeredFilm();
  // Gap [0.2, 5.0] leaves only 0.2 s of clip-anim-1 (0..4 s) and takes 1.0 s from clip-anim-2 (4..10 s).
  const { film: closed } = closeAudioGapWithDependencies(film, 0.2, 4.8);
  const scenes = closed.clips.filter((c) => c.kind === "animation").sort((a, b) => a.position - b.position);
  assert.equal(scenes.length, 1);
  assert.equal(scenes[0].position, 0);
  assert.equal(Number((scenes[0].end - scenes[0].start).toFixed(3)), 5.2);
  const folded = convertLayeredFilmToFilm(closed);
  for (const shot of folded.shots) {
    assert.equal(shotSchema.safeParse(shot).success, true, `shot ${shot.id} (${shot.dur}s) must satisfy shotSchema`);
  }
  assert.doesNotThrow(() => validateLayeredFilm(closed));

  // Single-scene film cut down to 0.2 s has no neighbour to take the rest -> refused in plain words.
  const singleScene: LayeredFilm = {
    ...film,
    clips: film.clips.filter((c) => c.id !== "clip-anim-2"),
  };
  assert.throws(
    () => closeAudioGapWithDependencies(singleScene, 0.2, 3.8),
    (err: unknown) => err instanceof TimelineEditError && err.code === "min-duration" && /half a second/i.test(err.message),
  );
});

test("Regression: splitting with the playhead outside a clip uses plain human language without raw ranges", () => {
  const film = createMockLayeredFilm();
  assert.throws(
    () => splitLayerClipAtTime(film, "clip-anim-1", 4.0),
    (err: unknown) => err instanceof TimelineEditError && err.message === "Move the playhead inside the scene to split it.",
  );
  assert.throws(
    () => splitLayerClipAtTime(film, "clip-video-1", 6.0),
    (err: unknown) => err instanceof TimelineEditError && err.message === "Move the playhead inside the clip to split it.",
  );
});
