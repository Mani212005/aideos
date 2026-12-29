/**
 * File Description: Unit tests for Deck Flip Cinema Shots panel logic: caption drag clamping, single undo step per drag, HUD danger checks, scrubber windowing, and readable labels.
 * Inputs and outputs: Synthetic pointer coordinates, shot counts, and raw shot IDs -> assertions on clamped Y values, undo commit counts, and window indices.
 * Used by: bun run test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  captionYBounds,
  captionYFromPointer,
  clampCaptionY,
  clampCueOffset,
  createCaptionDragSession,
  formatCueShort,
  formatGroundName,
  formatShotName,
  isCaptionInDangerZone,
  nudgeCaptionY,
  pickDefaultCaptionIndex,
  scrubberWindow,
  shotStillSignature,
} from "../../editor/src/components/cinema/cinemaPanelLogic";

test("caption Y clamping and pointer mapping respect wide and portrait limits", () => {
  const wide = captionYBounds(true);
  assert.equal(wide.min, 760);
  assert.equal(wide.max, 1000);
  assert.equal(clampCaptionY(100, true), 760);
  assert.equal(clampCaptionY(1500, true), 1000);
  assert.equal(clampCaptionY(929, true), 928);

  const stage = { top: 100, height: 200 };
  // Top of stage clamps to wide min (760), bottom of stage clamps to wide max (1000).
  assert.equal(captionYFromPointer(100, stage, 1080, true), 760);
  assert.equal(captionYFromPointer(300, stage, 1080, true), 1000);
  // 80% down a 1080p stage is 864px (already on step 4).
  assert.equal(captionYFromPointer(260, stage, 1080, true), 864);

  // Portrait bounds clamp cleanly to [880, 1145].
  const tall = captionYBounds(false);
  assert.equal(tall.min, 880);
  assert.equal(tall.max, 1145);
  assert.equal(clampCaptionY(200, false), 880);
  assert.equal(clampCaptionY(1900, false), 1145);
  assert.equal(captionYFromPointer(100, stage, 1920, false), 880);
  assert.equal(captionYFromPointer(300, stage, 1920, false), 1145);

  // HUD safe-area danger triggers when dragged too low in both formats.
  assert.equal(isCaptionInDangerZone(929, true), false);
  assert.equal(isCaptionInDangerZone(960, true), true);
  assert.equal(isCaptionInDangerZone(1122, false), false);
  assert.equal(isCaptionInDangerZone(1144, false), true);
});

test("caption drag session emits exactly one undo commit per gesture", () => {
  const commits: number[] = [];
  const stage = { top: 0, height: 270 };
  const session = createCaptionDragSession(929, true, (finalY) => commits.push(finalY));

  // Simulate many pointermove samples across the stage.
  const y1 = session.move(210, stage, 1080); // 840
  const y2 = session.move(200, stage, 1080); // 800
  const y3 = session.move(250, stage, 1080); // 1000 (clamped)
  const y4 = session.move(225, stage, 1080); // 900
  assert.equal(y1, 840);
  assert.equal(y2, 800);
  assert.equal(y3, 1000);
  assert.equal(y4, 900);
  assert.equal(commits.length, 0, "pointermove must never commit intermediate undo steps");

  assert.equal(session.end(), true);
  assert.deepEqual(commits, [900], "pointerup must commit exactly one undo step with the final Y");
  assert.equal(session.end(), false, "repeated end calls must be a no-op");
  assert.deepEqual(commits, [900]);
});

test("caption drag session skips commit when height returns to start or cancels", () => {
  const commits: number[] = [];
  const stage = { top: 0, height: 270 };

  const noChange = createCaptionDragSession(864, true, (y) => commits.push(y));
  noChange.move(200, stage, 1080);
  noChange.move(216, stage, 1080); // 864 again
  assert.equal(noChange.end(), false);
  assert.equal(commits.length, 0);

  const canceled = createCaptionDragSession(929, true, (y) => commits.push(y));
  canceled.move(200, stage, 1080);
  canceled.cancel();
  assert.equal(canceled.end(), false);
  assert.equal(commits.length, 0);
});

test("keyboard caption nudges clamp cleanly at min and max", () => {
  assert.equal(nudgeCaptionY(928, -4, true), 924);
  assert.equal(nudgeCaptionY(760, -20, true), 760);
  assert.equal(nudgeCaptionY(996, 20, true), 1000);
  assert.equal(nudgeCaptionY(1140, 20, false), 1145);
});

test("scrubber window handles 1 shot, 5 shots, and 30 shots without losing selection", () => {
  assert.deepEqual(scrubberWindow(0, 0, 5).indices, []);
  assert.deepEqual(scrubberWindow(1, 0, 5).indices, [0]);
  assert.deepEqual(scrubberWindow(5, 2, 5).indices, [0, 1, 2, 3, 4]);
  assert.deepEqual(scrubberWindow(30, 0, 5).indices, [0, 1, 2, 3, 4]);
  assert.deepEqual(scrubberWindow(30, 15, 5).indices, [13, 14, 15, 16, 17]);
  assert.deepEqual(scrubberWindow(30, 29, 5).indices, [25, 26, 27, 28, 29]);
});

test("shot names, grounds, cues, and cue offsets format cleanly without raw IDs", () => {
  assert.equal(formatShotName("ticket-in"), "Ticket in");
  assert.equal(formatShotName("billing_dock"), "Billing dock");
  assert.equal(formatShotName("cartridgeSwap"), "Cartridge swap");
  assert.equal(formatShotName("shot-03"), "Shot 3");
  assert.equal(formatGroundName("cobalt"), "Cobalt");

  assert.equal(
    formatCueShort({ kind: "word", word: "plug", occurrence: 1, anchor: "start", offsetSec: 0 }),
    'On "plug"',
  );
  assert.equal(
    formatCueShort({ kind: "word", word: "plug", occurrence: 1, anchor: "start", offsetSec: -0.1 }),
    'On "plug" -0.10s',
  );
  assert.equal(formatCueShort({ kind: "time", sec: 0 }), "Starts film");

  assert.equal(clampCueOffset(-2.5), -1);
  assert.equal(clampCueOffset(1.4), 1);
  assert.equal(clampCueOffset(0.1000000001), 0.1);
});

test("pickDefaultCaptionIndex matches the still frame, skips prior-shot overlap, and handles gaps or empty shots", () => {
  // Overlap from the previous shot (frames 35..72) while Billing dock starts at 66 and its still is at 101.
  const billingDockCaptions = [
    { startFrame: 35, endFrame: 72 },
    { startFrame: 76, endFrame: 138 },
  ];
  assert.equal(pickDefaultCaptionIndex(billingDockCaptions, 66, 101), 1);

  // When no caption covers the still's frame, take the first caption that starts inside the shot.
  assert.equal(pickDefaultCaptionIndex(billingDockCaptions, 66, 74), 1);
  assert.equal(pickDefaultCaptionIndex(billingDockCaptions, 66, undefined), 1);

  // When no caption starts inside the shot (only a trailing overlap from the previous shot), fall back to index 0.
  const trailingOnly = [{ startFrame: 20, endFrame: 75 }];
  assert.equal(pickDefaultCaptionIndex(trailingOnly, 66, 95), 0);

  // When the shot has no captions at all, return -1.
  assert.equal(pickDefaultCaptionIndex([], 66, 101), -1);
});

test("shotStillSignature changes when the effective Darkroom finish changes", () => {
  const base = {
    filmId: "demo",
    format: "long",
    width: 1920,
    height: 1080,
    shotId: "ticket-in",
    startFrame: 0,
    endFrame: 66,
    ground: "cobalt",
    flashOnCut: false,
    camera: [],
    params: {},
    paletteKey: "{}",
  };
  const noneSig = shotStillSignature({ ...base, darkroomPreset: null });
  const warmSig = shotStillSignature({ ...base, darkroomPreset: "35mm-warm" });
  const noirSig = shotStillSignature({ ...base, darkroomPreset: "noir-grain" });
  assert.notEqual(noneSig, warmSig);
  assert.notEqual(warmSig, noirSig);
  assert.equal(shotStillSignature({ ...base, darkroomPreset: undefined }), noneSig);
});
