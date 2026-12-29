/**
 * File Description: Encodes the owner's 2026-12-25 vertical-film layout decision (option A, no platform rule change): on a 9:16 Cinema
 * reel the caption is larger (52 px at 1080 wide) and sits at the bottom of the reel caption safe zone with its entrance rise
 * included, the focal subject stays clear of every platform HUD zone and of the caption, and scene art fills the bottom of the frame
 * under the platform chrome instead of leaving it empty.
 * Inputs and outputs: the shipped cartridge-swap fixture and the portrait layout helpers -> assertions on caption and focal rects and
 * on rendered pixel coverage of the bottom chrome band.
 * Used by: bun run test (backend/**\/*.test.ts glob).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REEL_CAPTION_SAFE_ZONE } from "../../src/dl/fullScreenHeroLayout";
import { PORTRAIT_HUD_ZONES } from "../../src/dl/hudZones";
import { REPO_ROOT } from "../paths";
import { resolveCinemaTimeline } from "./cues";
import { buildCinemaAtlas } from "./craft/atlas";
import { CAPTION_ENTRANCE_RISE_PX, type PackedFrame, type ScreenRect } from "./craft/math3d";
import { renderFrames } from "./craft/metalStage";
import { portraitCaptionPlacement, portraitLayoutBands } from "./portraitLayout";
import { buildPackedFrames, loadCinemaManifest, loadTimedWords } from "./runner";
import { getCinemaScene } from "./sceneProgram";

const MANIFEST_PATH = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap/manifest.json");
const WORDS_PATH = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap/words.json");
/** Share of the bottom chrome band (y 62-100%) that scene art must cover on every portrait shot. */
const MIN_BOTTOM_BAND_COVERAGE = 0.6;
/** A pixel counts as covered when scene art moves any channel more than this (of 255) off the bare ground; the ink keybed shot is
 *  deliberately low contrast, so the bar is "visibly not bare ground", not "bright". */
const COVERED_CHANNEL_DELTA = 6;

// Returns true when two screen rects overlap by a positive area.
function intersects(a: ScreenRect, b: ScreenRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

// Copies a packed frame keeping only its camera and backdrop, so a render shows the bare ground the scene art stands on.
function backgroundOnly(frame: PackedFrame): PackedFrame {
  const buffer = Buffer.from(frame.buffer.subarray(0, 8 + 96));
  buffer.writeInt32LE(0, 0);
  buffer.writeInt32LE(0, 4);
  return { ...frame, boxCount: 0, overlayCount: 0, buffer };
}

test("owner decision 2026-12-25 (vertical layout A): the portrait caption is 52 px and stays inside the reel caption safe zone, entrance rise included", () => {
  for (const [w, h] of [[1080, 1920], [540, 960], [720, 1280]] as const) {
    const p = portraitCaptionPlacement(w, h);
    const unit = w / 1080;
    const rise = CAPTION_ENTRANCE_RISE_PX * (Math.min(w, h) / 1080);
    assert.equal(p.maxHeight, Math.round(52 * unit), `${w}x${h}: caption text height`);
    const boxH = p.maxHeight + p.padY;
    const boxW = p.maxWidth + p.padX;
    const restingBottom = p.y + boxH / 2;
    assert.ok(restingBottom + rise <= REEL_CAPTION_SAFE_ZONE.bottom * h, `${w}x${h}: card bottom with rise below 60%`);
    assert.ok(p.y - boxH / 2 >= REEL_CAPTION_SAFE_ZONE.top * h, `${w}x${h}: card top above 40%`);
    assert.ok(p.x - boxW / 2 >= REEL_CAPTION_SAFE_ZONE.left * w, `${w}x${h}: card left of the 6% margin`);
    assert.ok(p.x + boxW / 2 <= REEL_CAPTION_SAFE_ZONE.right * w, `${w}x${h}: card past the 84% action-rail edge`);
    // As low as the zone allows: within 8 px (at 1080) of the safe-zone bottom once the rise is counted.
    assert.ok(REEL_CAPTION_SAFE_ZONE.bottom * h - (restingBottom + rise) <= 8 * unit, `${w}x${h}: card not at the band bottom`);
    const bands = portraitLayoutBands(w, h);
    assert.ok(bands.subjectBottom < bands.captionTop && bands.captionTop > bands.topHudBottom, `${w}x${h}: bands out of order`);
  }
  assert.throws(() => portraitCaptionPlacement(0, 1920), /positive frame size/);
});

test("owner decision 2026-12-25 (vertical layout A): every cartridge-swap portrait frame keeps caption and subject clear of the platform HUD zones", () => {
  const manifest = loadCinemaManifest(MANIFEST_PATH);
  assert.ok(manifest.height > manifest.width, "fixture must be a portrait reel");
  const timeline = resolveCinemaTimeline(manifest, loadTimedWords(WORDS_PATH));
  const scene = getCinemaScene(manifest.scene);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-portrait-layout-"));
  try {
    const atlas = buildCinemaAtlas(scene.buildAtlasSpec(timeline), path.join(tmp, "atlas"));
    const all = Array.from({ length: timeline.frameCount }, (_, i) => i);
    const { frames } = buildPackedFrames(timeline, scene, atlas, all);
    const W = manifest.width;
    const H = manifest.height;
    const zones = PORTRAIT_HUD_ZONES.map((z) => ({ id: z.id, rect: { x: z.x0 * W, y: z.y0 * H, width: (z.x1 - z.x0) * W, height: (z.y1 - z.y0) * H } }));
    const placement = portraitCaptionPlacement(W, H);
    const rise = CAPTION_ENTRANCE_RISE_PX * (Math.min(W, H) / 1080);
    let captioned = 0;
    for (const f of frames) {
      if (f.captionRect) {
        captioned += 1;
        const r = f.captionRect;
        assert.ok(r.y >= REEL_CAPTION_SAFE_ZONE.top * H && r.y + r.height + rise <= REEL_CAPTION_SAFE_ZONE.bottom * H, `frame ${f.frameIndex}: caption ${JSON.stringify(r)} outside y 40-60%`);
        assert.ok(r.x >= REEL_CAPTION_SAFE_ZONE.left * W && r.x + r.width <= REEL_CAPTION_SAFE_ZONE.right * W, `frame ${f.frameIndex}: caption outside x 6-84%`);
        // Width-limited phrases shrink, but the card is never shorter than the 45 px house caption plus padding.
        assert.ok(r.height >= 45 + placement.padY, `frame ${f.frameIndex}: caption card ${r.height}px too small`);
        for (const z of zones) assert.ok(!intersects(r, z.rect), `frame ${f.frameIndex}: caption hits ${z.id}`);
      }
      assert.ok(f.focalRect, `frame ${f.frameIndex}: scene declared no focal subject`);
      for (const z of zones) assert.ok(!intersects(f.focalRect!, z.rect), `frame ${f.frameIndex}: focal subject ${JSON.stringify(f.focalRect)} hits ${z.id}`);
    }
    assert.ok(captioned > timeline.frameCount / 2, "captions must show on most frames");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("owner decision 2026-12-25 (vertical layout A): scene art fills the bottom chrome band of every portrait shot instead of bare ground", async () => {
  const manifest = loadCinemaManifest(MANIFEST_PATH);
  const timeline = resolveCinemaTimeline(manifest, loadTimedWords(WORDS_PATH));
  const scene = getCinemaScene(manifest.scene);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-portrait-fill-"));
  try {
    const atlas = buildCinemaAtlas(scene.buildAtlasSpec(timeline), path.join(tmp, "atlas"));
    const picks = timeline.shots.map((s) => Math.floor((s.startFrame + s.endFrame) / 2));
    const { frames } = buildPackedFrames(timeline, scene, atlas, picks);
    const width = 270;
    const height = 480;
    const opts = { width, height, atlasMeta: atlas.meta, atlasRawPath: atlas.rawPath, backend: "software" as const };
    const full = (await renderFrames(frames, opts)).rgbaFrames;
    const bare = (await renderFrames(frames.map(backgroundOnly), opts)).rgbaFrames;
    const bandTop = Math.ceil(PORTRAIT_HUD_ZONES.find((z) => z.id === "bottomChrome")!.y0 * height);
    picks.forEach((frameIndex, i) => {
      let covered = 0;
      let total = 0;
      for (let y = bandTop; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const o = (y * width + x) * 4;
          const diff = Math.max(Math.abs(full[i][o] - bare[i][o]), Math.abs(full[i][o + 1] - bare[i][o + 1]), Math.abs(full[i][o + 2] - bare[i][o + 2]));
          if (diff > COVERED_CHANNEL_DELTA) covered += 1;
          total += 1;
        }
      }
      const share = covered / total;
      assert.ok(share >= MIN_BOTTOM_BAND_COVERAGE, `${timeline.shots[i].id} (frame ${frameIndex}): scene art covers ${(share * 100).toFixed(1)}% of the y 62-100% band, need ${MIN_BOTTOM_BAND_COVERAGE * 100}%`);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
