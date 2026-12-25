/**
 * File Description: Test suite for the live timeline geometry helpers: sticky snapping with self-ignore and the transaction manager.
 * Inputs and outputs: timeline geometry fixtures and snap targets -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  TimelineTransactionManager,
} from "./updates";
import {
  collectSnapTargets,
  calculateStickySnap,
  type SnapTarget,
} from "./snap";
import type { Film } from "../../src/dl/schema";

// Builds a three-shot film fixture with explicit positions for snapping tests.
function createMockFilm(): Film {
  return {
    id: "test-geometry-film",
    title: "Test Geometry Film",
    fps: 30,
    chapters: ["ch1"],
    canvas: {
      nodes: [
        { id: "n1", label: "Node 1", x: 0, y: 0, w: 200, h: 60 },
        { id: "n2", label: "Node 2", x: 200, y: 0, w: 200, h: 60 },
      ],
      edges: [{ from: "n1", to: "n2", dashed: false }],
    },
    shots: [
      {
        id: "shot-1",
        ch: "ch1",
        position: 0,
        start: 0,
        end: 4.0,
        dur: 4.0,
        stage: "frame",
        look: "n1",
        move: "cut",
        drift: false,
        zoom: 1,
        blocks: [{ c: "StatCounter", to: 90, label: "Throughput", format: "plain" }],
      },
      {
        id: "shot-2",
        ch: "ch1",
        position: 4.0,
        start: 0,
        end: 6.0,
        dur: 6.0,
        stage: "frame",
        look: "n2",
        move: "pan",
        drift: false,
        zoom: 1,
        blocks: [{ c: "StatCounter", to: 95, label: "Efficiency", format: "plain" }],
      },
      {
        id: "shot-3",
        ch: "ch1",
        position: 10.0,
        start: 0,
        end: 5.0,
        dur: 5.0,
        stage: "frame",
        look: "n1",
        move: "pan",
        drift: false,
        zoom: 1,
        blocks: [{ c: "StatCounter", to: 99, label: "Accuracy", format: "plain" }],
      },
    ],
  };
}

// G-4: Pattern 3 Sticky Snapping with Self-Ignore
test("G-4: Snapping excludes dragged clip ID and maintains 12px stickiness", () => {
  const film = createMockFilm();
  // Collect targets ignoring shot-2 (id: "shot-2")
  const targets = collectSnapTargets(film, 5.0, 15.0, ["shot-2"]);
  // Target list must contain shot-1 (0s, 4.0s) and shot-3 (10.0s, 15.0s), but NOT shot-2
  const shot2Targets = targets.filter((t) => t.sourceId === "shot-2");
  assert.equal(shot2Targets.length, 0);

  // Test stickiness: once snapped to 4.0s target, holds within 12px tolerance (at zoom 40px/s: 12px = 0.3s)
  const activeSnap = targets.find((t) => t.timeSec === 4.0)!;
  const stickyResult = calculateStickySnap(4.2, targets, 40, activeSnap, 12);
  assert.equal(stickyResult.snappedTimeSec, 4.0);
  assert.equal(stickyResult.hasSnapped, true);

  // Moving beyond 12px (0.4s away) breaks snap
  const brokenResult = calculateStickySnap(4.45, targets, 40, activeSnap, 12);
  assert.equal(brokenResult.snappedTimeSec, 4.45);
  assert.equal(brokenResult.hasSnapped, false);
});

// TB-3: A drag released within the snap threshold of the playhead lands exactly on the playhead frame
test("TB-3: A drag released within snap threshold of the playhead lands exactly on the playhead frame", () => {
  const snapTargets: SnapTarget[] = [{ timeSec: 7.233, type: "playhead", label: "playhead" }];
  const { snappedTimeSec, activeSnap } = calculateStickySnap(7.3, snapTargets, 40, null, 12);
  assert.equal(snappedTimeSec, 7.233);
  assert.equal(activeSnap?.type, "playhead");
});

// TB-4: Snapping to another track's clip boundary produces an exact boundary match, not an approximate one
test("TB-4: Snapping to another track's clip boundary produces an exact boundary match, not an approximate one", () => {
  const snapTargets: SnapTarget[] = [{ timeSec: 10.0, type: "boundary", label: "shot-2 cut" }];
  const { snappedTimeSec, activeSnap } = calculateStickySnap(10.15, snapTargets, 40, null, 12);
  assert.equal(snappedTimeSec, 10.0);
  assert.equal(activeSnap?.type, "boundary");
});

// TB-5: Alt-drag places the clip at the raw cursor position with no snap applied
test("TB-5: Alt-drag places the clip at the raw cursor position with no snap applied", () => {
  const snapTargets: SnapTarget[] = [{ timeSec: 10.0, type: "boundary" }];
  const { snappedTimeSec, activeSnap } = calculateStickySnap(10.15, snapTargets, 40, null, 0);
  assert.equal(snappedTimeSec, 10.15);
  assert.equal(activeSnap, null);
});

test("Negative Assertion 3: Empty undo stack returns null cleanly without throwing", () => {
  const txManager = new TimelineTransactionManager(50);
  const film = createMockFilm();
  assert.equal(txManager.undo(film), null);
  assert.equal(txManager.redo(film), null);
});
