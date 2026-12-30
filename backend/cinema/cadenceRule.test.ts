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
import { proposeFilmApproval, stampOwnerApproval } from "../filmApproval/record";
import { settleFilm } from "../filmSettings";
import { CINEMA_MIX_VERSION, cinemaBrief, filmCadence, planCinema } from "../pipeline/cinema";
import { settleProductionRequest } from "../pipeline/settleRequest";
import { saveVision } from "../vision/store";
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
// An older multi-style-lab channel has visual.cadence cinema-30 only from the template, with no motion rule.
initChannelProfile("legacy-lab", "multi-style-lab");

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

test("old cinema-30 channel keeps existing 24 fps and 60 fps Cinema films previewing and exporting as before", async () => {
  // Channel fallback applies when no manifest fps exists, or when manifest fps matches the cadence.
  assert.equal(settleFilm(answers("legacy-lab"), { direction: "cinema" }, { manifestFps: [] }).controls?.cadence, "cinema-30");
  assert.equal(settleFilm(answers("horror"), { direction: "cinema" }, { manifestFps: [30] }).controls?.cadence, "on-2s");
  assert.equal(settleFilm(answers("legacy-lab"), { direction: "cinema" }, { manifestFps: [24] }).controls?.cadence, undefined);
  assert.equal(settleFilm(answers("legacy-lab"), { direction: "cinema" }, { manifestFps: [60] }).controls?.cadence, undefined);
  // A channel motion rule or an explicit film request still wins even when a manifest sets another fps.
  assert.equal(settleFilm(answers("drawn"), { direction: "cinema" }, { manifestFps: [24] }).controls?.cadence, "on-2s");
  assert.equal(settleFilm(answers("legacy-lab"), { direction: "cinema", cadence: "cinema-30" }, { manifestFps: [24] }).controls?.cadence, "cinema-30");

  const baseManifest = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "manifest.json"), "utf8"));
  // Trim to the first two shots (~4.5 s) so both 24 fps and 60 fps run real MP4 exports quickly.
  const shortWords = WORDS.slice(0, 19);

  for (const fps of [24, 60] as const) {
    const slug = `legacy-cinema-${fps}fps`;
    const pkg = resolvePackageDir(slug);
    const outDir = path.join(scratch, `export-${fps}fps`);
    const engine = createCinemaPreviewEngine();
    try {
      fs.mkdirSync(path.join(pkg, "cinema"), { recursive: true });
      const raw = structuredClone(baseManifest);
      raw.id = slug;
      raw.fps = fps;
      raw.shots = raw.shots.slice(0, 2);
      raw.shots[1].camera = [{ move: "push", amount: 0.25 }];
      raw.contacts = raw.contacts.filter((c: { shotId: string }) => c.shotId === "ticket-in" || c.shotId === "billing-dock");
      raw.audioCues = raw.audioCues.slice(0, 2);
      raw.captions = raw.captions.slice(0, 3);
      raw.claims = [];
      const manifestPath = path.join(pkg, "cinema/manifest.json");
      const wordsPath = path.join(pkg, "voiceover_words.json");
      const wavPath = path.join(pkg, "voiceover.wav");
      fs.writeFileSync(manifestPath, JSON.stringify(raw, null, 2));
      fs.writeFileSync(wordsPath, JSON.stringify({ words: shortWords }, null, 2));
      fs.writeFileSync(wavPath, encodeWav(new Float32Array(5 * 48000), 48000));
      // Pre-PR run state: already has own settings (cta/tempo), no cadence saved.
      fs.writeFileSync(
        path.join(pkg, "run-state.json"),
        JSON.stringify({
          schemaVersion: 1,
          slug,
          title: `Legacy ${fps}fps`,
          production: { cta: "off", tempo: "free", narrationRate: 1, direction: "cinema", narrator: "cloned" },
          stages: {},
          outputs: [],
        }),
      );
      saveVision(slug, answers("legacy-lab"), "the owner in the terminal");
      const proposal = proposeFilmApproval(slug, "legacy-lab", "swiss-poster", "engine-score");
      stampOwnerApproval(slug, proposal.revision, "owner");

      const settled = settleProductionRequest({
        slug,
        title: `Legacy ${fps}fps`,
        script: "Take one support ticket, two adapters.",
        channel: "legacy-lab",
        formats: ["reel"],
        finalExport: true,
      });
      assert.equal(settled.production?.cadence, undefined, `owner-approved ${fps} fps film must not inherit cinema-30 fallback`);

      const exemptSettled = settleProductionRequest({
        slug,
        title: `Legacy ${fps}fps`,
        script: "Take one support ticket, two adapters.",
        channel: "legacy-lab",
        direction: "cinema",
        formats: ["reel"],
        finalExport: true,
        exemptFromOwnerApproval: true,
      });
      assert.equal(exemptSettled.production?.cadence, undefined, `exempt ${fps} fps film must not inherit cinema-30 fallback`);

      const plan = await planCinema(slug, "reel", false, undefined, settled.production);
      assert.ok("inputHash" in plan, `${fps} fps manifest must plan without refusal`);
      assert.equal(plan.cadence, undefined);

      const rendered = await renderCinemaFilm({
        manifestPath,
        wordsPath,
        narrationWavPath: wavPath,
        outDir,
        width: 360,
        height: 640,
        cadence: plan.cadence,
        generateSheets: false,
        preferSoftwareAtlas: true,
      });
      assert.equal(fs.existsSync(rendered.mp4Path), true);
      assert.ok(fs.statSync(rendered.mp4Path).size > 0);
      assert.equal(rendered.timeline.fps, fps);
      assert.equal(rendered.evidence.fps, fps);
      assert.equal(rendered.evidence.cadence, undefined);
      assert.equal(rendered.timeline.frameCount, Math.ceil(rendered.timeline.durationSec * fps));

      // Studio preview also opens at the film's own fps with no held frames.
      const film = parseFilm({
        schemaVersion: "1.0.0",
        id: slug,
        title: `Legacy ${fps}fps`,
        fps,
        accent: "#FF6B00",
        theme: { background: "smooth-dark", fontFamily: "geist", accent: "#FF6B00" },
        chapters: ["One"],
        canvas: { nodes: [{ id: "a", label: "a", x: 0, y: 0, w: 100, h: 60 }, { id: "b", label: "b", x: 200, y: 0, w: 100, h: 60 }], edges: [{ from: "a", to: "b" }] },
        captions: "off",
        subtitles: false,
        direction: "cinema",
        production: settled.production,
        shots: [{ id: "s1", ch: "One", dur: 5, stage: "none", look: "all", move: "cut", drift: false, zoom: 1, scriptText: "Test.", speed: 1, blocks: [] }],
      });
      const opened = await engine.openSession(film, "reel");
      assert.equal(opened.supported, true);
      if (!opened.supported) throw new Error(`expected supported ${fps} fps preview session`);
      assert.equal(opened.fps, fps);
      assert.equal(opened.durationFrames, rendered.timeline.frameCount);
      const start = rendered.timeline.shots[1].startFrame;
      const f2 = await engine.frame(opened.session, start + 2, { encoding: "png" });
      const f3 = await engine.frame(opened.session, start + 3, { encoding: "png" });
      assert.equal(f2.bytes.equals(f3.bytes), false, `${fps} fps film preview must step every frame without holding`);

      // Contrast: a channel motion rule still refuses the mismatched fps manifest.
      const ruled = settleFilm(answers("drawn"), { direction: "cinema" }, { manifestFps: [fps] });
      assert.equal(ruled.controls?.cadence, "on-2s");
      await assert.rejects(
        planCinema(slug, "reel", false, undefined, ruled.controls),
        new RegExp(`sets fps ${fps}, but this film's cadence is on-2s, which renders at 30 fps`),
      );
    } finally {
      engine.close();
      fs.rmSync(pkg, { recursive: true, force: true });
    }
  }
});
