/**
 * File Description: Unit tests for the Cinema soundtrack mixer: library music + recorded foley mastering, silent voice when narration WAV is omitted, silent music when no library track is cached, legacy synthesized cue/field dropping without rewriting files, and silent tone TTS placeholder.
 * Inputs and outputs: Cartridge Swap timeline and legacy manifest fixture -> assertions on stem files, LUFS/dBTP loudness targets, silence, notices, and unchanged disk files.
 * Used by: bun run test.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../paths";
import { decodeWav, encodeWav } from "../pcm";
import { createCinemaPreviewEngine } from "../preview/cinemaPreview";
import { createTtsBackend } from "../tts";
import { resolvePackageDir } from "../videoPackageLoader";
import { parseFilm } from "../../src/dl/schema";
import { synthesizeCadenceNarration } from "../testSupport/cadenceVoice";
import { resolveCinemaTimeline } from "./cues";
import { renderCinemaSoundtrack } from "./craft/audioSynth";
import { loadCinemaManifest, loadTimedWords, prepareNarration, renderCinemaFilm } from "./runner";
import { parseCinemaManifest } from "./schema";

const FIXTURE_DIR = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");

function maxAbsSample(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

test("Cinema soundtrack mixer renders 4 stems within -18..-14 LUFS and <= -1.0 dBTP", () => {
  const manifest = loadCinemaManifest(path.join(FIXTURE_DIR, "manifest.json"));
  const words = loadTimedWords(path.join(FIXTURE_DIR, "words.json"));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-audio-"));
  try {
    const baseTimeline = resolveCinemaTimeline(manifest, words);
    const baseNarration = synthesizeCadenceNarration(words, baseTimeline.durationSec, baseTimeline.sampleRate);
    const baseMetrics = renderCinemaSoundtrack(baseTimeline, baseNarration, baseTimeline.sampleRate, path.join(tmp, "base"));

    for (const stemPath of Object.values(baseMetrics.stems)) {
      assert.ok(fs.existsSync(stemPath), `expected stem WAV at ${stemPath}`);
      assert.ok(fs.statSync(stemPath).size > 44, `expected non-empty WAV at ${stemPath}`);
    }

    assert.ok(
      baseMetrics.integratedLufs >= -18 && baseMetrics.integratedLufs <= -14,
      `expected integrated LUFS in [-18, -14], got ${baseMetrics.integratedLufs}`,
    );
    assert.ok(
      baseMetrics.truePeakDbtp <= -1.0,
      `expected true peak <= -1.0 dBTP, got ${baseMetrics.truePeakDbtp}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("missing narration WAV and missing cached library music both produce pure silence, never synthesized sound", async () => {
  const manifest = loadCinemaManifest(path.join(FIXTURE_DIR, "manifest.json"));
  const words = loadTimedWords(path.join(FIXTURE_DIR, "words.json"));

  // 1. Omitting narrationWavPath produces a silent voice buffer (never a synthesized voice).
  const prepared = prepareNarration(manifest, words);
  assert.equal(maxAbsSample(prepared.mono), 0, "voice buffer must be pure silence without a narration WAV");

  // 2. No cached library music produces a silent music stem (never a synthesized score).
  const timeline = resolveCinemaTimeline(manifest, words);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-silent-"));
  try {
    const metrics = renderCinemaSoundtrack(timeline, prepared.mono, prepared.sampleRate, tmp, {
      music: { source: "none", reason: "no cached track" },
      effects: [],
      warnings: ['Cinema music is silent: no cached track. Run "aideos audio fetch".'],
      musicClip: null,
      clips: new Map(),
    });
    assert.equal(metrics.music.source, "none");
    assert.equal(maxAbsSample(decodeWav(fs.readFileSync(metrics.stems.narrationPath)).samples), 0, "narration.wav must be silent");
    assert.equal(maxAbsSample(decodeWav(fs.readFileSync(metrics.stems.musicPath)).samples), 0, "music.wav must be silent");
    assert.equal(maxAbsSample(decodeWav(fs.readFileSync(metrics.stems.fxPath)).samples), 0, "fx.wav must be silent");
    assert.equal(maxAbsSample(decodeWav(fs.readFileSync(metrics.stems.masterPath)).samples), 0, "master.wav must be silent");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 3. The tone TTS placeholder is strictly silent (no 180 Hz humming sine wave).
  const toneTts = await createTtsBackend({ backend: "tone" });
  const toneSamples = await toneTts.synthesize("Hello world, this placeholder must be silent.");
  assert.ok(toneSamples.length > 0);
  assert.equal(maxAbsSample(toneSamples), 0, "tone TTS placeholder must produce silence");
});

test("legacy Cinema manifest with synthesized cues and old score fields opens, previews, and exports cleanly without rewriting the file", async () => {
  const baseRaw = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "manifest.json"), "utf8")) as Record<string, unknown>;
  const words = loadTimedWords(path.join(FIXTURE_DIR, "words.json"));
  const slug = "legacy-synth-compat";
  const legacyRaw = {
    ...baseRaw,
    id: slug,
    width: 1920,
    height: 1080,
    audioCues: [
      ...(baseRaw.audioCues as unknown[]),
      { id: "old-clack", cue: { kind: "time", sec: 1.0 }, kind: "clack", gain: 0.9, pan: 0 },
      { id: "old-swish", cue: { kind: "time", sec: 2.0 }, kind: "swish", durationSec: 0.3, direction: 1, gain: 0.8, pan: 0 },
      { id: "old-bell", cue: { kind: "time", sec: 3.0 }, kind: "bell", midi: 81, gain: 0.7, pan: 0 },
      { id: "old-arp", cue: { kind: "time", sec: 4.0 }, kind: "arpeggio", gain: 0.6, pan: 0 },
      { id: "old-paper", cue: { kind: "time", sec: 5.0 }, kind: "paperFeed", gain: 0.5, pan: 0 },
      { id: "old-latch", cue: { kind: "time", sec: 6.0 }, kind: "latchChime", gain: 0.5, pan: 0 },
      { id: "old-sub", cue: { kind: "time", sec: 7.0 }, kind: "sub", gain: 0.5, pan: 0 },
    ],
    score: {
      ...(baseRaw.score as Record<string, unknown>),
      seed: 999,
      chords: [[38, 57, 60, 64]],
      dropBars: [1, 2],
      thinBars: [0],
    },
  };

  // 1. Parsing drops all 7 legacy synth cues with plain notices, keeps foley cues, and ignores legacy score fields.
  const notices: string[] = [];
  const parsed = parseCinemaManifest(legacyRaw, { onNotice: (n) => notices.push(n) });
  assert.equal(notices.length, 7, `expected 7 notices for 7 dropped synth cues, got ${notices.length}`);
  assert.ok(notices.every((n) => /Dropped legacy synthesized audio cue/.test(n)));
  assert.ok(parsed.audioCues.every((c) => c.kind === "foley"), "only recorded foley cues survive");
  assert.equal("seed" in (parsed.score as Record<string, unknown>), false);
  assert.equal("chords" in (parsed.score as Record<string, unknown>), false);
  assert.equal("dropBars" in (parsed.score as Record<string, unknown>), false);
  assert.equal("thinBars" in (parsed.score as Record<string, unknown>), false);

  // 2. Opening in preview and exporting an old manifest file on disk never rewrites the file.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-legacy-synth-"));
  const pkg = resolvePackageDir(slug);
  const engine = createCinemaPreviewEngine();
  try {
    fs.mkdirSync(path.join(pkg, "cinema"), { recursive: true });
    const manifestPath = path.join(pkg, "cinema/manifest.json");
    const serialized = JSON.stringify(legacyRaw, null, 2) + "\n";
    fs.writeFileSync(manifestPath, serialized, "utf8");
    const wavPath = path.join(pkg, "voiceover.wav");
    fs.writeFileSync(wavPath, encodeWav(synthesizeCadenceNarration(words, 11.1, 48000), 48000));
    fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words }, null, 2));

    // Export works end-to-end.
    const exported = await renderCinemaFilm({
      manifestPath,
      wordsOverride: words,
      narrationWavPath: wavPath,
      outDir: path.join(tmp, "out"),
      width: 270,
      height: 152,
      generateSheets: false,
    });
    assert.ok(fs.existsSync(exported.mp4Path));
    assert.ok(exported.audioMetrics.effects.every((e) => e.sounds.every((s) => s.origin === "recorded")));

    // Studio preview opens and renders a frame cleanly from the legacy manifest on disk.
    const film = parseFilm({
      id: slug,
      title: "Legacy Synth Compat",
      fps: 30,
      direction: "cinema",
      accent: "#ff490c",
      chapters: ["Swap"],
      canvas: { nodes: [{ id: "a", label: "A", x: 0, y: 0 }, { id: "b", label: "B", x: 200, y: 0 }], edges: [{ from: "a", to: "b" }] },
      shots: [{ id: "s1", dur: 11.1, look: "a", move: "cut", stage: "none", blocks: [] }],
    });
    const session = await engine.openSession(film, "long");
    assert.equal(session.supported, true);
    if (session.supported) {
      const frame = await engine.frame(session.session, 0, { encoding: "png" });
      assert.ok(frame.bytes.length > 0);
    }

    // The file on disk was NEVER rewritten.
    assert.equal(fs.readFileSync(manifestPath, "utf8"), serialized, "opening and exporting must never rewrite the legacy manifest file");
  } finally {
    engine.close();
    fs.rmSync(pkg, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
