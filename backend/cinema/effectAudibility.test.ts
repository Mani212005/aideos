/**
 * File Description: Holds the Cinema mixer to the export gate: an effect event the planner lays must be heard by the
 * gate's own rule (backend/exportGate/sound.ts: measureStemFiles and effectHeardAt, the functions the gate runs) after
 * mixing and mastering, also when the voice is loud at that instant and the effect's sound sits mostly below 150 Hz or
 * swells late. An effect so sharp that the peak cap stops it stays under the cap and is named in the warnings.
 * Inputs and outputs: a synthetic speech-band voice, synthetic recorded effect clips and one effect event each ->
 * rendered stems, measured by the gate, and the soundtrack's warnings.
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import type { TimedWord } from "../pcm";
import { effectHeardAt, measureStemFiles } from "../exportGate/sound";
import { resolveCinemaTimeline } from "./cues";
import { renderCinemaSoundtrack, type StereoTrack } from "./craft/audioSynth";
import type { CinemaSoundAssets } from "./craft/libraryAudio";
import { parseCinemaManifest } from "./schema";
import type { CinemaEffectEvent } from "./soundDesign";

const SAMPLE_RATE = 48_000;
/** Where the effect lands: on a word the narrator says loudly. */
const EVENT_SEC = 3;
/** The peak cap of the mixer (EFFECT_PEAK_MAX_DB in backend/cinema/craft/audioSynth.ts), relative to the speech level. */
const PEAK_CAP_DB = 12;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-effect-audibility-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

// A deterministic generator of uniform numbers in [-1, 1).
function noise(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 31 - 1;
  };
}

// A speech-band voice (noise through a crude 300 to 3000 Hz band) that is louder around the event, as a stressed word is.
function loudWordVoice(durationSec: number): Float32Array {
  const out = new Float32Array(Math.round(durationSec * SAMPLE_RATE));
  const next = noise(7);
  let low = 0;
  let lower = 0;
  for (let i = 0; i < out.length; i++) {
    const white = next();
    low += 0.33 * (white - low);
    lower += 0.04 * (low - lower);
    const t = i / SAMPLE_RATE;
    const level = t > EVENT_SEC - 0.4 && t < EVENT_SEC + 0.7 ? 0.5 : 0.2;
    out[i] = (low - lower) * level;
  }
  return out;
}

// A stereo clip from a function of time in seconds.
function clip(durationSec: number, sample: (t: number) => number): StereoTrack {
  const left = new Float32Array(Math.round(durationSec * SAMPLE_RATE));
  for (let i = 0; i < left.length; i++) left[i] = sample(i / SAMPLE_RATE);
  return { left, right: left.slice() };
}

const CLIPS: Record<string, StereoTrack> = {
  // A thud: almost all of it at 70 Hz, with a faint 1 kHz tick on top.
  "low-thud": clip(0.8, (t) => Math.exp(-t * 4) * (Math.sin(2 * Math.PI * 70 * t) + 0.03 * Math.sin(2 * Math.PI * 1000 * t))),
  // A whoosh that starts quietly and peaks 0.9 s in, after the gate stops listening.
  "late-swell": clip(1.2, (t) => Math.min(1, t / 0.9) ** 2 * Math.sin(2 * Math.PI * 900 * t)),
  // One sharp click and nothing else.
  spike: clip(0.5, (t) => (t < 1 / SAMPLE_RATE ? 1 : 0)),
};

// Renders the soundtrack of a short film with one effect event made of one clip, and measures it as the export gate does.
async function mixOne(item: string): Promise<{ heard: boolean; warnings: string[]; fxPeakOverVoiceDb: number }> {
  const words: TimedWord[] = Array.from({ length: 12 }, (_, i) => ({ word: `w${i}`, start: i * 0.45, end: i * 0.45 + 0.4 }));
  const manifest = parseCinemaManifest({
    schema: "aideos.cinema/1", id: `audibility-${item}`, title: "Audibility", scene: "cartridge-swap",
    shots: [{ id: "s1", startCue: { kind: "time", sec: 0 }, ground: "cobalt" }],
  });
  const timeline = resolveCinemaTimeline(manifest, words);
  const event: CinemaEffectEvent = {
    id: `fx-${item}`, kind: "push", visualIds: [`move-${item}`], timeSec: EVENT_SEC, frame: Math.round(EVENT_SEC * timeline.fps),
    targetDb: -10, hook: false, layers: [{ source: "library", item, align: "onset", gainDb: 0, pan: 0 }],
  };
  const assets: CinemaSoundAssets = {
    music: { source: "synth", reason: "test" }, effects: [event], warnings: [], musicClip: null, clips: new Map([[item, CLIPS[item]]]),
  };
  const dir = path.join(scratch, item);
  const metrics = renderCinemaSoundtrack(timeline, loudWordVoice(timeline.durationSec + 1), SAMPLE_RATE, dir, assets);
  const sound = await measureStemFiles({ voice: metrics.stems.narrationPath, music: metrics.stems.musicPath, effects: metrics.stems.fxPath });
  const loudest = (file: string) => {
    const bytes = fs.readFileSync(file);
    let peak = 0;
    for (let i = 44; i + 1 < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)) / 32768);
    return 20 * Math.log10(Math.max(peak, 1e-9));
  };
  return { heard: effectHeardAt(sound, EVENT_SEC), warnings: metrics.warnings, fxPeakOverVoiceDb: loudest(metrics.stems.fxPath) - metrics.mix.voiceSpeechRmsDb };
}

test("an effect mostly below 150 Hz is heard by the export gate against a loud word", async () => {
  const { heard, warnings } = await mixOne("low-thud");
  assert.equal(heard, true, "the gate does not hear the thud");
  assert.deepEqual(warnings, []);
});

test("an effect that swells after the gate stops listening is still heard by the export gate against a loud word", async () => {
  const { heard, warnings } = await mixOne("late-swell");
  assert.equal(heard, true, "the gate does not hear the swell");
  assert.deepEqual(warnings, []);
});

test("an effect too sharp to be heard under the peak cap stays under the cap and is named in the warnings", async () => {
  const { heard, warnings, fxPeakOverVoiceDb } = await mixOne("spike");
  assert.equal(heard, false);
  assert.ok(fxPeakOverVoiceDb <= PEAK_CAP_DB + 0.5, `the click peaks ${fxPeakOverVoiceDb.toFixed(1)} dB over the speech level`);
  assert.ok(warnings.some((warning) => warning.includes('"fx-spike"') && /peak cap/.test(warning)), `no warning names the click: ${warnings.join(" | ")}`);
});
