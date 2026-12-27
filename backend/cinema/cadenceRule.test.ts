/**
 * File Description: Tests that encode the owner's decision of 2026-12-27 for the frame cadence: a channel imposes nothing
 * unless its rule says so, and a motion rule that sets a cadence really changes a Cinema film (its frame rate and how many
 * frames each drawn picture is held), while a profile's own `visual.cadence` stays a suggestion.
 * Inputs and outputs: throwaway channels, vision answers, the cartridge-swap Cinema fixture and a throwaway package ->
 * assertions on the settled controls, the packed frames, the brief and the frame-rate check.
 * Used by: bun run test / npm test (backend glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { YOU_DECIDE, type VisionAnswers } from "../../src/vision";
import { environment } from "../env";
import { REPO_ROOT } from "../paths";
import type { TimedWord } from "../pcm";
import { initChannelProfile, updateChannelRules } from "../channels/store";
import { settleFilm } from "../filmSettings";
import { cinemaBrief, filmCadence } from "../pipeline/cinema";
import { resolveCinemaTimeline } from "./cues";
import { buildCinemaAtlas } from "./craft/atlas";
import { buildPackedFrames, heldFrame, renderCinemaFilm } from "./runner";
import { getCinemaScene } from "./sceneProgram";
import { parseCinemaManifest } from "./schema";

const channels = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cadence-rule-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cadence-pkg-"));
const previous = environment.AIDEOS_CHANNELS_DIR;
environment.AIDEOS_CHANNELS_DIR = channels;
initChannelProfile("drawn", "tech-explainer");
updateChannelRules("drawn", () => ({ motion: { rule: "Our films move on twos, like drawn animation.", sets: { cadence: "on-2s" } } }));
// The horror template suggests on-2s in visual.cadence but has no rule.
initChannelProfile("horror", "watercolor-horror");

after(() => {
  fs.rmSync(channels, { recursive: true, force: true });
  fs.rmSync(scratch, { recursive: true, force: true });
  if (previous === undefined) delete environment.AIDEOS_CHANNELS_DIR;
  else environment.AIDEOS_CHANNELS_DIR = previous;
});

const FIXTURE_DIR = path.join(REPO_ROOT, "test_fixtures/cinema/cartridge-swap");
const WORDS = (JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "words.json"), "utf8")) as { words: TimedWord[] }).words;

// Vision answers for a film on one channel, leaving every creative question to the film.
function answers(channel: string): VisionAnswers {
  return { channel, voice: "cloned-voice", feeling: YOU_DECIDE, audience: YOU_DECIDE, style: YOU_DECIDE, music: YOU_DECIDE, shape: YOU_DECIDE, extra: YOU_DECIDE };
}

test("owner decision 2026-12-27: a channel sets the cadence only through a rule; a profile's visual.cadence imposes nothing", () => {
  assert.equal(settleFilm(answers("drawn"), undefined).controls?.cadence, "on-2s");
  assert.equal(settleFilm(answers("horror"), undefined).controls?.cadence, undefined, "a suggestion became a silent default");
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
