/**
 * File Description: Expect tests of the footage emitter's measured facts (native Phase 2 step P2.7), each table taken from Remotion's own pieces: the source frame `<OffthreadVideo>`'s compositor returned at every film frame for clips at 12.5, 15, 16 and 24 fps (its nearest presentation time, the later frame on a tie, the last past the end), the colour conversion it applied by tags, range and size, and where Blink painted the `object-fit: cover` frame of the fixture clips in both formats.
 * Inputs and outputs: synthetic probes and frame sizes -> source frame indices, colour conversions and pixel-snapped rects compared with the measured values.
 * Used by: bun run test (node --test on the npm path).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { heroMediaRect, sourceFrameAt, type FootageProbe } from "./emitFootage";
import { compositorColor } from "../nativeRenderer";

/** A constant-frame-rate probe the way ffprobe reports an mp4 written by x264 (time base 1/(fps x 1024)). */
function cfrProbe(fps: number, frames: number): FootageProbe {
  const den = Math.round(fps * 1024);
  return { sha256: "0".repeat(64), width: 320, height: 240, pts: Array.from({ length: frames }, (_, i) => i * 1024), timeBase: [1, den], color: { matrix: "bt601", range: "limited" }, sound: false };
}

test("the source frame at each film frame is the one Remotion's compositor returned", () => {
  // Film frames 0 to 39 of a 30 fps film (time k / 30), as the compositor answered for each clip.
  const measured: Record<number, number[]> = {
    15: [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15, 16, 16, 17, 17, 18, 18, 19, 19, 20],
    12.5: [0, 0, 1, 1, 2, 2, 3, 3, 3, 4, 4, 5, 5, 5, 6, 6, 7, 7, 8, 8, 8, 9, 9, 10, 10, 10, 11, 11, 12, 12, 13, 13, 13, 14, 14, 15, 15, 15, 16, 16],
    24: [0, 1, 2, 2, 3, 4, 5, 6, 6, 7, 8, 9, 10, 10, 11, 12, 13, 14, 14, 15, 16, 17, 18, 18, 19, 20, 21, 22, 22, 23, 24, 25, 26, 26, 27, 28, 29, 30, 30, 31],
  };
  for (const [fps, want] of Object.entries(measured)) {
    const probe = cfrProbe(Number(fps), 120);
    assert.deepEqual(want.map((_, k) => sourceFrameAt(probe, k, 30)), want, `${fps} fps`);
  }
  // The 16 fps B-roll shape: t = 0.03125 and 0.09375 fall exactly between two frames and take the later one; 5.9 s is frame 94;
  // past the clip (6.5 s, 10 s) the compositor keeps showing the last frame.
  const broll = { ...cfrProbe(16, 96), timeBase: [1, 16384] as [number, number] };
  assert.deepEqual([0.03125, 0.0625, 0.09375, 0.1, 5.9, 6.5, 10].map((t) => sourceFrameAt(broll, t * 30, 30)), [1, 1, 2, 2, 94, 95, 95]);
});

test("the colour conversion is the one Remotion's compositor applied", () => {
  // Untagged limited range: BT.709 from 720 rows up (1278 x 720, 576 x 1024), BT.601 below (1280 x 718, 1024 x 576, 832 x 480).
  for (const h of [720, 1024, 1080]) assert.deepEqual(compositorColor(false, "unknown", h), { matrix: "bt709", range: "limited" });
  for (const h of [480, 576, 704, 718]) assert.deepEqual(compositorColor(false, "unknown", h), { matrix: "bt601", range: "limited" });
  // Tagged: as tagged, whatever the size.
  assert.deepEqual(compositorColor(false, "bt709", 480), { matrix: "bt709", range: "limited" });
  assert.deepEqual(compositorColor(false, "smpte170m", 720), { matrix: "bt601", range: "limited" });
  assert.deepEqual(compositorColor(false, "bt470bg", 1080), { matrix: "bt601", range: "limited" });
  // Full range is BT.601 even when tagged BT.709 and from 720 rows up.
  assert.deepEqual(compositorColor(true, "bt709", 720), { matrix: "bt601", range: "full" });
  assert.deepEqual(compositorColor(true, "unknown", 480), { matrix: "bt601", range: "full" });
});

test("the hero frame image sits where Blink paints an object-fit cover image at 50% 45%", () => {
  // The fixture clips, both formats (the rects the emitted IR carries, measured at SSIM 0.99995 long and 0.9998 reel with the scrim off).
  assert.deepEqual(heroMediaRect(1920, 1080, 832, 480), { x: 0, y: -12, w: 1920, h: 1107 });
  assert.deepEqual(heroMediaRect(1080, 1920, 832, 480), { x: -1124, y: 0, w: 3328, h: 1920 });
  assert.deepEqual(heroMediaRect(1920, 1080, 1280, 720), { x: 0, y: 0, w: 1920, h: 1080 });
  assert.deepEqual(heroMediaRect(1080, 1920, 1280, 720), { x: -1167, y: 0, w: 3414, h: 1920 });
});
