/**
 * File Description: Seeded property tests for Cinema camera moves (captain's 2026-12-24 camera order): every accepted move lands exactly on its last shown frame and holds, push and pull change zoom monotonically, composed moves multiply, and no accepted pan or zoom ever moves faster than the review camera speed limit between two frames.
 * Inputs and outputs: Randomly generated shot spans and push/pull/pan declarations -> assertions on cameraStateAtFrame over every frame.
 * Used by: bun run test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { THRESHOLDS } from "../review/thresholds";
import { forAll, pick, randFloat, randInt } from "../testSupport/propertyTest";
import { cameraStateAtFrame, resolveCameraMove, type ResolvedCameraMove } from "./camera";
import type { CinemaCameraMove } from "./schema";

const FPS = 30;
const WIDTH = 1080;

/** One generated shot with sequential camera moves inside it. */
interface Case {
  shotStart: number;
  shotEnd: number;
  moves: ResolvedCameraMove[];
}

// Generates a shot and up to three sequential moves, keeping only those the resolver accepts.
function generate(rand: () => number): Case {
  const shotStart = randInt(rand, 0, 300);
  const shotEnd = shotStart + randInt(rand, 8, 360);
  const count = randInt(rand, 1, 3);
  const moves: ResolvedCameraMove[] = [];
  let cursor = shotStart;
  for (let i = 0; i < count && cursor < shotEnd - 2; i++) {
    const start = randInt(rand, cursor, shotEnd - 2);
    const end = randInt(rand, start + 2, shotEnd);
    const kind = pick(rand, ["push", "pull", "pan"] as const);
    const move: CinemaCameraMove =
      kind === "pan"
        ? { move: "pan", direction: pick(rand, ["left", "right", "up", "down"] as const), distance: randFloat(rand, 0.04, 0.3), ease: pick(rand, ["smooth", "expo"] as const) }
        : { move: kind, amount: randFloat(rand, 0.05, 0.4), ease: pick(rand, ["smooth", "expo"] as const) };
    try {
      moves.push(
        resolveCameraMove({ move, shotId: "s", index: i, startSec: start / FPS, endSec: end / FPS, shotStartFrame: shotStart, shotEndFrame: shotEnd, fps: FPS, refWidth: WIDTH }),
      );
      cursor = end;
    } catch {
      // A move the resolver refuses (too fast) is not part of the film; the property only covers accepted moves.
    }
  }
  return { shotStart, shotEnd, moves };
}

test("camera property 2026-12-24: accepted moves land on their last shown frame, hold, compose and never exceed the pan or zoom speed limit", () => {
  forAll("cinema camera moves", generate, ({ shotStart, shotEnd, moves }) => {
    const before = cameraStateAtFrame(moves, "s", shotStart);
    if (moves.every((move) => move.startFrame > shotStart)) assert.deepEqual(before, { zoom: 1, panX: 0, panY: 0 });

    const last = cameraStateAtFrame(moves, "s", shotEnd - 1);
    const zoom = moves.reduce((product, move) => product * move.zoomRatio, 1);
    const panX = moves.reduce((sum, move) => sum + move.panX, 0);
    const panY = moves.reduce((sum, move) => sum + move.panY, 0);
    assert.ok(Math.abs(last.zoom - zoom) < 1e-9, `composed zoom ${last.zoom} != ${zoom}`);
    assert.ok(Math.abs(last.panX - panX) < 1e-6 && Math.abs(last.panY - panY) < 1e-6, "composed pan");

    for (const move of moves) {
      const landed = cameraStateAtFrame([move], "s", move.endFrame - 1);
      assert.ok(Math.abs(landed.zoom - move.zoomRatio) < 1e-9, `${move.id} lands its zoom on its last shown frame`);
      assert.ok(Math.abs(landed.panX - move.panX) < 1e-6 && Math.abs(landed.panY - move.panY) < 1e-6, `${move.id} lands its pan`);
      let previous = cameraStateAtFrame([move], "s", move.startFrame);
      for (let frame = move.startFrame + 1; frame < shotEnd; frame++) {
        const state = cameraStateAtFrame([move], "s", frame);
        if (move.zoomRatio > 1) assert.ok(state.zoom >= previous.zoom - 1e-12, `${move.id} push never zooms back out`);
        if (move.zoomRatio < 1) assert.ok(state.zoom <= previous.zoom + 1e-12, `${move.id} pull never zooms back in`);
        const speed = (Math.hypot(state.panX - previous.panX, state.panY - previous.panY) / WIDTH) * FPS;
        assert.ok(speed <= THRESHOLDS.camera.maxSpeedWidthPerSec + 1e-6, `${move.id} pans at ${speed.toFixed(4)} widths/s between frames ${frame - 1} and ${frame}`);
        const zoomSpeed = Math.abs(Math.log(state.zoom / previous.zoom)) * FPS;
        assert.ok(zoomSpeed <= THRESHOLDS.camera.maxSpeedWidthPerSec + 1e-6, `${move.id} zooms at ${zoomSpeed.toFixed(4)} ln-units/s between frames ${frame - 1} and ${frame}`);
        previous = state;
      }
    }
  });
});
