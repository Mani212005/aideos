/**
 * File Description: Exercise the scene boundary and render a lettered atlas on a procedural sign.
 * Inputs and outputs: Throwaway film, cameras and Metal functions to checked errors and PNG pixels.
 * Used by: unit tests and the visual suite on Apple silicon.
 */
import "../../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { filmFrom } from "../../testSupport/fixtureFilms";
import { forAll, randInt } from "../../testSupport/propertyTest";
import { withMcpClient } from "../../testSupport/mcpClient";
import { decodePng } from "../png";
import { beaconExample, drawMetal, tracePicture } from "./render";
import { parseCamera, sceneFunctions } from "./scene";

const sign = `
static Light light(int i, Params v) { return Light{float3(0,4,3), 1, float3(2)}; }
static float3 sky(float3 d, Params v, bool first) { return float3(.08f); }
static Hit map(float3 p, Params v, bool glassToo) {
  Hit h = Hit{box(p, float3(1,.5f,.05f)), 2};
  for (int i = -1; i <= 1; i += 2) {
    add(h, cylY(p - float3(.8f * i,-.8f,0), .045f, .4f), 3);
  }
  return h;
}
static Mat mat(float id, float3 p, float3 n, Params v) {
  Mat m = matte(float3(.01f));
  if (id == 2) m.emit = picture(float2(.5f + .5f*p.x,.5f-p.y)).rgb;
  return m;
}`;
const camera = { eye: [0, 0, 4], target: [0, 0, 0], alpha: true, grain: 0, samples: 3 };

test("only bounded, value-only scene code reaches the compiler", async () => {
  assert.ok(sceneFunctions(sign));
  assert.ok(sceneFunctions(beaconExample().source));
  for (const prefix of [
    "#include <bad>", "%:import <bad>", "#prag\\\nma once", "??=include <bad>", "_Pragma(x)",
    "kernel void f(){}", "device float *buffer;", "void f(){while(true){}}", "for (;;) {}",
    "for (int i=0;i<9;i++){i=0;}", "for (int i=0;i<65;i++){}", "for (int i=0;i<6;i+=0){}",
    "for (int i=0;i<17;i++){for (int j=0;j<16;j++){}}", "} namespace scene {",
  ]) assert.throws(() => sceneFunctions(prefix + "\n" + sign), /scene|loop|kernel|Metal|directive/i, prefix);
  assert.throws(() => sceneFunctions("not a scene"), /needs a map function/);
  assert.throws(() => sceneFunctions(" ".repeat(65537)), /too large/);
  assert.throws(() => parseCamera({ ...camera, width: 16384 }, false), /Invalid camera/);
  assert.throws(() => parseCamera({ ...camera, samples: 97 }, false), /samples/);
  assert.throws(() => parseCamera({ ...camera, target: camera.eye }, true), /eye/);
  await assert.rejects(drawMetal(sceneFunctions(sign), parseCamera(camera, true), undefined, "linux"), /needs a Mac with Metal/);
  forAll("a draft preserves framing within the sample budget", r => ({
    aspect: r() < 0.5 ? "16:9" : "9:16", samples: randInt(r, 1, 96),
  }), values => {
    const full = parseCamera({ ...camera, ...values }, false);
    const draft = parseCamera({ ...camera, ...values }, true);
    assert.equal(draft.width * 4, full.width);
    assert.equal(draft.height * 4, full.height);
    assert.ok(draft.samples <= 6 && draft.samples <= full.samples);
  });
});

test("the drawing tool stays inside the film and reports bad inputs to the agent", async t => {
  const { id: filmId, pkg } = filmFrom(t, "sample-explainer", "metal-files");
  const args = { filmId, scene: "sign", camera, source: sign };
  await assert.rejects(tracePicture({ ...args, scene: "../sign" }), /scene name/);
  await assert.rejects(tracePicture({ ...args, atlas: "../sign" }), /atlas name/);
  const folder = path.join(pkg, "visuals");
  fs.symlinkSync(pkg, path.join(folder, "bad.png"));
  await assert.rejects(tracePicture({ ...args, atlas: "bad" }), /unlinked/);
  fs.symlinkSync(pkg, path.join(folder, "sign.metal"));
  await assert.rejects(tracePicture(args), /unlinked/);
  await withMcpClient({ remote: true }, async client => {
    const response = await client.callTool({ name: "aideos_trace_picture", arguments: { ...args, scene: "other", source: "bad" } });
    assert.equal(response.isError, true);
    assert.match(JSON.stringify(response.content), /needs a map function/);
  });
});

test("Metal renders a loop and a lettered atlas, preserves alpha and keeps the last good take", {
  skip: process.platform !== "darwin" || process.arch !== "arm64" ? "requires an Apple silicon Mac" : false,
}, async t => {
  const { id: filmId, pkg } = filmFrom(t, "sample-explainer", "metal-sign");
  const folder = path.join(pkg, "visuals");
  fs.mkdirSync(folder, { recursive: true });
  const atlas = path.join(folder, "panel.png");
  const paint = (fill: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="256">
    <rect width="512" height="256" fill="${fill}"/><path fill="white" d="M80 50H230V90H175V210H135V90H80Z"/>
    <path fill="white" d="M280 50H440V90H330V120H415V155H330V175H440V210H280Z"/></svg>`)).png().toFile(atlas);
  await paint("navy");
  const input = { filmId, scene: "sign", camera, source: sign, atlas: "panel", draft: true };
  const result = await tracePicture(input);
  const file = path.join(pkg, result.file);
  const before = fs.readFileSync(file);
  const { width, height, rgba } = decodePng(before);
  assert.deepEqual([width, height, rgba[3]], [480, 270, 0]);
  const pixel = (x: number) => (135 * width + x) * 4;
  assert.equal(rgba[pixel(208) + 3], 255);
  assert.ok(rgba[pixel(208)] > rgba[pixel(240)] + 100, "white stroke of T stands out on the blue panel");
  await assert.rejects(tracePicture({ ...input, source: sign + "\ninvalid metal;" }), /could not compile the scene/);
  assert.equal(fs.readFileSync(path.join(folder, "sign.metal"), "utf8"), sign);
  assert.deepEqual(fs.readFileSync(file), before);
  await paint("maroon");
  const next = await tracePicture({ ...input, source: undefined });
  assert.notEqual(next.file, result.file);
  assert.notEqual(next.pictures.items[0].sha256, result.pictures.items[0].sha256);
});
