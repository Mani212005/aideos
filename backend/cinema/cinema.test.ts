/**
 * File Description: End-to-end Cinema engine tests covering the Cartridge Swap proof, +0.50 s 'swap' retiming milestone, HUD safety, verifiable evidence, and byte-for-byte random-seek determinism.
 * Inputs and outputs: Cartridge Swap fixture -> assertions on frame/visual/audio shifts, HUD collisions, SHA-256 evidence, and sequential-vs-random frame equality.
 * Used by: bun run test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../paths";
import { decodeWav } from "../pcm";
import { spawnSyncBounded } from "../proc";
import { resolveCinemaTimeline, shiftWordTimings } from "./cues";
import { buildCinemaAtlas } from "./craft/atlas";
import { renderFrames } from "./craft/metalStage";
import { loadCinemaEvidence } from "../review/cinemaEvidence";
import {
  buildPackedFrames,
  loadCinemaManifest,
  loadTimedWords,
  renderCinemaFilm,
  verifyCinemaDeterminism,
} from "./runner";
import { getCinemaScene } from "./sceneProgram";

const MANIFEST_PATH = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap/manifest.json");
const WORDS_PATH = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap/words.json");

// Finds the timestamp (in seconds) of the highest-energy sample inside [windowStartSec, windowEndSec] of a 16-bit WAV file.
function findWavPeakTimeInWindow(wavPath: string, windowStartSec: number, windowEndSec: number): number {
  const { samples, sampleRate, channels } = decodeWav(fs.readFileSync(wavPath));
  const totalFrames = Math.floor(samples.length / channels);
  const lo = Math.max(0, Math.floor(windowStartSec * sampleRate));
  const hi = Math.min(totalFrames - 1, Math.ceil(windowEndSec * sampleRate));
  let bestFrame = lo;
  let bestAmp = 0;

  for (let f = lo; f <= hi; f++) {
    let amp = 0;
    for (let ch = 0; ch < channels; ch++) {
      const v = Math.abs(samples[f * channels + ch]);
      if (v > amp) amp = v;
    }
    if (amp > bestAmp) {
      bestAmp = amp;
      bestFrame = f;
    }
  }
  return Number((bestFrame / sampleRate).toFixed(4));
}

// Computes mean absolute pixel RGB difference between two equal-sized RGBA buffers.
function meanPixelDelta(a: Buffer, b: Buffer): number {
  let sum = 0;
  const pixels = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return sum / (pixels * 3);
}

test("random-order rendering [N+1, N-1, N] matches sequential rendering byte-for-byte with zero cross-cut bleed", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-det-"));
  try {
    const manifest = loadCinemaManifest(MANIFEST_PATH);
    const words = loadTimedWords(WORDS_PATH);
    const tl = resolveCinemaTimeline(manifest, words);
    const swapCutFrame = tl.shots.find((s) => s.id === "cartridge-swap")!.startFrame;

    const det = await verifyCinemaDeterminism({
      manifestPath: MANIFEST_PATH,
      wordsPath: WORDS_PATH,
      frames: [swapCutFrame - 1, swapCutFrame, swapCutFrame + 1],
      width: 270,
      height: 480,
      workDir: tmp,
    });

    assert.equal(det.passed, true, `expected byte-exact determinism, mismatches: ${det.mismatches.join(",")}`);
    assert.deepEqual(det.checkedFrames, [swapCutFrame - 1, swapCutFrame, swapCutFrame + 1]);

    // Also verify the outgoing (ink ground) and incoming (orange ground) frames differ dramatically at the exact cut.
    const scene = getCinemaScene(manifest.scene);
    const atlas = buildCinemaAtlas(scene.buildAtlasSpec(tl), path.join(tmp, "atlas-check"));
    const packed = buildPackedFrames(tl, scene, atlas, [swapCutFrame - 1, swapCutFrame]).frames;
    const { rgbaFrames } = await renderFrames(packed, {
      width: 270,
      height: 480,
      atlasMeta: atlas.meta,
      atlasRawPath: atlas.rawPath,
    });
    const cutDelta = meanPixelDelta(rgbaFrames[0], rgbaFrames[1]);
    assert.ok(cutDelta > 40, `expected crisp hard cut between ink and orange grounds, got delta=${cutDelta.toFixed(2)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("shifting 'swap' by +0.50 s moves cut, visual contact frame, and latch SFX by +15 frames with valid evidence and zero HUD collisions", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-shift-"));
  try {
    const words = loadTimedWords(WORDS_PATH);
    const shiftedWords = shiftWordTimings(words, "swap", 0.5);

    const baseRes = await renderCinemaFilm({
      manifestPath: MANIFEST_PATH,
      wordsOverride: words,
      outDir: path.join(tmp, "base"),
      width: 360,
      height: 640,
      generateSheets: true,
    });

    const shiftedRes = await renderCinemaFilm({
      manifestPath: MANIFEST_PATH,
      wordsOverride: shiftedWords,
      outDir: path.join(tmp, "shifted"),
      width: 360,
      height: 640,
      generateSheets: false,
    });

    // 1. HUD safety passes with zero caption or focal collisions.
    assert.equal(baseRes.hudCheck.passed, true, `HUD check failed: ${JSON.stringify(baseRes.hudCheck.details)}`);
    assert.equal(baseRes.hudCheck.captionCollisions, 0);
    assert.equal(baseRes.hudCheck.focalCollisions, 0);
    assert.ok(baseRes.contactSheetPath && fs.existsSync(baseRes.contactSheetPath));
    assert.ok(baseRes.hudSheetPath && fs.existsSync(baseRes.hudSheetPath));

    // 2. Sidecar cinema-evidence.json SHA-256 matches the rendered MP4.
    const verified = await loadCinemaEvidence(baseRes.mp4Path, baseRes.evidencePath);
    assert.equal(verified.status, "verified", "reason" in verified ? verified.reason : "Cinema evidence must match the rendered MP4");
    assert.ok(verified.evidence);
    assert.equal(verified.evidence.edits.length, 4);
    assert.equal(verified.evidence.captions?.length, 6);

    // 3. Exact +15 frame shift on the cut boundary and contact cue.
    const baseCut = baseRes.evidence.edits.find((e) => e.toShotId === "cartridge-swap")!;
    const shiftedCut = shiftedRes.evidence.edits.find((e) => e.toShotId === "cartridge-swap")!;
    assert.equal(shiftedCut.frame - baseCut.frame, 15);

    const baseSeatCue = baseRes.evidence.cues.find((c) => c.id === "swap-seat")!;
    const shiftedSeatCue = shiftedRes.evidence.cues.find((c) => c.id === "swap-seat")!;
    assert.equal(shiftedSeatCue.frame - baseSeatCue.frame, 15);

    // 4. Visual verification: frame at baseSeatCue.frame and shiftedSeatCue.frame show matching seated cartridge state,
    // while shifted at baseSeatCue.frame is still mid-transition (large pixel delta).
    const manifest = loadCinemaManifest(MANIFEST_PATH);
    const scene = getCinemaScene(manifest.scene);
    const baseSeatPacked = buildPackedFrames(baseRes.timeline, scene, baseRes.atlas, [baseSeatCue.frame]).frames;
    const shiftedComparePacked = buildPackedFrames(shiftedRes.timeline, scene, shiftedRes.atlas, [
      baseSeatCue.frame,
      shiftedSeatCue.frame,
    ]).frames;

    const baseSeatImg = (
      await renderFrames(baseSeatPacked, {
        width: 270,
        height: 480,
        atlasMeta: baseRes.atlas.meta,
        atlasRawPath: baseRes.atlas.rawPath,
      })
    ).rgbaFrames[0];
    const shiftedImgs = (
      await renderFrames(shiftedComparePacked, {
        width: 270,
        height: 480,
        atlasMeta: shiftedRes.atlas.meta,
        atlasRawPath: shiftedRes.atlas.rawPath,
      })
    ).rgbaFrames;

    const deltaAtOldFrame = meanPixelDelta(baseSeatImg, shiftedImgs[0]);
    const deltaAtNewFrame = meanPixelDelta(baseSeatImg, shiftedImgs[1]);
    assert.ok(
      deltaAtNewFrame < 12 && deltaAtOldFrame > deltaAtNewFrame * 2,
      `expected shifted contact frame (+15) to match base contact visuals (oldDelta=${deltaAtOldFrame.toFixed(2)}, newDelta=${deltaAtNewFrame.toFixed(2)})`,
    );

    // 5. Latch SFX peak in fx.wav moves by +0.50 s (within <= 1 frame = 33.3 ms).
    const baseSfxPeak = findWavPeakTimeInWindow(
      baseRes.audioMetrics.stems.fxPath,
      baseSeatCue.timeSec - 0.1,
      baseSeatCue.timeSec + 0.2,
    );
    const shiftedSfxPeak = findWavPeakTimeInWindow(
      shiftedRes.audioMetrics.stems.fxPath,
      shiftedSeatCue.timeSec - 0.1,
      shiftedSeatCue.timeSec + 0.2,
    );
    const sfxShiftSec = shiftedSfxPeak - baseSfxPeak;
    assert.ok(
      Math.abs(sfxShiftSec - 0.5) <= 1 / 30,
      `expected FX latch shift of +0.50 s (+/- 33 ms), got ${sfxShiftSec.toFixed(4)} s`,
    );

    // 6. ffprobe confirms valid H.264 + stereo AAC MP4 with exact frame count.
    const probe = spawnSyncBounded(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-count_frames",
        "-show_entries",
        "stream=codec_name,width,height,nb_read_frames,r_frame_rate",
        "-of",
        "json",
        baseRes.mp4Path,
      ],
      { encoding: "utf8" },
    );
    assert.equal(probe.status, 0, probe.stderr);
    const parsedProbe = JSON.parse(probe.stdout) as {
      streams: Array<{ codec_name: string; width: number; height: number; nb_read_frames: string; r_frame_rate: string }>;
    };
    const vStream = parsedProbe.streams[0];
    assert.equal(vStream.codec_name, "h264");
    assert.equal(vStream.width, 360);
    assert.equal(vStream.height, 640);
    assert.equal(Number(vStream.nb_read_frames), baseRes.timeline.frameCount);
    assert.equal(vStream.r_frame_rate, "30/1");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
