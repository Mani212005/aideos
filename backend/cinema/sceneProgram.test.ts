/**
 * File Description: Exercises package-local Cinema code with the portable renderer and evidence review.
 * Inputs and outputs: Isolated TypeScript and JavaScript modules -> independent programs and checked MP4.
 * Used by: The backend test glob.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { encodeWav } from "../pcm";
import { planCinema } from "../pipeline/cinema";
import { resolvePackageDir } from "../videoPackageLoader";
import { reviewVideo } from "../review/review";
import { loadCinemaManifest, renderCinemaFilm } from "./runner";
import { getCinemaScene, loadCinemaScene } from "./sceneProgram";

const fixture = path.resolve(__dirname, "../testSupport/fixtures/cinema/cartridge-swap");

// Produce a small scene with a visible change controlled entirely by the module.
function sceneSource(tint: number, typed = false) {
  return `/**
 * File Description: Rotating test tile.
 * Inputs and outputs: Timed shots -> colored tile and captions.
 * Used by: Cinema package loading test.
 */
import { mix } from "@aideos/cinema/math3d";
const tint${typed ? ": number" : ""} = ${tint};
export default {
  id: "tile",
  // Prepare the narration labels.
  buildAtlasSpec(timeline) {
    return { atlasWidth: 2048, atlasHeight: 2048, cards: [],
      texts: timeline.captions.map(c => ({key: c.id, text: c.text, role: "caption", size: 64})) };
  },
  // Rotate a tile on alternating grounds.
  renderFrame(ctx, stage) {
    stage.cam({bg: ctx.shot.index % 2 ? [0.88,0.8,0.7] : [0.06,0.08,tint],
      cx: 500, cy: 720, zoom: 0.8, rz: mix(0,1,ctx.shotProgress), timeSec: ctx.timeSec});
    stage.box([0,0,0], [2,1,0.1], [1,0.3,tint]);
    const cap = ctx.activeCaption;
    if (cap) stage.caption(cap.id, {x:500,y:1122,maxHeight:42,maxWidth:660,padX:52,padY:32,age:ctx.timeSec-cap.startSec});
  }
};`;
}

test("local Cinema scenes resolve independently, reload edits and pass Cinema review on software", async () => {
  const slug = "local-cinema-test";
  const pkg = resolvePackageDir(slug);
  const long = path.join(pkg, "cinema");
  const reel = path.join(pkg, "reel/cinema");
  const manifestPath = path.join(reel, "manifest.json");
  const longPath = path.join(long, "manifest.json");
  const manifest = loadCinemaManifest(path.join(fixture, "manifest.json"));
  fs.mkdirSync(long, { recursive: true });
  fs.mkdirSync(reel, { recursive: true });
  fs.writeFileSync(longPath, JSON.stringify({ ...manifest, scene: "tile", width: 1920, height: 1080 }));
  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, scene: "tile" }));
  fs.writeFileSync(path.join(long, "scene.mjs"), sceneSource(0.1));
  const file = path.join(reel, "scene.ts");
  fs.writeFileSync(file, sceneSource(0.2, true));
  fs.copyFileSync(path.join(fixture, "words.json"), path.join(pkg, "voiceover_words.json"));
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), encodeWav(new Float32Array(12 * 48000), 48000));
  // Check the real production cache key including the choice of independent reel directory.
  async function cacheKey(format: "long" | "reel") {
    const plan = await planCinema(slug, format, format === "reel");
    assert.ok("inputHash" in plan);
    return plan.inputHash;
  }
  const longKey = await cacheKey("long");
  const reelKey = await cacheKey("reel");
  const original = await loadCinemaScene(longPath, "tile");
  const first = await loadCinemaScene(manifestPath, "tile");
  assert.notEqual(first.hash, original.hash);
  fs.writeFileSync(file, sceneSource(0.4, true));
  assert.equal(await cacheKey("long"), longKey);
  assert.notEqual(await cacheKey("reel"), reelKey);
  assert.notEqual((await loadCinemaScene(manifestPath, "tile")).hash, first.hash);
  assert.equal((await loadCinemaScene(longPath, "tile")).hash, original.hash);
  assert.throws(() => getCinemaScene("tile"), /Unknown Cinema scene/);
  const outDir = path.join(pkg, "proof");
  const result = await renderCinemaFilm({ manifestPath, wordsPath: path.join(fixture, "words.json"),
    outDir, backend: "software", width: 360, height: 640, preferSoftwareAtlas: true });
  const report = await reviewVideo({ target: result.mp4Path, format: "reel", direction: "cinema",
    words: path.join(outDir, "rendered-words.json"), evidence: result.evidencePath, noWrite: true });
  assert.equal(report.sources.cinemaEvidenceStatus, "verified");
  assert.deepEqual(report.gateFailures, []);
  assert.equal(report.passed, true);
  await assert.rejects(loadCinemaScene(manifestPath, "wrong"), /must default-export/);
  const other = path.join(reel, "scene.mjs");
  fs.copyFileSync(file, other);
  await assert.rejects(loadCinemaScene(manifestPath, "tile"), /Choose only one/);
  fs.unlinkSync(other);
  fs.writeFileSync(file, 'import "node:fs";');
  await assert.rejects(loadCinemaScene(manifestPath, "tile"), /Unsupported Cinema scene import/);
  fs.unlinkSync(file);
  fs.symlinkSync(path.join(long, "scene.mjs"), file);
  await assert.rejects(loadCinemaScene(manifestPath, "tile"), /regular file/);
});
