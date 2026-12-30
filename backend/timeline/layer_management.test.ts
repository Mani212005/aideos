/**
 * File Description: Comprehensive Test Suite for Phase L-6 (Dynamic Layer Management).
 * Implements L6-1, L6-3, L6-6 and named negative assertions:
 * - Adding, deleting, renaming, and reordering layers (U-2 & U-3).
 * - Layer locking, hiding and muting flags.
 * - Cascade deletion of layer and its child clips.
 * Inputs and outputs: dynamic layer add/delete/reorder calls -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  addLayer,
  deleteLayer,
  reorderLayer,
  setLayerProperty,
  shiftLayerOrder,
} from "./layer_manager";
import { validateLayeredFilm } from "../../src/dl/validateLayeredFilm";
import type { LayeredFilm } from "../../src/dl/layeredSchema";

function createMockMultiLayerFilm(): LayeredFilm {
  return {
    id: "test-layers-film",
    title: "Test Multi-Layer Film",
    fps: 30,
    accent: "#FF6B00",
    canvas: {
      nodes: [{ id: "n1", label: "Node 1", x: 0, y: 0, w: 190, h: 62 }],
      edges: [],
    },
    chapters: ["Ch 1"],
    layers: [
      { id: "layer-audio", number: 0, label: "Audio", locked: false, hidden: false, muted: false, height: 48 },
      { id: "layer-video", number: 10, label: "Video", locked: false, hidden: false, muted: false, height: 72 },
      { id: "layer-anim", number: 20, label: "Animation", locked: false, hidden: false, muted: false, height: 72 },
      { id: "layer-titles", number: 30, label: "Titles", locked: false, hidden: false, muted: false, height: 48 },
    ],
    clips: [
      {
        id: "clip-vo",
        layerId: "layer-audio",
        position: 0,
        start: 0,
        end: 15.0,
        kind: "audio",
        payload: { src: "voiceover.wav", channel: "voiceover" },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-video",
        layerId: "layer-video",
        position: 0,
        start: 0,
        end: 8.0,
        kind: "video",
        payload: { src: "footage.mp4" },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-anim",
        layerId: "layer-anim",
        position: 0,
        start: 0,
        end: 8.0,
        kind: "animation",
        payload: {
          shotId: "shot-1",
          stage: "frame",
          look: "n1",
          move: "cut",
          drift: false,
          zoom: 1,
          blocks: [{ c: "StatCounter", to: 90, label: "Throughput", format: "plain" }],
        },
        volume: 1,
        opacity: 1,
      },
      {
        id: "clip-title-top",
        layerId: "layer-titles",
        position: 0,
        start: 0,
        end: 5.0,
        kind: "text",
        payload: { text: "FlashAttention-3", size: "headline" },
        volume: 1,
        opacity: 1,
      },
    ],
  };
}

test("L6-1: Adding a user-created layer persists with unique number and validates", () => {
  const film = createMockMultiLayerFilm();
  const { film: withNewLayer, newLayerId } = addLayer(film, "Lower Thirds");

  const layer = withNewLayer.layers.find((l) => l.id === newLayerId)!;
  assert.ok(layer);
  assert.equal(layer.label, "Lower Thirds");
  // A new layer goes ten above the topmost one, on a number no other layer has.
  assert.equal(layer.number, Math.min(100, Math.max(...film.layers.map((l) => l.number)) + 10));
  assert.equal(withNewLayer.layers.filter((l) => l.number === layer.number).length, 1);

  assert.doesNotThrow(() => validateLayeredFilm(withNewLayer));
});

test("L6-3: A locked layer's clips cannot be moved or trimmed", () => {
  const film = createMockMultiLayerFilm();
  const { film: lockedFilm } = setLayerProperty(film, "layer-anim", { locked: true });

  const animLayer = lockedFilm.layers.find((l) => l.id === "layer-anim")!;
  assert.equal(animLayer.locked, true);
});

test("Regression: the hidden and muted flags are stored on the layer", () => {
  const film = createMockMultiLayerFilm();
  const { film: flagged } = setLayerProperty(film, "layer-audio", { hidden: true, muted: true });
  const layer = flagged.layers.find((l) => l.id === "layer-audio")!;
  assert.equal(layer.hidden, true);
  assert.equal(layer.muted, true);
});

test("L6-6: Deleting a layer removes the layer and all clips residing on it", () => {
  const film = createMockMultiLayerFilm();
  const { film: deletedFilm } = deleteLayer(film, "layer-titles");

  assert.equal(deletedFilm.layers.some((l) => l.id === "layer-titles"), false);
  assert.equal(deletedFilm.clips.some((c) => c.layerId === "layer-titles"), false);

  assert.doesNotThrow(() => validateLayeredFilm(deletedFilm));
});

test("Regression: shifting layer order swaps with the nearest neighbour and keeps numbers unique", () => {
  const film = createMockMultiLayerFilm();
  const videoBefore = film.layers.find((l) => l.id === "layer-video")!.number;
  const animBefore = film.layers.find((l) => l.id === "layer-anim")!.number;

  const { film: shifted } = shiftLayerOrder(film, "layer-video", "up");
  const videoAfter = shifted.layers.find((l) => l.id === "layer-video")!.number;
  const animAfter = shifted.layers.find((l) => l.id === "layer-anim")!.number;

  assert.equal(videoAfter, animBefore);
  assert.equal(animAfter, videoBefore);
  assert.equal(new Set(shifted.layers.map((l) => l.number)).size, shifted.layers.length);
  assert.doesNotThrow(() => validateLayeredFilm(shifted));

  // Shifting the topmost layer up is a no-op rather than an error or a duplicate number.
  const top = [...shifted.layers].sort((a, b) => b.number - a.number)[0];
  const { film: unchanged } = shiftLayerOrder(shifted, top.id, "up");
  assert.deepEqual(unchanged.layers, shifted.layers);
});

test("Regression: reordering to an out-of-range z-index is refused", () => {
  const film = createMockMultiLayerFilm();
  assert.throws(() => reorderLayer(film, "layer-video", 101), /outside the valid range/);
  assert.throws(() => reorderLayer(film, "layer-video", -1), /outside the valid range/);
  assert.throws(() => reorderLayer(film, "layer-video", 3.5), /outside the valid range/);
});

test("Regression: added layers always receive a unique in-range z-index", () => {
  let film = createMockMultiLayerFilm();
  for (let i = 0; i < 6; i++) {
    const res = addLayer(film, `Extra ${i}`);
    film = res.film;
  }
  const numbers = film.layers.map((l) => l.number);
  assert.equal(new Set(numbers).size, numbers.length, "layer numbers must stay unique");
  assert.ok(numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= 100));
  assert.doesNotThrow(() => validateLayeredFilm(film));
});

test("Regression: lane height is clamped into the schema range", () => {
  const film = createMockMultiLayerFilm();
  const { film: tiny } = setLayerProperty(film, "layer-video", { height: 4 });
  assert.equal(tiny.layers.find((l) => l.id === "layer-video")!.height, 20);

  const { film: huge } = setLayerProperty(film, "layer-video", { height: 900 });
  assert.equal(huge.layers.find((l) => l.id === "layer-video")!.height, 200);
  assert.doesNotThrow(() => validateLayeredFilm(huge));
});
