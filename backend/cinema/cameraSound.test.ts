/**
 * File Description: Tests for the captain's 2026-12-24 camera-and-sound order in the Cinema engine: manifest camera moves (push, pull, pan) that the renderer applies, library music chosen and recorded in the manifest instead of the synth score, and recorded foley effects (never synthesized) on every visual event that stay audible under the voice.
 * Inputs and outputs: The cartridge-swap fixture with camera moves and music choices added, synthetic narration and the synthetic test audio library -> assertions on packed camera params, focal rects, music stem content, manifest records and measured effect levels.
 * Used by: bun run test.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../paths";
import type { TimedWord } from "../pcm";
import { loadAudioLibrary } from "../audioLibrary/library";
import { recordCinemaMusicChoice } from "../pipeline/cinema";
import { THRESHOLDS } from "../review/thresholds";
import { synthesizeCadenceNarration } from "../testSupport/cadenceVoice";
import { resolveCinemaTimeline, resolveFrameContext, type ResolvedCinemaTimeline } from "./cues";
import { renderCinemaSoundtrack } from "./craft/audioSynth";
import { decodeAudioFileStereo, loadCinemaSoundAssets } from "./craft/libraryAudio";
import { buildCinemaAtlas, type BuiltAtlas } from "./craft/atlas";
import { CinemaStageBuilder } from "./craft/math3d";
import { buildPackedFrames } from "./runner";
import { getCinemaScene } from "./sceneProgram";
import { parseCinemaManifest } from "./schema";

const FIXTURE_DIR = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");
const WORDS = (JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "words.json"), "utf8")) as { words: TimedWord[] }).words;
let atlas: BuiltAtlas | undefined;

// Builds the cartridge-swap atlas once (software rasterizer) so frames pack exactly as they render.
function sceneAtlas(): BuiltAtlas {
  if (!atlas) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-camera-atlas-"));
    process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
    const timeline = resolveCinemaTimeline(parseCinemaManifest(rawFixture()), WORDS);
    atlas = buildCinemaAtlas(getCinemaScene("cartridge-swap").buildAtlasSpec(timeline), dir, { preferSoftware: true });
  }
  return atlas;
}

// Returns a fresh copy of the fixture manifest JSON for a test to edit.
function rawFixture(): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "manifest.json"), "utf8"));
}

// Resolves an edited fixture manifest against the fixture narration words.
function timelineOf(raw: Record<string, any>): ResolvedCinemaTimeline {
  return resolveCinemaTimeline(parseCinemaManifest(raw), WORDS);
}

// Reads the 24 packed camera params of one frame.
function paramsAt(timeline: ResolvedCinemaTimeline, frame: number): Float32Array {
  return packedParams(buildPackedFrames(timeline, getCinemaScene("cartridge-swap"), sceneAtlas(), [frame]).frames[0].buffer);
}

// Copies the 24 camera params out of a packed frame buffer (after its two int32 counts).
function packedParams(buffer: Buffer): Float32Array {
  return new Float32Array(buffer.buffer.slice(buffer.byteOffset + 8, buffer.byteOffset + 8 + 96));
}

// Measures a stereo track's energy at one frequency with the Goertzel algorithm.
function toneEnergy(samples: Float32Array, sampleRate: number, hz: number): number {
  const k = 2 * Math.cos((2 * Math.PI * hz) / sampleRate);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const s0 = samples[i] + k * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - k * s1 * s2;
}

test("camera order 2026-12-24: a shot's push bound to a spoken word is applied by the renderer and holds after it lands", () => {
  const raw = rawFixture();
  raw.shots[1].camera = [{ move: "push", amount: 0.08, startCue: { kind: "word", word: "base" } }];
  const moved = timelineOf(raw);
  const still = timelineOf(rawFixture());
  const [move] = moved.cameraMoves;
  const baseWord = WORDS.find((word) => word.word.toLowerCase() === "base")!;
  assert.equal(move.shotId, "billing-dock");
  assert.equal(move.startFrame, Math.round(baseWord.start * moved.fps), "the push starts on the word it serves");
  assert.equal(move.endFrame, moved.shots[1].endFrame, "without an end cue the push runs to the cut");

  const before = move.startFrame - 1;
  const after = move.endFrame - 1;
  assert.deepEqual(resolveFrameContext(moved, before).camera, { zoom: 1, panX: 0, panY: 0 });
  assert.ok(Math.abs(resolveFrameContext(moved, after).camera.zoom - 1.08) < 1e-6);
  const ratio = paramsAt(moved, after)[1] / paramsAt(still, after)[1];
  assert.ok(Math.abs(ratio - 1.08) < 1e-4, `renderer focal scale must grow 1.08x at the end of the push, got ${ratio}`);
  assert.equal(paramsAt(moved, before)[1], paramsAt(still, before)[1], "before the push the framing is the scene's own");
});

test("camera order 2026-12-24: pull and pan move the rendered framing, compose, and carry the focal rect with them", () => {
  const raw = rawFixture();
  raw.shots[4].camera = [
    { move: "pull", amount: 0.1, endCue: { kind: "word", word: "different" } },
    { move: "pan", direction: "left", distance: 0.06, startCue: { kind: "word", word: "different" } },
  ];
  const moved = timelineOf(raw);
  const still = timelineOf(rawFixture());
  const shot = moved.shots[4];
  const last = shot.endFrame - 1;
  const state = resolveFrameContext(moved, last).camera;
  assert.ok(Math.abs(state.zoom - 1 / 1.1) < 1e-6, "the finished pull holds while the pan runs");
  assert.ok(Math.abs(state.panX - 0.06 * moved.manifest.width) < 1e-6, "a pan left moves the content right by its distance");
  const halfW = moved.manifest.width / 2;
  const movedParams = paramsAt(moved, last);
  const stillParams = paramsAt(still, last);
  assert.ok(Math.abs(movedParams[2] - stillParams[2] - state.panX / halfW) < 1e-5, "the pan shifts the projection centre");

  const frames = Array.from({ length: shot.frameCount }, (_, i) => shot.startFrame + i);
  const movedFocal = buildPackedFrames(moved, getCinemaScene("cartridge-swap"), sceneAtlas(), frames).focalRects[shot.id];
  const stillFocal = buildPackedFrames(still, getCinemaScene("cartridge-swap"), sceneAtlas(), frames).focalRects[shot.id];
  assert.ok(movedFocal.x + movedFocal.width > stillFocal.x + stillFocal.width, "the HUD check sees the subject where the pan carries it");
});

test("camera order 2026-12-24: moves that are too small or too fast for the review camera thresholds are refused", () => {
  const tooSmall = rawFixture();
  tooSmall.shots[0].camera = [{ move: "push", amount: THRESHOLDS.camera.minZoomRatio - 1 - 0.01 }];
  assert.throws(() => timelineOf(tooSmall), /purposeful move/);
  const tooFast = rawFixture();
  tooFast.shots[2].camera = [{ move: "pan", direction: "right", distance: 0.3, ease: "expo" }];
  assert.throws(() => timelineOf(tooFast), /frame widths per second/);
  const snapZoom = rawFixture();
  snapZoom.shots[1].camera = [{ move: "push", amount: 0.12, startCue: { kind: "word", word: "base" }, endCue: { kind: "word", word: "model" } }];
  assert.throws(() => timelineOf(snapZoom), /zooms at up to/);
  const noDirection = rawFixture();
  noDirection.shots[0].camera = [{ move: "pan" }];
  assert.throws(() => parseCinemaManifest(noDirection), /direction/);
});

test("music order 2026-12-24: the manifest's library track plays instead of the synth score and its identity is recorded", () => {
  const raw = rawFixture();
  raw.music = { source: "library", track: "test-music-b" };
  const timeline = timelineOf(raw);
  const assets = loadCinemaSoundAssets(timeline);
  assert.equal(assets.music.source, "library");
  const narration = synthesizeCadenceNarration(WORDS, timeline.durationSec, timeline.sampleRate);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-music-"));
  try {
    const metrics = renderCinemaSoundtrack(timeline, narration, timeline.sampleRate, tmp, assets);
    assert.equal(metrics.music.source, "library");
    assert.equal(metrics.music.source === "library" && metrics.music.track, "test-music-b");
    assert.equal(metrics.music.source === "library" && metrics.music.chosenBy, "author");
    // test-music-b is a 220 Hz tone; the music stem must carry it, not the other library tones or the synth groove.
    const stem = decodeAudioFileStereo(metrics.stems.musicPath, timeline.sampleRate).left;
    const chosen = toneEnergy(stem, timeline.sampleRate, 220);
    assert.ok(chosen > 50 * toneEnergy(stem, timeline.sampleRate, 110), "music stem plays the chosen track");
    assert.ok(chosen > 50 * toneEnergy(stem, timeline.sampleRate, 330), "music stem plays the chosen track");
    assert.ok(
      Math.abs(metrics.mix.musicUnderVoiceDb - THRESHOLDS.loudness.musicUnderVoiceTargetDb) <= 1,
      `music sits at the target under speech, got ${metrics.mix.musicUnderVoiceDb} dB`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("music order 2026-12-24: with no music named, the default scorer's cached library pick is written into the manifest", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-pick-"));
  try {
    const manifestPath = path.join(tmp, "manifest.json");
    fs.writeFileSync(manifestPath, JSON.stringify(rawFixture(), null, 2));
    const timeline = timelineOf(rawFixture());
    assert.equal(recordCinemaMusicChoice(manifestPath, timeline), true);
    const written = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    assert.equal(written.music.source, "library");
    assert.equal(written.music.chosenBy, "default-scorer");
    assert.match(written.music.track, /^test-music-/, "only cache-verified tracks are eligible");
    assert.equal(recordCinemaMusicChoice(manifestPath, timelineOf(written)), false, "a recorded choice is kept");

    const uncached = rawFixture();
    uncached.music = { source: "library", track: "mk-175" };
    assert.throws(() => loadCinemaSoundAssets(timelineOf(uncached)), /aideos audio fetch mk-175/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("effects order 2026-12-24: every cut, camera move and contact gets recorded foley (never a synthesized sound), audible under the voice", () => {
  const raw = rawFixture();
  raw.shots[0].camera = [{ move: "push", amount: 0.15 }];
  raw.shots[2].camera = [{ move: "pull", amount: 0.1 }];
  raw.shots[4].camera = [{ move: "pan", direction: "right", distance: 0.05, startCue: { kind: "word", word: "different" } }];
  const timeline = timelineOf(raw);
  const assets = loadCinemaSoundAssets(timeline);
  const visualIds = new Set(assets.effects.flatMap((event) => event.visualIds));
  for (const edit of timeline.edits) assert.ok(visualIds.has(`edit-${edit.index + 1}`), `cut ${edit.index + 1} has an effect`);
  for (const move of timeline.cameraMoves) assert.ok(visualIds.has(move.id), `camera move ${move.id} has an effect`);
  for (const contact of timeline.contacts) assert.ok(visualIds.has(contact.id), `contact ${contact.id} has an effect`);
  for (const cue of timeline.audioCues) assert.ok(visualIds.has(cue.id), `foley cue ${cue.id} has an effect`);
  // Owner 2026-12-24: automatic effects and the fixture's authored foley cues are recorded foley from the library, never synthesized sounds.
  assert.deepEqual(assets.warnings, [], "the synthetic test library supplies every planned sound");
  const library = loadAudioLibrary();
  for (const event of assets.effects) {
    assert.ok(event.layers.length >= 1, `${event.id} carries an effect`);
    for (const layer of event.layers) {
      assert.equal(layer.source, "library", `${event.id} lays only library recordings`);
      if (layer.source !== "library") continue;
      const item = library.items.find((candidate) => candidate.id === layer.item);
      assert.equal(item?.foley, true, `${event.id} uses foley, not ${layer.item}`);
    }
  }
  assert.ok(assets.effects.some((event) => event.hook && event.timeSec <= 3), "the hook lands inside the first 3 s");

  const narration = synthesizeCadenceNarration(WORDS, timeline.durationSec, timeline.sampleRate);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-fx-"));
  try {
    const metrics = renderCinemaSoundtrack(timeline, narration, timeline.sampleRate, tmp, assets);
    assert.equal(metrics.effects.length, assets.effects.length);
    for (const effect of metrics.effects) {
      assert.ok(
        effect.levelDb >= THRESHOLDS.cinemaSound.effectAudibleMinDb,
        `${effect.id} measures ${effect.levelDb} dB under the voice; audible needs >= ${THRESHOLDS.cinemaSound.effectAudibleMinDb}`,
      );
      assert.ok(effect.levelDb < 0, `${effect.id} stays under the voice (${effect.levelDb} dB)`);
      assert.ok(effect.sounds.length > 0, `${effect.id} reports the sounds it played`);
      for (const sound of effect.sounds) {
        assert.equal(sound.origin, "recorded", `${effect.id} plays ${sound.layer}, which must be a recording`);
      }
    }
    assert.equal(metrics.mix.allEffectsAudible, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("sound order 2026-12-25: with no cached foley or music, every planned event is kept with no sound, warned about and never counted audible", () => {
  const timeline = timelineOf(rawFixture());
  const library = loadAudioLibrary();
  const bare = { ...library, items: library.items.filter((item) => item.kind !== "sfx" && item.kind !== "music") };
  const assets = loadCinemaSoundAssets(timeline, { library: bare });
  assert.equal(assets.music.source, "none");
  const visualIds = new Set(assets.effects.flatMap((event) => event.visualIds));
  for (const edit of timeline.edits) assert.ok(visualIds.has(`edit-${edit.index + 1}`), `cut ${edit.index + 1} is planned`);
  for (const contact of timeline.contacts) assert.ok(visualIds.has(contact.id), `contact ${contact.id} is planned`);
  for (const cue of timeline.audioCues) assert.ok(visualIds.has(cue.id), `foley cue ${cue.id} is planned`);
  assert.ok(assets.effects.some((event) => event.hook), "the hook is planned");
  for (const event of assets.effects) assert.deepEqual(event.layers, [], `${event.id} has no recorded sound`);
  assert.ok(assets.warnings.some((warning) => /Cinema music is silent/.test(warning)), "silent music is named");
  for (const cue of timeline.audioCues) assert.ok(assets.warnings.some((warning) => warning.includes(`foley cue ${cue.id}`)), `${cue.id} is named`);
  assert.ok(assets.warnings.some((warning) => warning.includes("hook")), "the missing hook sound is named");
  for (const warning of assets.warnings) assert.match(warning, /aideos audio fetch/);

  const narration = synthesizeCadenceNarration(WORDS, timeline.durationSec, timeline.sampleRate);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-bare-"));
  try {
    const metrics = renderCinemaSoundtrack(timeline, narration, timeline.sampleRate, tmp, assets);
    assert.deepEqual(metrics.warnings, assets.warnings);
    assert.equal(metrics.effects.length, assets.effects.length);
    for (const effect of metrics.effects) {
      assert.deepEqual(effect.sounds, [], `${effect.id} played nothing`);
      assert.equal(effect.audible, false, `${effect.id} is not audible`);
    }
    assert.equal(metrics.mix.allEffectsAudible, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("camera order 2026-12-24: a scene that never sets the camera still gets the manifest move", () => {
  const stage = new CinemaStageBuilder({ width: 64, height: 64, entries: {} }, 0, 1080, 1920);
  const plain = packedParams(stage.pack().buffer);
  stage.setCameraMove({ zoom: 1.1, panX: 54, panY: 0 });
  const params = packedParams(stage.pack().buffer);
  assert.ok(Math.abs(params[1] / plain[1] - 1.1) < 1e-5);
  assert.ok(Math.abs(params[2] - plain[2] - 54 / 540) < 1e-6);
  assert.throws(() => stage.setCameraMove({ zoom: 0, panX: 0, panY: 0 }), /Invalid camera move/);
});
