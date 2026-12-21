/**
 * File Description: Check adaptive room selection, vocal mastering and music ducking offline.
 * Inputs and outputs: Synthetic FFmpeg sources -> measured audio assertions.
 * Used by: bun scripts/bunTest.ts and CI.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { analyzeRoom, estimateRoom, runAudio } from "./analyzeRoom";
import { cinemaDuck } from "./cinemaDuck";
import { polishFilters, studioPolish } from "./studioPolish";
import { execFileSyncBounded } from "../../proc";

test("adaptive room estimates ignore digital gaps and select all three strengths", () => {
  assert.deepEqual(estimateRoom([-Infinity, -60, -18]), { noiseFloorDb: -60, snrDb: 42, strength: "quiet" });
  assert.equal(estimateRoom([-44, -19]).strength, "moderate");
  assert.equal(estimateRoom([-32, -18]).strength, "noisy-room");
  assert.throws(() => estimateRoom([-Infinity]), /No audible/);
});

test("quiet and max-dry override adaptive cleanup without changing the vocal EQ", () => {
  const room = { ...estimateRoom([-44, -19]), integratedLufs: -20, lraLu: 8, truePeakDbtp: -3 };
  const graphs = (["quiet", "adaptive", "max-dry"] as const).map((mode) => polishFilters(room, mode));
  const reductions = graphs.map((graph) => Number(graph.match(/afftdn=nr=(\d+)/)?.[1]));
  assert.ok(reductions[0] < reductions[1] && reductions[1] < reductions[2]);
  assert.equal(new Set(graphs.map((graph) => graph.slice(graph.indexOf("equalizer")))).size, 1);
});

test("measured mastering preserves a wide performance, duration and 48 kHz mono output", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-booth-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "levels.wav");
  const output = path.join(dir, "master.wav");
  runAudio(["-f", "lavfi", "-i", "sine=frequency=800:duration=16:sample_rate=48000",
    "-af", "volume='if(lt(t,8),0.35,1)':eval=frame", input]);
  assert.throws(() => studioPolish(input, input), /separate/);
  const before = analyzeRoom(input);
  assert.ok(before.lraLu > 8 && before.lraLu < 10);
  const { after } = studioPolish(input, output);
  assert.ok(after.lraLu >= 6 && after.lraLu <= 10);
  assert.ok(Math.abs(after.integratedLufs + 14) <= 0.3 && after.truePeakDbtp <= -1);
  const pcm = execFileSyncBounded("ffmpeg", ["-v", "error", "-i", output, "-f", "s16le", "-"],
    { encoding: "buffer", maxBuffer: 2000000 });
  assert.equal(pcm.length, 16 * 48000 * 2);
});

test("cinemaDuck carves the vocal band, ducks on speech and recovers after a short voice track", () => {
  const pcm = execFileSyncBounded("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=2450:d=4:r=48000",
    "-f", "lavfi", "-i", "sine=f=400:d=1:r=48000,adelay=1000:all=1",
    "-filter_complex", cinemaDuck(), "-map", "[ducked]", "-f", "s16le", "-"], { encoding: "buffer" });
  assert.equal(pcm.length, 4 * 48000 * 2);
  // Measure a steady 100 ms interval away from compressor transitions.
  function peak(start: number): number {
    let max = 0;
    for (let i = start * 48000; i < start * 48000 + 4800; i++) max = Math.max(max, Math.abs(pcm.readInt16LE(i * 2)));
    return max;
  }
  const bed = peak(0.5);
  assert.ok(bed > 2800 && bed < 3400);
  assert.ok(peak(1.5) < bed * 0.65);
  assert.ok(peak(3.5) > bed * 0.95);
});

test("adaptive cleanup improves measured SNR during alternating tone and pink room noise", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-booth-noise-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "noise.wav");
  runAudio(["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.08:r=48000:d=10:seed=42",
    "-f", "lavfi", "-i", "sine=frequency=300:duration=10:sample_rate=48000",
    "-filter_complex", "[1:a]volume='if(lt(mod(t,2),1),0,1)':eval=frame[v];[0:a][v]amix=inputs=2:normalize=0", input]);
  const { before, after, strength } = studioPolish(input, path.join(dir, "clean.wav"));
  assert.equal(strength, "noisy-room");
  assert.ok(after.snrDb > before.snrDb);
  assert.ok(after.noiseFloorDb < before.noiseFloorDb);
});
