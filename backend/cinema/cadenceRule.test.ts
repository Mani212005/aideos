/**
 * File Description: Tests for Cinema frame cadence precedence and stepped motion: a channel motion rule wins over
 * everything, an explicit film request overrides the channel default, a channel's `visual.cadence` acts as the
 * fallback when no rule or film request sets cadence, and the resolved cadence holds drawn pictures in both Studio
 * preview and MP4 export without crossing shot cuts.
 * Inputs and outputs: throwaway channels, vision answers, the cartridge-swap Cinema fixture and a throwaway package ->
 * assertions on the settled controls, the packed frames, Studio preview frames, the brief and the frame-rate check.
 * Used by: bun run test / npm test (backend glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { answersFor as answers } from "../testSupport/visionAnswers";
import { REPO_ROOT } from "../paths";
import { encodeWav, type TimedWord } from "../pcm";
import { resolvePackageDir } from "../videoPackageLoader";
import { cinemaSoundPlanIdentity } from "./craft/libraryAudio";
import { initChannelProfile, updateChannelRules } from "../channels/store";
import { settleFilm } from "../filmSettings";
import { CINEMA_MIX_VERSION, cinemaBrief, filmCadence, planCinema } from "../pipeline/cinema";
import { parseFilm } from "../../src/dl/schema";
import { createCinemaPreviewEngine } from "../preview/cinemaPreview";
import { resolveCinemaTimeline } from "./cues";
import { buildCinemaAtlas } from "./craft/atlas";
import { buildPackedFrames, heldFrame, heldFrameContext, loadCinemaManifest, prepareNarration, renderCinemaFilm } from "./runner";
import { getCinemaScene, loadCinemaScene } from "./sceneProgram";
import { parseCinemaManifest } from "./schema";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cadence-pkg-"));
initChannelProfile("drawn", "tech-explainer");
updateChannelRules("drawn", () => ({ motion: { rule: "Our films move on twos, like drawn animation.", sets: { cadence: "on-2s" } } }));
// The horror template suggests on-2s in visual.cadence but has no rule.
initChannelProfile("horror", "watercolor-horror");

after(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

const FIXTURE_DIR = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");
const WORDS = (JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "words.json"), "utf8")) as { words: TimedWord[] }).words;

test("channel cadence precedence: rule wins, else explicit request, else visual.cadence fallback", () => {
  assert.equal(settleFilm(answers("drawn"), undefined).controls?.cadence, "on-2s");
  assert.equal(settleFilm(answers("horror"), undefined).controls?.cadence, "on-2s", "visual.cadence must apply when no rule or run request sets cadence");
  const overridden = settleFilm(answers("horror"), { cadence: "smooth-60" });
  assert.equal(overridden.controls?.cadence, "smooth-60", "an explicit film cadence overrides channel visual.cadence");
  assert.deepEqual(overridden.notes, [], "overriding a channel default emits no rule-override note");
  assert.equal(settleFilm(answers("none"), undefined).controls?.cadence, undefined);
  const asked = settleFilm(answers("drawn"), { cadence: "smooth-60" });
  assert.equal(asked.controls?.cadence, "on-2s");
  assert.match(asked.notes.join(), /cadence is on-2s, not smooth-60: the motion rule of channel "drawn"/);
  assert.deepEqual(filmCadence({ cadence: "on-3s" }), { id: "on-3s", fps: 30, holdFrames: 3 });
  assert.equal(filmCadence({}), undefined);
});

test("owner decision 2026-12-27: a cadence on twos holds each drawn picture for two frames and never across a cut", () => {
  assert.equal(heldFrame(10, 10, 2), 10);
  assert.equal(heldFrame(11, 10, 2), 10);
  assert.equal(heldFrame(12, 10, 2), 12);
  assert.equal(heldFrame(14, 10, 3), 13);
  assert.equal(heldFrame(11, 10, 1), 11);

  const raw = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "manifest.json"), "utf8"));
  raw.shots[1].camera = [{ move: "push", amount: 0.2 }];
  const timeline = resolveCinemaTimeline(parseCinemaManifest(raw), WORDS);
  const shot = timeline.shots[1];
  const atlasDir = path.join(scratch, "atlas");
  const scene = getCinemaScene("cartridge-swap");
  const atlas = buildCinemaAtlas(scene.buildAtlasSpec(timeline), atlasDir, { preferSoftware: true });
  const frames = [shot.startFrame + 2, shot.startFrame + 3, shot.startFrame + 4];
  // The 24 packed camera params of each frame, after its two int32 counts.
  const camera = (hold: number) => buildPackedFrames(timeline, scene, atlas, frames, hold).frames
    .map((frame) => Buffer.from(frame.buffer.buffer.slice(frame.buffer.byteOffset + 8, frame.buffer.byteOffset + 8 + 96)).toString("hex"));
  const [a, b, c] = camera(2);
  assert.equal(a, b, "the odd frame repeats the held picture");
  assert.notEqual(b, c, "the next drawn picture moves on");
  const smooth = camera(1);
  assert.notEqual(smooth[0], smooth[1], "without a rule every frame moves");
  // The Studio preview asks for the same held context as the film.
  assert.equal(heldFrameContext(timeline, shot.startFrame + 3, 2).timeSec, heldFrameContext(timeline, shot.startFrame + 2, 1).timeSec);
});

test("owner decision 2026-12-27: a film without a cadence keeps the render identity it had before cadences existed", async () => {
  const slug = "cadence-identity";
  const pkg = resolvePackageDir(slug);
  fs.mkdirSync(path.join(pkg, "cinema"), { recursive: true });
  const manifestPath = path.join(pkg, "cinema/manifest.json");
  fs.copyFileSync(path.join(FIXTURE_DIR, "manifest.json"), manifestPath);
  fs.copyFileSync(path.join(FIXTURE_DIR, "words.json"), path.join(pkg, "voiceover_words.json"));
  const wavPath = path.join(pkg, "voiceover.wav");
  fs.writeFileSync(wavPath, encodeWav(new Float32Array(12 * 48000), 48000));
  const hashOf = async (controls: Parameters<typeof planCinema>[4]) => {
    const plan = await planCinema(slug, "reel", false, undefined, controls);
    assert.ok("inputHash" in plan);
    return plan.inputHash;
  };
  const without = await hashOf({});
  assert.equal(await hashOf(undefined), without);
  assert.equal(await hashOf({ tempo: "quick", narrationRate: 1.2 }), without);

  // The identity as main computed it before cadences, written out: nothing new joins it for a film without one.
  const manifest = loadCinemaManifest(manifestPath);
  const words = prepareNarration(manifest, WORDS, wavPath).words;
  const timeline = resolveCinemaTimeline(manifest, words);
  const scene = await loadCinemaScene(manifestPath, manifest.scene);
  const before = createHash("sha256").update(JSON.stringify([CINEMA_MIX_VERSION, "reel", false, timeline.manifest, words, scene.hash]));
  before.update(cinemaSoundPlanIdentity(timeline));
  before.update(fs.readFileSync(wavPath));
  assert.equal(without, before.digest("hex"));

  assert.notEqual(await hashOf({ cadence: "on-2s" }), without, "a cadence makes a different film");
});

test("owner decision 2026-12-27: the Cinema brief names the cadence only when the film has one", () => {
  const withRule = fs.readFileSync(cinemaBrief(path.join(scratch, "with-rule"), ["reel"], undefined, { cadence: "on-2s" }), "utf8");
  assert.match(withRule, /cadence is fixed at on-2s: set `"fps": 30` in the manifest, and each drawn picture is held 2 frames/);
  const without = fs.readFileSync(cinemaBrief(path.join(scratch, "without"), ["reel"], undefined, {}), "utf8");
  assert.doesNotMatch(without, /cadence is fixed/);
});

test("owner decision 2026-12-27: a Cinema render refuses a manifest at another frame rate than the rule's cadence", async () => {
  await assert.rejects(
    renderCinemaFilm({ manifestPath: path.join(FIXTURE_DIR, "manifest.json"), outDir: path.join(scratch, "render"), cadence: { id: "smooth-60", fps: 60, holdFrames: 1 } }),
    /cadence smooth-60 renders at 60 fps, but .* sets fps 30/,
  );
});

test("channel visual.cadence on-2s holds frames identically in both Studio preview and export plan", async () => {
  const slug = "cadence-channel-preview";
  const pkg = resolvePackageDir(slug);
  fs.mkdirSync(path.join(pkg, "cinema"), { recursive: true });
  const raw = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "manifest.json"), "utf8"));
  raw.shots[1].camera = [{ move: "push", amount: 0.25 }];
  const manifestPath = path.join(pkg, "cinema/manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(raw, null, 2));
  fs.copyFileSync(path.join(FIXTURE_DIR, "words.json"), path.join(pkg, "voiceover_words.json"));
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), encodeWav(new Float32Array(12 * 48000), 48000));

  const settled = settleFilm(answers("horror"), { direction: "cinema" });
  assert.equal(settled.controls?.cadence, "on-2s");
  const plan = await planCinema(slug, "reel", false, undefined, settled.controls);
  assert.ok("cadence" in plan && plan.cadence);
  assert.deepEqual(plan.cadence, { id: "on-2s", fps: 30, holdFrames: 2 });

  const film = parseFilm({
    schemaVersion: "1.0.0",
    id: slug,
    title: "Channel Cadence Preview",
    fps: 30,
    accent: "#FF6B00",
    theme: { background: "smooth-dark", fontFamily: "geist", accent: "#FF6B00" },
    chapters: ["One"],
    canvas: { nodes: [{ id: "a", label: "a", x: 0, y: 0, w: 100, h: 60 }, { id: "b", label: "b", x: 200, y: 0, w: 100, h: 60 }], edges: [{ from: "a", to: "b" }] },
    captions: "off",
    subtitles: false,
    direction: "cinema",
    production: settled.controls,
    shots: [{ id: "s1", ch: "One", dur: 12, stage: "none", look: "all", move: "cut", drift: false, zoom: 1, scriptText: "Test.", speed: 1, blocks: [] }],
  });

  const timeline = resolveCinemaTimeline(parseCinemaManifest(raw), WORDS);
  const start = timeline.shots[1].startFrame;
  const engine = createCinemaPreviewEngine();
  try {
    const opened = await engine.openSession(film, "reel");
    assert.equal(opened.supported, true);
    if (!opened.supported) throw new Error("expected supported Cinema preview session");
    const f2 = await engine.frame(opened.session, start + 2, { encoding: "png" });
    const f3 = await engine.frame(opened.session, start + 3, { encoding: "png" });
    const f4 = await engine.frame(opened.session, start + 4, { encoding: "png" });
    assert.equal(f2.bytes.equals(f3.bytes), true, "odd frame in on-2s channel preview must hold the previous picture");
    assert.equal(f3.bytes.equals(f4.bytes), false, "next even frame in on-2s channel preview must step forward");
  } finally {
    engine.close();
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});
