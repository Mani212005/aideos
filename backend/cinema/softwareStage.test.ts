/**
 * File Description: Tests that the software Cinema stage draws a frame the same whatever frame it drew before, so the backdrop it keeps between frames can never leak into a frame with another ground, glow or size.
 * Inputs and outputs: hand-packed frames with one textured box and one overlay -> assertions on the RGBA bytes.
 * Used by: bun run test via the backend test glob.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { PackedFrame } from "./craft/math3d";
import { renderFrameSoftware, type SoftwareAtlas } from "./craft/softwareStage";

const ATLAS: SoftwareAtlas = { width: 4, height: 4, rgba: Uint8Array.from({ length: 64 }, (_, i) => (i * 37) % 256) };

// Packs one frame: a tilted textured box, one overlay, and the given backdrop top, glow and bottom values.
function frame(backdrop: number[]): PackedFrame {
  const buffer = Buffer.alloc(8 + (24 + 48) * 4);
  buffer.writeInt32LE(1, 0);
  buffer.writeInt32LE(1, 4);
  const floats = new Float32Array(buffer.buffer, buffer.byteOffset + 8, 72);
  floats.set([4, 2, 0, 0, ...backdrop, 0, 1.5]);
  floats.set([96, 64], 18);
  floats.set([0, 0, 0, 0, 0.5, 0.1, 0, 0, -0.1, 0.4, 0, 0, 0, 0, 0.3, 0, 0.8, 0.4, 0.2, 1, 0, 0, 4, 4], 24);
  floats.set([48, 12, 30, 10, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0.8, 0, 0, 4, 4], 48);
  return { buffer } as PackedFrame;
}

test("the software stage draws a frame the same after a frame with another ground, glow or size", () => {
  const paper = [0.9, 0.88, 0.8, 0.1, 0.7, 0.68, 0.6];
  const draw = (backdrop: number[], width = 96, height = 64) => renderFrameSoftware(frame(backdrop), ATLAS, width, height);
  const first = draw(paper);
  assert.ok(new Set(first).size > 50, "the frame must hold a real picture");
  for (let i = 0; i < paper.length; i++) {
    const other = draw(paper.map((v, k) => (k === i ? v / 2 : v)));
    assert.ok(!other.equals(first), `backdrop value ${i} must change the picture`);
    assert.ok(draw(paper).equals(first), `the paper frame changed after a frame with another backdrop value ${i}`);
  }
  assert.equal(draw(paper, 48, 32).length, 48 * 32 * 4);
  assert.ok(draw(paper, 64, 96).length === first.length && draw(paper).equals(first), "the paper frame changed after one of another size");
});
