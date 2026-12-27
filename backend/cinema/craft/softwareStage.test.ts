/**
 * File Description: Behaviour tests for the Cinema software stage: opt-in key-lamp shadows, lighter cut edges, sheared-wall shading, supersampled edges, banded rendering, per-frame shadow reuse and bounded shadow memory over a long film.
 * Inputs and outputs: Small hand-built stage frames -> assertions on rendered RGBA pixels.
 * Used by: bun run test (backend/**\/*.test.ts).
 */

import assert from "node:assert/strict";
import test from "node:test";
import v8 from "node:v8";
import vm from "node:vm";
import { CinemaStageBuilder, rotXYZ, type AtlasMeta, type CameraOptions, type PackedFrame } from "./math3d";
import { downsampleRgba, renderFrameSoftware, type SoftwareAtlas } from "./softwareStage";

const WIDTH = 320;
const HEIGHT = 180;
const ATLAS_META: AtlasMeta = { width: 1, height: 1, entries: {} };
const ATLAS: SoftwareAtlas = { width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]) };
const GROUND: [number, number, number] = [0.8, 0.75, 0.65];
const CARD: [number, number, number] = [0.85, 0.35, 0.25];

// Packs one frame: a wide ground sheet and a card floating above it, seen from straight above.
function floatingCardFrame(camera: CameraOptions): PackedFrame {
  const stage = new CinemaStageBuilder(ATLAS_META, 0, WIDTH, HEIGHT);
  stage.cam({ dist: 10, zoom: 0.5, ...camera });
  stage.box([0, 0, 0], [12, 8, 0.1], GROUND, { shine: 0 });
  stage.box([0, 0, 1.2], [1.2, 1.2, 0.05], CARD, { shine: 0 });
  return stage.pack();
}

// Returns the summed RGB of one pixel.
function brightness(rgba: Buffer, x: number, y: number): number {
  const i = (y * WIDTH + x) * 4;
  return rgba[i] + rgba[i + 1] + rgba[i + 2];
}

// Lists every pixel that is at least `minDrop` levels darker in `lit` than in `base`, with its drop.
function darkened(base: Buffer, lit: Buffer, minDrop: number): Array<{ x: number; y: number; drop: number }> {
  const out: Array<{ x: number; y: number; drop: number }> = [];
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const drop = brightness(base, x, y) - brightness(lit, x, y);
      if (drop >= minDrop) out.push({ x, y, drop });
    }
  }
  return out;
}

test("a card above a sheet casts a shadow away from the key lamp only when shadows are on", () => {
  const off = renderFrameSoftware(floatingCardFrame({}), ATLAS, WIDTH, HEIGHT);
  const zero = renderFrameSoftware(floatingCardFrame({ shadow: 0, lampSize: 0.2 }), ATLAS, WIDTH, HEIGHT);
  const on = renderFrameSoftware(floatingCardFrame({ shadow: 1, lampSize: 0.05 }), ATLAS, WIDTH, HEIGHT);

  assert.ok(off.equals(zero), "shadow 0 must render exactly like a frame without the option");
  const shade = darkened(off, on, 30);
  assert.ok(shade.length > 400, `expected a shadow patch on the sheet, got ${shade.length} darker pixels`);

  // The lamp sits up and toward -x, -y, so the shadow lands toward +x, +y of the card (right and lower on screen).
  const cx = shade.reduce((sum, p) => sum + p.x, 0) / shade.length;
  const cy = shade.reduce((sum, p) => sum + p.y, 0) / shade.length;
  assert.ok(cx > WIDTH / 2 + 5, `shadow centroid x ${cx.toFixed(1)} should sit right of the card`);
  assert.ok(cy > HEIGHT / 2 + 5, `shadow centroid y ${cy.toFixed(1)} should sit below the card`);

  // The lit top of the card itself is untouched.
  assert.equal(brightness(on, WIDTH / 2, HEIGHT / 2), brightness(off, WIDTH / 2, HEIGHT / 2));
});

test("a larger lamp widens the soft edge of the same shadow", () => {
  const off = renderFrameSoftware(floatingCardFrame({}), ATLAS, WIDTH, HEIGHT);
  const hard = renderFrameSoftware(floatingCardFrame({ shadow: 1, lampSize: 0 }), ATLAS, WIDTH, HEIGHT);
  const soft = renderFrameSoftware(floatingCardFrame({ shadow: 1, lampSize: 0.25 }), ATLAS, WIDTH, HEIGHT);

  const full = Math.max(...darkened(off, hard, 1).map((p) => p.drop));
  // Partly lit pixels: darker than 20 percent and lighter than 80 percent of a full shadow.
  const partial = (lit: Buffer) => darkened(off, lit, Math.round(full * 0.2)).filter((p) => p.drop <= full * 0.8).length;
  assert.ok(partial(soft) > partial(hard) * 2 + 20, `soft penumbra ${partial(soft)} px should be much wider than hard ${partial(hard)} px`);
});

test("edgeLift lightens a box's side walls and leaves its top face alone", () => {
  // Draws a tall block seen from a tilted camera so one side wall is visible below the top face.
  const frame = (edgeLift: number) => {
    const stage = new CinemaStageBuilder(ATLAS_META, 0, WIDTH, HEIGHT);
    stage.cam({ dist: 10, zoom: 0.6, rx: 0.9 });
    stage.box([0, 0, 0], [1.6, 1.6, 1.6], CARD, { shine: 0, edgeLift });
    return renderFrameSoftware(stage.pack(), ATLAS, WIDTH, HEIGHT);
  };
  const plain = frame(0);
  const lifted = frame(0.5);
  const background = brightness(plain, 2, 2);
  let walls = 0;
  let tops = 0;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const before = brightness(plain, x, y);
      if (Math.abs(before - background) < 12) continue;
      const after = brightness(lifted, x, y);
      if (after > before + 40) walls++;
      else if (after === before) tops++;
    }
  }
  assert.ok(walls > 300, `expected lightened wall pixels, got ${walls}`);
  assert.ok(tops > 300, `expected unchanged top-face pixels, got ${tops}`);
});

test("a sheared box shades its slanted wall by the wall's real facing", () => {
  // Shearing x by y slants the -x wall so its real normal turns away from the lamp (up and toward -x, -y); it must render darker than the upright wall.
  const wall = (shear: number) => {
    const stage = new CinemaStageBuilder(ATLAS_META, 0, WIDTH, HEIGHT);
    stage.cam({ dist: 10, zoom: 0.6, ry: 0.9 });
    stage.box([0, 0, 0], [1.6, 1.6, 1.6], CARD, { shine: 0, rot: [1, shear, 0, 0, 1, 0, 0, 0, 1] });
    return renderFrameSoftware(stage.pack(), ATLAS, WIDTH, HEIGHT);
  };
  const upright = wall(0);
  const slanted = wall(1.2);
  // Sample left of centre, where the -x wall shows for this camera turn.
  const sample = (rgba: Buffer) => brightness(rgba, Math.round(WIDTH * 0.425), HEIGHT / 2);
  assert.notEqual(sample(upright), brightness(upright, 2, 2), "the sample point must land on the box");
  assert.ok(sample(slanted) < sample(upright) - 15, `slanted wall ${sample(slanted)} should be darker than upright ${sample(upright)}`);
});

test("downsampleRgba averages each block and supersampled edges gain in-between tones", () => {
  const src = Buffer.from([
    0, 0, 0, 255, 200, 100, 40, 255,
    100, 50, 20, 255, 100, 50, 20, 255,
  ]);
  assert.deepEqual([...downsampleRgba(src, 2, 2, 2)], [100, 50, 20, 255]);
  assert.throws(() => downsampleRgba(src, 2, 2, 0), /positive integer/);

  // A card turned 30 degrees has slanted edges; a 1x render can only show its two flat tones there.
  const turned = (scale: number) => {
    const stage = new CinemaStageBuilder(ATLAS_META, 0, WIDTH, HEIGHT);
    stage.cam({ dist: 10, zoom: 0.5 });
    stage.box([0, 0, 0], [12, 8, 0.1], GROUND, { shine: 0 });
    stage.box([0, 0, 0.2], [2, 1.2, 0.05], CARD, { shine: 0, rot: rotXYZ(0, 0, 0.52) });
    return downsampleRgba(renderFrameSoftware(stage.pack(), ATLAS, WIDTH * scale, HEIGHT * scale), WIDTH * scale, HEIGHT * scale, scale);
  };
  // Counts pixels whose red sits clearly between the sheet's and the card's red: blended edge pixels.
  const blends = (rgba: Buffer) => {
    const lo = brightness(rgba, 4, HEIGHT / 2);
    const hi = brightness(rgba, WIDTH / 2, HEIGHT / 2);
    let count = 0;
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const v = brightness(rgba, x, y);
        if (v > Math.min(lo, hi) + 25 && v < Math.max(lo, hi) - 25) count++;
      }
    }
    return count;
  };
  const once = turned(1);
  const twice = turned(2);
  assert.equal(twice.length, WIDTH * HEIGHT * 4);
  assert.ok(blends(twice) > blends(once) + 40, `2x edges ${blends(twice)} should hold more blended pixels than 1x ${blends(once)}`);
});

test("rendering a frame in row bands gives the same bytes as rendering it whole", () => {
  const stage = new CinemaStageBuilder(ATLAS_META, 0, WIDTH, HEIGHT);
  stage.cam({ dist: 10, zoom: 0.5, rx: 0.6, shadow: 1, lampSize: 0.1, timeSec: 1.3 });
  stage.box([0, 0, 0], [12, 8, 0.1], GROUND, { shine: 0 });
  stage.box([0.4, -0.3, 1.2], [1.2, 1.2, 0.05], CARD, { shine: 0.8, edgeLift: 0.3, rot: rotXYZ(0.2, 0, 0.5) });
  stage.layer({ x: WIDTH * 0.3, y: HEIGHT * 0.5, w: 60, h: 30, color: [0.1, 0.2, 0.9], alpha: 0.7, angle: 0.3 });
  const frame = stage.pack();
  const whole = renderFrameSoftware(frame, ATLAS, WIDTH, HEIGHT);
  const bands = [[0, 37], [37, 100], [100, 101], [101, HEIGHT]].map(([a, b]) => renderFrameSoftware(frame, ATLAS, WIDTH, HEIGHT, a, b));
  assert.ok(Buffer.concat(bands).equals(whole));
  assert.throws(() => renderFrameSoftware(frame, ATLAS, WIDTH, HEIGHT, 10, 10), /Invalid row range/);
});

test("interleaving the bands of two shadowed frames never reuses one frame's lamp shadow for the other", () => {
  // The card sits on opposite sides in the two frames, so a stale shadow map would darken the wrong part of the sheet.
  const shadowed = (cardX: number) => {
    const stage = new CinemaStageBuilder(ATLAS_META, 0, WIDTH, HEIGHT);
    stage.cam({ dist: 10, zoom: 0.5, shadow: 1, lampSize: 0.05 });
    stage.box([0, 0, 0], [12, 8, 0.1], GROUND, { shine: 0 });
    stage.box([cardX, 0, 1.2], [1.2, 1.2, 0.05], CARD, { shine: 0 });
    return stage.pack();
  };
  const left = shadowed(-2);
  const right = shadowed(2);
  const wholeLeft = renderFrameSoftware(left, ATLAS, WIDTH, HEIGHT);
  const wholeRight = renderFrameSoftware(right, ATLAS, WIDTH, HEIGHT);
  assert.ok(!wholeLeft.equals(wholeRight));
  const half = HEIGHT / 2;
  const leftTop = renderFrameSoftware(left, ATLAS, WIDTH, HEIGHT, 0, half);
  const rightTop = renderFrameSoftware(right, ATLAS, WIDTH, HEIGHT, 0, half);
  const leftBottom = renderFrameSoftware(left, ATLAS, WIDTH, HEIGHT, half, HEIGHT);
  const rightBottom = renderFrameSoftware(right, ATLAS, WIDTH, HEIGHT, half, HEIGHT);
  assert.ok(Buffer.concat([leftTop, leftBottom]).equals(wholeLeft));
  assert.ok(Buffer.concat([rightTop, rightBottom]).equals(wholeRight));
});

test("shadow memory stays bounded while a film keeps all of its packed frames alive", () => {
  // A film render holds every packed frame until it ends; shadow depth maps (megabytes each) must not pile up per frame.
  v8.setFlagsFromString("--expose-gc");
  const collect = vm.runInNewContext("gc") as () => void;
  const held: PackedFrame[] = [];
  // Renders one more distinct shadowed frame, keeps its packed frame like a film render does, and returns live ArrayBuffer bytes.
  const renderAndMeasure = () => {
    const stage = new CinemaStageBuilder(ATLAS_META, 0, WIDTH, HEIGHT);
    stage.cam({ dist: 10, zoom: 0.5, shadow: 1, lampSize: 0.05, timeSec: held.length / 24 });
    stage.box([0, 0, 0], [12, 8, 0.1], GROUND, { shine: 0 });
    stage.box([held.length * 0.1 - 1, 0, 1.2], [1.2, 1.2, 0.05], CARD, { shine: 0 });
    const frame = stage.pack();
    held.push(frame);
    renderFrameSoftware(frame, ATLAS, WIDTH, HEIGHT);
    collect();
    return process.memoryUsage().arrayBuffers;
  };
  renderAndMeasure();
  const afterTwo = renderAndMeasure();
  let afterTwelve = afterTwo;
  for (let i = 0; i < 10; i++) afterTwelve = renderAndMeasure();
  const grownMb = (afterTwelve - afterTwo) / 1e6;
  assert.equal(held.length, 12);
  assert.ok(grownMb < 8, `ten more held frames grew live buffers by ${grownMb.toFixed(1)} MB; shadow maps must not be kept per frame`);
});
