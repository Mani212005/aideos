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
import { approvalPath, proposeFilmApproval, readFilmApproval, stampOwnerApproval } from "../../filmApproval/record";
import { REPO_ROOT } from "../../paths";
import { encodeWav } from "../../pcm";
import { createCinemaPreviewEngine } from "../../preview/cinemaPreview";
import { planCinema } from "../../pipeline/cinema";
import { spawnSyncBounded } from "../../proc";
import { loadCinemaEvidence } from "../../review/cinemaEvidence";
import { resolvePackageDir } from "../../videoPackageLoader";
import { CINEMA_CARDS, DARKROOM_CARDS } from "../cinema.cards";
import { applyDarkroomToRgba, applyDarkroomToRgbaBatch, darkroomPassTimeoutMs } from "../darkroom";
import { resolveDarkroomFinish } from "../darkroom/presets";
import { loadCinemaManifest, loadTimedWords, renderCinemaFilm, renderCinemaShot } from "../runner";
import { synthesizeCadenceNarration } from "../../testSupport/cadenceVoice";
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

test("applyDarkroomPass rejects a missing input MP4 cleanly and scales timeout by frames and size", async () => {
  const opts: DarkroomPassOptions = {
    inputMp4: "/nonexistent/aideos-darkroom-missing.mp4",
    outputMp4: "/nonexistent/aideos-darkroom-out.mp4",
    preset: "clean",
  };
  const run: Promise<DarkroomPassResult> = applyDarkroomPass(opts);
  await assert.rejects(run, /Darkroom input MP4 not found/);

  const short1080 = darkroomPassTimeoutMs(300, 1920, 1080);
  const fiveMin1080p60 = darkroomPassTimeoutMs(18_000, 1920, 1080);
  const tenMin4k60 = darkroomPassTimeoutMs(36_000, 3840, 2160);
  assert.equal(short1080, 120_000, "short clip keeps 120 s floor");
  assert.ok(fiveMin1080p60 >= 1_200_000, `5 min 1080p60 needs generous headroom, got ${fiveMin1080p60}ms`);
  assert.ok(tenMin4k60 > fiveMin1080p60 * 4, `10 min 4K60 must scale with frames and pixel area, got ${tenMin4k60}ms`);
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

  // 2. Async applyDarkroomToRgba and applyDarkroomToRgbaBatch strongly desaturate vivid pixels under noir-grain.
  const vivid = Buffer.alloc(64 * 64 * 4);
  for (let i = 0; i < vivid.length; i += 4) {
    vivid[i] = 20;
    vivid[i + 1] = 60;
    vivid[i + 2] = 240;
    vivid[i + 3] = 255;
  }
  const gradedRgba = await applyDarkroomToRgba(vivid, 64, 64, "noir-grain");
  assert.ok(meanChroma(vivid) > 150 && meanChroma(gradedRgba) < 60, `noir-grain must desaturate vivid frame (before=${meanChroma(vivid)}, after=${meanChroma(gradedRgba)})`);
  const gradedBatch = await applyDarkroomToRgbaBatch([vivid, vivid], 64, 64, "noir-grain");
  assert.equal(gradedBatch.length, 2);
  assert.ok(meanChroma(gradedBatch[1]) < 60, "batched async Darkroom pass grades every frame");

  // Pure resolution rules: explicit "none" wins over channel; omitted inherits channel only when present.
  assert.deepEqual(resolveDarkroomFinish(undefined, "35mm-warm"), { preset: "35mm-warm", source: "channel", channelDefault: "35mm-warm" });
  assert.deepEqual(resolveDarkroomFinish("none", "35mm-warm"), { preset: null, source: "film", channelDefault: "35mm-warm" });
  assert.deepEqual(resolveDarkroomFinish("noir-grain", "35mm-warm"), { preset: "noir-grain", source: "film", channelDefault: "35mm-warm" });
  assert.deepEqual(resolveDarkroomFinish(undefined, undefined), { preset: null, source: "none", channelDefault: null });

  // 3. Real Cinema export, single-shot clip, Studio preview, channel defaults, explicit "none", and legacy film preservation.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-darkroom-film-"));
  const prevChannels = environment.AIDEOS_CHANNELS_DIR;
  const channelsDir = path.join(tmp, "channels");
  environment.AIDEOS_CHANNELS_DIR = channelsDir;
  const slug = "darkroom-cinema-proof";
  const legacySlug = "darkroom-legacy-proof";
  const pkg = resolvePackageDir(slug);
  const legacyPkg = resolvePackageDir(legacySlug);
  const engine = createCinemaPreviewEngine();
  try {
    initChannelProfile("noir-lab", "multi-style-lab", { darkroomPreset: "noir-grain" });
    assert.equal(resolveChannelDefaults("noir-lab").darkroomPreset, "noir-grain");

    const fixtureDir = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");
    const baseManifest = loadCinemaManifest(path.join(fixtureDir, "manifest.json"));
    const words = loadTimedWords(path.join(fixtureDir, "words.json"));
    const wav = encodeWav(synthesizeCadenceNarration(words, 11.1, 48000), 48000);
    for (const [id, dir] of [[slug, pkg], [legacySlug, legacyPkg]] as const) {
      fs.mkdirSync(path.join(dir, "cinema"), { recursive: true });
      fs.writeFileSync(path.join(dir, "voiceover.wav"), wav);
      fs.writeFileSync(path.join(dir, "voiceover_words.json"), JSON.stringify({ words }, null, 2));
      fs.writeFileSync(path.join(dir, "cinema/manifest.json"), JSON.stringify({ ...baseManifest, id, width: 1920, height: 1080 }, null, 2));
    }

    // New film proposed on noir-lab captures the channel's Darkroom finish in approval.json.
    const proposed = proposeFilmApproval(slug, "noir-lab", "engine-score", { direction: "cinema", reason: "3D hardware cutaway" });
    assert.equal(proposed.darkroom, "noir-grain");
    stampOwnerApproval(slug, proposed.revision, "owner");

    // Plain manifest without darkroom inherits channel darkroom in planCinema and Studio inspect/preview.
    const channelPlan = await planCinema(slug, "long", false, undefined, readFilmApproval(slug)?.darkroom);
    if ("kind" in channelPlan) throw new Error("expected CinemaPlan, got InputNeeded");
    assert.equal(channelPlan.darkroom, "noir-grain", "new film inherits channel darkroomPreset in planCinema");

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

    const channelSnap = await engine.inspectProject(slug, "long", baseFilm);
    assert.deepEqual(channelSnap.darkroom, { preset: "noir-grain", source: "channel", channelDefault: "noir-grain" });
    const channelSession = await engine.openSession(baseFilm, "long");
    assert.ok(channelSession.supported);
    const channelBatch = await engine.frames(channelSession.session, [0, 1], { encoding: "png" });
    assert.equal(channelBatch.length, 2);
    const channelPreviewPng = path.join(tmp, "preview-channel.png");
    fs.writeFileSync(channelPreviewPng, channelBatch[0].bytes);
    const channelPreviewRgba = decodeFirstFrameRgba(channelPreviewPng, 270, 152);
    assert.ok(meanChroma(channelPreviewRgba) < 40, `channel-inherited preview must apply noir-grain (chroma=${meanChroma(channelPreviewRgba).toFixed(1)})`);

    // Shot still also inherits channel darkroom finish and updates its cache key and pixels.
    const channelStill = await engine.renderShotStill(slug, "long", "ticket-in", undefined, { width: 320 });
    const channelStillPng = path.join(tmp, "still-channel.png");
    fs.writeFileSync(channelStillPng, engine.shotStill(channelStill.key)!);
    const channelStillRgba = decodeFirstFrameRgba(channelStillPng, 320, 180);
    assert.ok(meanChroma(channelStillRgba) < 40, `channel-inherited shot still must apply noir-grain (chroma=${meanChroma(channelStillRgba).toFixed(1)})`);

    // Explicit "darkroom": "none" wins over the channel finish in Studio inspect, Studio preview, planCinema, and export.
    const noneManifest = { ...baseManifest, id: slug, width: 1920, height: 1080, darkroom: "none" as const };
    fs.writeFileSync(path.join(pkg, "cinema/manifest.json"), JSON.stringify(noneManifest, null, 2));
    const nonePlan = await planCinema(slug, "long", false, undefined, readFilmApproval(slug)?.darkroom);
    if ("kind" in nonePlan) throw new Error("expected CinemaPlan, got InputNeeded");
    assert.equal(nonePlan.darkroom, undefined, 'explicit "none" overrides channel finish in planCinema');

    const noneFilm = parseFilm({ ...baseFilm, cinema: { manifest: noneManifest } });
    const noneSnap = await engine.inspectProject(slug, "long", noneFilm);
    assert.deepEqual(noneSnap.darkroom, { preset: null, source: "film", channelDefault: "noir-grain" });
    const noneSession = await engine.openSession(noneFilm, "long");
    assert.ok(noneSession.supported);
    const nonePreviewPng = path.join(tmp, "preview-none.png");
    fs.writeFileSync(nonePreviewPng, (await engine.frame(noneSession.session, 0, { encoding: "png" })).bytes);
    const nonePreviewRgba = decodeFirstFrameRgba(nonePreviewPng, 270, 152);
    assert.ok(meanChroma(nonePreviewRgba) > 100, `explicit "none" preview must stay vivid raw (chroma=${meanChroma(nonePreviewRgba).toFixed(1)})`);

    const noneStill = await engine.renderShotStill(slug, "long", "ticket-in", noneManifest, { width: 320 });
    assert.notEqual(noneStill.key, channelStill.key, 'explicit "none" must change shot still cache key');
    const noneStillPng = path.join(tmp, "still-none.png");
    fs.writeFileSync(noneStillPng, engine.shotStill(noneStill.key)!);
    const noneStillRgba = decodeFirstFrameRgba(noneStillPng, 320, 180);
    assert.ok(meanChroma(noneStillRgba) > 100, `explicit "none" shot still must stay vivid raw (chroma=${meanChroma(noneStillRgba).toFixed(1)})`);

    // Legacy saved film (pre-Darkroom approval.json with legacy preset and without darkroom field) on the SAME noir-lab channel stays untouched.
    const legacyApproval = {
      schema: "aideos.film-approval/1",
      film: legacySlug,
      revision: proposed.revision,
      channel: "noir-lab",
      recipe: "swiss-poster",
      dials: { medium: "live-stage", color: "swiss-industrial", lighting: "studio-key", texture: "stage-grain", camera: "scene-program" },
      music: "engine-score",
      approval: { by: "owner", at: "2026-12-28T00:00:00.000Z" },
    };
    fs.writeFileSync(approvalPath(legacySlug), JSON.stringify(legacyApproval, null, 2));
    assert.equal(readFilmApproval(legacySlug)?.darkroom, undefined, "older approval.json reads with no darkroom");

    const legacyPlan = await planCinema(legacySlug, "long", false, undefined, readFilmApproval(legacySlug)?.darkroom);
    if ("kind" in legacyPlan) throw new Error("expected CinemaPlan, got InputNeeded");
    assert.equal(legacyPlan.darkroom, undefined, "existing film without approval.darkroom stays unchanged in planCinema");

    const legacyFilm = parseFilm({ ...baseFilm, id: legacySlug, voiceover: { src: `videos/${legacySlug}/voiceover.wav`, durationSec: 11.1 } });
    const legacySnap = await engine.inspectProject(legacySlug, "long", legacyFilm);
    assert.deepEqual(legacySnap.darkroom, { preset: null, source: "none", channelDefault: null });
    const legacySession = await engine.openSession(legacyFilm, "long");
    assert.ok(legacySession.supported);
    const legacyPreviewPng = path.join(tmp, "preview-legacy.png");
    fs.writeFileSync(legacyPreviewPng, (await engine.frame(legacySession.session, 0, { encoding: "png" })).bytes);
    const legacyPreviewRgba = decodeFirstFrameRgba(legacyPreviewPng, 270, 152);
    assert.ok(meanChroma(legacyPreviewRgba) > 100, `legacy saved film must NOT silently turn noir-grain (chroma=${meanChroma(legacyPreviewRgba).toFixed(1)})`);

    // Export raw vs noir-grain (single-pass FFmpeg) and confirm pixels, evidence SHA-256, and single-shot clip.
    const noirManifestPath = path.join(tmp, "noir-manifest.json");
    fs.writeFileSync(noirManifestPath, JSON.stringify({ ...baseManifest, id: slug, darkroom: "noir-grain" }, null, 2));

    const rawRes = await renderCinemaFilm({
      manifestPath: path.join(pkg, "cinema/manifest.json"), // has explicit darkroom: "none"
      wordsOverride: words,
      outDir: path.join(tmp, "raw"),
      width: 270,
      height: 152,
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
    assert.equal(verified.status, "verified", "evidence SHA-256 must match the single-pass Darkroom-graded MP4");

    const rawFrame0 = decodeFirstFrameRgba(rawRes.mp4Path, 270, 152);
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
  } finally {
    engine.close();
    if (prevChannels === undefined) delete environment.AIDEOS_CHANNELS_DIR;
    else environment.AIDEOS_CHANNELS_DIR = prevChannels;
    fs.rmSync(pkg, { recursive: true, force: true });
    fs.rmSync(legacyPkg, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
