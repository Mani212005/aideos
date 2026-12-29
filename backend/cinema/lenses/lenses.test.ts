/**
 * File Description: Unit tests for the Cinema Lens registry and Darkroom finishing presets.
 * Inputs and outputs: Built-in lens registry and darkroom preset IDs -> structure, lookup, and filtergraph assertions.
 * Used by: bun run test and CI test suite.
 */

import "../../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseFilm } from "../../../src/dl/schema";
import { initChannelProfile, resolveChannelDefaults } from "../../channels/store";
import { environment } from "../../env";
import { REPO_ROOT } from "../../paths";
import { encodeWav } from "../../pcm";
import { createCinemaPreviewEngine } from "../../preview/cinemaPreview";
import { planCinema } from "../../pipeline/cinema";
import { spawnSyncBounded } from "../../proc";
import { loadCinemaEvidence } from "../../review/cinemaEvidence";
import { resolvePackageDir } from "../../videoPackageLoader";
import { CINEMA_CARDS, DARKROOM_CARDS } from "../cinema.cards";
import { applyDarkroomToRgba } from "../darkroom";
import { loadCinemaManifest, loadTimedWords, renderCinemaFilm, renderCinemaShot } from "../runner";
import { synthesizeCadenceNarration } from "../craft/audioSynth";
import {
  applyDarkroomPass,
  buildDarkroomFiltergraph,
  getDarkroomPreset,
  getLens,
  isLensRegistered,
  listDarkroomPresets,
  listLenses,
  type DarkroomPassOptions,
  type DarkroomPassResult,
} from "./index";

test("lens registry exposes live-stage with valid 4-part folder structure", async () => {
  const lenses = listLenses();
  assert.deepEqual(
    lenses.map((l) => l.id),
    ["live-stage"],
  );
  assert.equal(isLensRegistered("live-stage"), true);
  assert.equal(isLensRegistered("painters-desk"), false);
  assert.equal(isLensRegistered("expressive-2d"), false);
  assert.equal(isLensRegistered("miniature-set"), false);
  assert.equal(isLensRegistered("nonexistent-lens"), false);
  assert.throws(() => getLens("nonexistent-lens"), /Unknown Lens/);

  for (const desc of lenses) {
    assert.equal(fs.existsSync(desc.playbookPath), true, `${desc.id} missing PLAYBOOK.md`);
    assert.equal(fs.existsSync(path.join(desc.folderPath, "kit")), true, `${desc.id} missing kit/`);
    assert.equal(fs.existsSync(path.join(desc.folderPath, "runner.ts")), true, `${desc.id} missing runner.ts`);
    assert.equal(fs.existsSync(desc.referencesDir), true, `${desc.id} missing references/`);
    const refs = fs.readdirSync(desc.referencesDir).filter((f) => f.endsWith(".json"));
    assert.ok(refs.length >= 2, `${desc.id} should ship at least 2 reference specs`);
  }
});

test("darkroom presets build portable filtergraphs and reject unknown presets", () => {
  const presets = listDarkroomPresets().map((p) => p.id);
  assert.deepEqual(presets, ["clean", "35mm-warm", "watercolor-paper", "noir-grain", "chalk-board"]);
  for (const id of presets) {
    const spec = getDarkroomPreset(id);
    assert.equal(spec.id, id);
    const vf = buildDarkroomFiltergraph(id);
    assert.ok(vf.includes("format=yuv420p"), `${id} filtergraph must end in yuv420p`);
  }
  assert.throws(() => getDarkroomPreset("not-a-preset"), /Unknown Darkroom preset/);
});

test("applyDarkroomPass rejects a missing input MP4 cleanly", async () => {
  const opts: DarkroomPassOptions = {
    inputMp4: "/nonexistent/aideos-darkroom-missing.mp4",
    outputMp4: "/nonexistent/aideos-darkroom-out.mp4",
    preset: "clean",
  };
  const run: Promise<DarkroomPassResult> = applyDarkroomPass(opts);
  await assert.rejects(run, /Darkroom input MP4 not found/);
});

// Computes mean RGB chroma spread (max-min per pixel) of an RGBA buffer to verify saturation changes (e.g. noir-grain).
function meanChroma(rgba: Buffer): number {
  let sum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    sum += Math.max(r, g, b) - Math.min(r, g, b);
  }
  return sum / (rgba.length / 4);
}

// Decodes frame 0 of an MP4 or PNG file into raw RGBA8 bytes at the given size.
function decodeFirstFrameRgba(filePath: string, width: number, height: number): Buffer {
  const res = spawnSyncBounded(
    "ffmpeg",
    ["-v", "error", "-i", filePath, "-frames:v", "1", "-vf", `scale=${width}:${height}`, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  assert.equal(res.status, 0, String(res.stderr ?? ""));
  return Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout ?? "");
}

test("Darkroom finishes reach real Cinema export, single-shot clip, Studio preview, channel defaults, and toolbox cards", async () => {
  // 1. All 6 Darkroom toolbox cards are reachable from films.
  const parentCard = CINEMA_CARDS.find((card) => card.id === "light/darkroom");
  assert.equal(parentCard?.reach, "film");
  assert.equal(DARKROOM_CARDS.length, 5);
  for (const card of DARKROOM_CARDS) {
    assert.equal(card.reach, "film", `card ${card.id} must reach film`);
  }

  // 2. applyDarkroomToRgba strongly desaturates vivid pixels under noir-grain.
  const vivid = Buffer.alloc(64 * 64 * 4);
  for (let i = 0; i < vivid.length; i += 4) {
    vivid[i] = 20;
    vivid[i + 1] = 60;
    vivid[i + 2] = 240;
    vivid[i + 3] = 255;
  }
  const gradedRgba = applyDarkroomToRgba(vivid, 64, 64, "noir-grain");
  assert.ok(meanChroma(vivid) > 150 && meanChroma(gradedRgba) < 60, `noir-grain must desaturate vivid frame (before=${meanChroma(vivid)}, after=${meanChroma(gradedRgba)})`);

  // 3. Real Cinema export, single-shot clip, Studio preview, and channel default wiring.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-darkroom-film-"));
  const prevChannels = environment.AIDEOS_CHANNELS_DIR;
  const channelsDir = path.join(tmp, "channels");
  environment.AIDEOS_CHANNELS_DIR = channelsDir;
  const slug = "darkroom-cinema-proof";
  const pkg = resolvePackageDir(slug);
  const engine = createCinemaPreviewEngine();
  try {
    initChannelProfile("noir-lab", "multi-style-lab", { darkroomPreset: "noir-grain" });
    assert.equal(resolveChannelDefaults("noir-lab").darkroomPreset, "noir-grain");

    const fixtureDir = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");
    const baseManifest = loadCinemaManifest(path.join(fixtureDir, "manifest.json"));
    const words = loadTimedWords(path.join(fixtureDir, "words.json"));
    const wav = encodeWav(synthesizeCadenceNarration(words, 11.1, 48000), 48000);
    fs.mkdirSync(path.join(pkg, "cinema"), { recursive: true });
    fs.writeFileSync(path.join(pkg, "voiceover.wav"), wav);
    fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words }, null, 2));

    // Plain manifest without darkroom inherits channel darkroomPreset in planCinema.
    const plainManifestPath = path.join(pkg, "cinema/manifest.json");
    fs.writeFileSync(plainManifestPath, JSON.stringify({ ...baseManifest, id: slug, width: 1920, height: 1080 }, null, 2));
    const channelPlan = await planCinema(slug, "long", false, undefined, undefined, resolveChannelDefaults("noir-lab").darkroomPreset);
    if ("kind" in channelPlan) throw new Error("expected CinemaPlan, got InputNeeded");
    assert.equal(channelPlan.darkroom, "noir-grain", "planCinema inherits channel.visual.darkroomPreset");

    // Export raw vs noir-grain from manifest.darkroom and confirm pixels, evidence SHA-256, and single-shot clip.
    const noirManifestPath = path.join(tmp, "noir-manifest.json");
    fs.writeFileSync(noirManifestPath, JSON.stringify({ ...baseManifest, id: slug, darkroom: "noir-grain" }, null, 2));

    const rawRes = await renderCinemaFilm({
      manifestPath: path.join(fixtureDir, "manifest.json"),
      wordsOverride: words,
      outDir: path.join(tmp, "raw"),
      width: 270,
      height: 480,
      generateSheets: false,
    });
    const noirRes = await renderCinemaFilm({
      manifestPath: noirManifestPath,
      wordsOverride: words,
      outDir: path.join(tmp, "noir"),
      width: 270,
      height: 480,
      generateSheets: false,
    });

    assert.equal(rawRes.evidence.darkroom, undefined);
    assert.equal(noirRes.evidence.darkroom, "noir-grain");
    const verified = await loadCinemaEvidence(noirRes.mp4Path, noirRes.evidencePath);
    assert.equal(verified.status, "verified", "evidence SHA-256 must match the Darkroom-graded MP4");

    const rawFrame0 = decodeFirstFrameRgba(rawRes.mp4Path, 270, 480);
    const noirFrame0 = decodeFirstFrameRgba(noirRes.mp4Path, 270, 480);
    assert.ok(
      meanChroma(rawFrame0) > 100 && meanChroma(noirFrame0) < 40,
      `export noir-grain must desaturate cobalt ground (raw=${meanChroma(rawFrame0).toFixed(1)}, noir=${meanChroma(noirFrame0).toFixed(1)})`,
    );

    const shotRes = await renderCinemaShot({
      manifestPath: noirManifestPath,
      shotId: "ticket-in",
      wordsPath: path.join(fixtureDir, "words.json"),
      outDir: path.join(tmp, "shot"),
      width: 270,
      height: 480,
    });
    const shotFrame0 = decodeFirstFrameRgba(shotRes.mp4Path, 270, 480);
    assert.ok(meanChroma(shotFrame0) < 40, `renderCinemaShot must apply noir-grain (chroma=${meanChroma(shotFrame0).toFixed(1)})`);

    // Studio preview agrees with export: opening raw vs noir-grain sessions produces vivid vs desaturated PNG frames.
    const baseFilm = parseFilm({
      id: slug,
      title: "Darkroom Preview Proof",
      fps: 30,
      direction: "cinema",
      accent: "#ff490c",
      voiceover: { src: `videos/${slug}/voiceover.wav`, durationSec: 11.1 },
      chapters: ["Swap"],
      canvas: { nodes: [{ id: "a", label: "A", x: 0, y: 0 }, { id: "b", label: "B", x: 200, y: 0 }], edges: [{ from: "a", to: "b" }] },
      shots: [{ id: "s1", dur: 11.1, look: "a", move: "cut", stage: "none", blocks: [] }],
    });
    const rawSession = await engine.openSession(baseFilm, "long");
    assert.ok(rawSession.supported);
    const rawPreviewPng = path.join(tmp, "preview-raw.png");
    fs.writeFileSync(rawPreviewPng, (await engine.frame(rawSession.session, 0, { encoding: "png" })).bytes);

    const noirFilm = parseFilm({
      ...baseFilm,
      cinema: { manifest: { ...baseManifest, id: slug, width: 1920, height: 1080, darkroom: "noir-grain" } },
    });
    const noirSession = await engine.openSession(noirFilm, "long");
    assert.ok(noirSession.supported);
    const noirPreviewPng = path.join(tmp, "preview-noir.png");
    fs.writeFileSync(noirPreviewPng, (await engine.frame(noirSession.session, 0, { encoding: "png" })).bytes);

    const rawPreviewRgba = decodeFirstFrameRgba(rawPreviewPng, 270, 152);
    const noirPreviewRgba = decodeFirstFrameRgba(noirPreviewPng, 270, 152);
    assert.ok(
      meanChroma(rawPreviewRgba) > 100 && meanChroma(noirPreviewRgba) < 40,
      `Studio preview must apply noir-grain (raw=${meanChroma(rawPreviewRgba).toFixed(1)}, noir=${meanChroma(noirPreviewRgba).toFixed(1)})`,
    );
  } finally {
    engine.close();
    if (prevChannels === undefined) delete environment.AIDEOS_CHANNELS_DIR;
    else environment.AIDEOS_CHANNELS_DIR = prevChannels;
    fs.rmSync(pkg, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
