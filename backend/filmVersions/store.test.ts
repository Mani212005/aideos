/**
 * File Description: Tests for backend/filmVersions/store.ts and storage.ts covering Wide film, Short, both together, crash-safe halfway restore recovery, restart persistence, older-format films, sacred raw recordings, 15-auto/forever-named retention, APFS cloning vs Linux blob dedup, disk-full refusal, busy guards, and SSE events.
 * Inputs and outputs: isolated temporary AIDEOS_VIDEOS_DIR packages -> real filesystem assertions without touching videos/.
 * Used by: bun test / npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Film } from "../../src/dl/schema";
import { traceBus } from "../agentBridge/traceBus";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { readStoredReel, writeReelFilm } from "../reelCut/store";
import { sha256Hex } from "../sha256";
import { BLOBS_DIR_NAME, resolveStoredVersionFilePath, type StoredVersionFile } from "./storage";
import {
  autoCheckpointFilm,
  buildVersionPreview,
  deleteFilmVersion,
  FilmVersionError,
  listFilmVersions,
  MAX_AUTO_VERSIONS,
  recoverInterruptedRestore,
  renameFilmVersion,
  restoreFilmVersion,
  saveFilmVersion,
  type VersionStoreDeps,
} from "./store";
import type { VersionsChangeEvent } from "./types";

const noopRebuildSvg = () => {};

function makeFixtureFilm(slug: string, overrides: Partial<Film> = {}): Film {
  return {
    id: slug,
    title: "How Coffee Wakes You Up",
    fps: 30,
    accent: "#a63d2f",
    chapters: ["Coffee"],
    production: { tempo: "free" },
    canvas: {
      nodes: [
        { id: "n1", label: "Morning mug", x: -160, y: 0, w: 220, h: 70 },
        { id: "n2", label: "Ending", x: 160, y: 0, w: 220, h: 70 },
      ],
      edges: [{ from: "n1", to: "n2" }],
    },
    voiceover: {
      src: `videos/${slug}/voiceover.wav`,
      durationSec: 12,
      volume: 1,
      speed: 1,
      voice: "Maya",
    },
    shots: [
      { id: "s1", ch: "Coffee", dur: 6, stage: "frame", look: "n1", move: "cut", scriptText: "Coffee blocks sleep pressure.", blocks: [{ c: "TextReveal", text: "Morning mug", size: "headline" }] },
      { id: "s2", ch: "Coffee", dur: 6, stage: "frame", look: "n2", move: "cut", scriptText: "Drink before two in the afternoon.", blocks: [{ c: "TextReveal", text: "Ending", size: "headline" }] },
    ],
    ...overrides,
  } as Film;
}

function makeFakeWav(byteSize: number, fillByte: number): Buffer {
  const buf = Buffer.alloc(byteSize, fillByte);
  buf.write("RIFF", 0, "ascii");
  buf.write("WAVE", 8, "ascii");
  return buf;
}

function writePackageFixture(
  videosDir: string,
  slug: string,
  opts: {
    film?: Film;
    reelFilm?: Film | null;
    wavByte?: number;
    reelWavByte?: number;
    svgText?: string;
    scriptText?: string;
    withRawRecording?: boolean;
    withRender?: boolean;
  } = {},
): string {
  const pkgDir = path.join(videosDir, slug);
  fs.mkdirSync(path.join(pkgDir, "design"), { recursive: true });
  fs.mkdirSync(path.join(pkgDir, "visuals"), { recursive: true });

  const film = opts.film ?? makeFixtureFilm(slug);
  fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify(film, null, 2));
  fs.writeFileSync(path.join(pkgDir, "script.md"), opts.scriptText ?? "Coffee blocks sleep pressure.\n\nDrink before two in the afternoon.\n");
  fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), makeFakeWav(120 * 1024, opts.wavByte ?? 0x11));
  fs.writeFileSync(path.join(pkgDir, "voiceover_words.json"), JSON.stringify({ words: [{ word: "Coffee", start: 0, end: 0.4 }] }));
  fs.writeFileSync(path.join(pkgDir, "captions.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nCoffee\n");
  fs.writeFileSync(path.join(pkgDir, "narration.json"), JSON.stringify({ ttsBackend: "kokoro", voice: film.voiceover?.voice ?? "Maya" }));
  fs.writeFileSync(path.join(pkgDir, "design", "design.json"), JSON.stringify({ version: 1, note: "v1" }));
  fs.writeFileSync(path.join(pkgDir, "visuals", "mug.svg"), opts.svgText ?? "<svg><circle r='10'/></svg>");

  if (opts.reelFilm !== undefined && opts.reelFilm !== null) {
    fs.mkdirSync(path.join(pkgDir, "reel"), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "reel", "film.json"), JSON.stringify(opts.reelFilm, null, 2));
    fs.writeFileSync(path.join(pkgDir, "reel", "script.md"), "Short coffee cut.\n");
    fs.writeFileSync(path.join(pkgDir, "reel", "voiceover.wav"), makeFakeWav(96 * 1024, opts.reelWavByte ?? 0x22));
    fs.writeFileSync(path.join(pkgDir, "reel", "status.json"), JSON.stringify({ state: "passed" }));
  }

  if (opts.withRawRecording) {
    const takeDir = path.join(pkgDir, "voice-booth", "takes", "long-take-1");
    fs.mkdirSync(takeDir, { recursive: true });
    fs.writeFileSync(path.join(takeDir, "raw.wav"), makeFakeWav(80 * 1024, 0xaa));
    fs.writeFileSync(path.join(takeDir, "master.wav"), makeFakeWav(80 * 1024, 0xbb));
    fs.writeFileSync(path.join(takeDir, "take.json"), JSON.stringify({ source: "recording" }));
    fs.writeFileSync(
      path.join(pkgDir, "voice-booth", "own-voice.json"),
      JSON.stringify({ lines: [{ text: "Coffee blocks sleep pressure.", takeId: "long-take-1", from: 0, to: 100 }] }),
    );
  }

  if (opts.withRender) {
    fs.mkdirSync(path.join(pkgDir, "renders"), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "renders", "long.mp4"), Buffer.alloc(64 * 1024, 0xee));
  }

  return pkgDir;
}

describe("backend/filmVersions/store", () => {
  let tmpRoot: string;
  let prevVideosDir: string | undefined;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-versions-test-"));
    prevVideosDir = process.env.AIDEOS_VIDEOS_DIR;
    process.env.AIDEOS_VIDEOS_DIR = tmpRoot;
  });

  afterEach(() => {
    if (prevVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideosDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("saves and restores a wide film + Short together, auto-saves before restore so Undo works, and never touches raw recordings or renders", async () => {
    const slug = "coffee-story";
    const reelV1 = makeFixtureFilm(slug, {
      title: "Coffee Short V1",
      voiceover: { src: `videos/${slug}/reel/voiceover.wav`, durationSec: 9, volume: 1, speed: 1, voice: "Maya" },
      shots: [{ id: "r1", ch: "Coffee", dur: 9, stage: "frame", look: "n1", move: "cut", drift: false, zoom: 1, scriptText: "Short coffee cut.", blocks: [{ c: "TextReveal", text: "Hook", size: "headline" }] }],
    });
    const pkgDir = writePackageFixture(tmpRoot, slug, {
      reelFilm: reelV1,
      wavByte: 0x11,
      reelWavByte: 0x22,
      svgText: "<svg id='v1'/>",
      withRawRecording: true,
      withRender: true,
    });

    const rawBefore = fs.readFileSync(path.join(pkgDir, "voice-booth", "takes", "long-take-1", "raw.wav"));
    const renderBefore = fs.readFileSync(path.join(pkgDir, "renders", "long.mp4"));

    const deps: VersionStoreDeps = {
      rebuildSvgSources: noopRebuildSvg,
      storage: { headroomBytes: 0 },
    };

    const v1 = await saveFilmVersion(slug, { ...deps, name: "Warm voice, calm music", kind: "named" });
    assert.equal(v1.name, "Warm voice, calm music");
    assert.equal(v1.kind, "named");
    assert.equal(v1.hasShort, true);
    assert.ok(!fs.existsSync(path.join(pkgDir, "versions", v1.id, "files", "voice-booth", "takes")));
    assert.ok(!fs.existsSync(path.join(pkgDir, "versions", v1.id, "files", "renders")));

    // Mutate BOTH wide film and Short, plus record a new own-voice line and archive a generated picture take
    const current = readStoredFilm(slug)!;
    const v2Film: Film = {
      ...current.film,
      title: "How Coffee Wakes You Up (New Ending)",
      shots: [
        current.film.shots[0],
        { id: "s2", ch: "Coffee", dur: 7, stage: "frame", look: "n2", move: "cut", drift: false, zoom: 1, scriptText: "Brew smart and sleep deep.", blocks: [{ c: "TextReveal", text: "New Ending", size: "headline" }] },
      ],
    };
    writeFilm(slug, v2Film, { owner: true, baseRev: current.rev });
    fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), makeFakeWav(120 * 1024, 0x33));
    fs.writeFileSync(path.join(pkgDir, "visuals", "mug.svg"), "<svg id='v2'/>");
    fs.writeFileSync(path.join(pkgDir, "script.md"), "Coffee blocks sleep pressure.\n\nBrew smart and sleep deep.\n");
    fs.writeFileSync(
      path.join(pkgDir, "voice-booth", "own-voice.json"),
      JSON.stringify({
        lines: [
          { text: "Coffee blocks sleep pressure.", takeId: "long-take-1", from: 0, to: 100 },
          { text: "Brew smart and sleep deep.", takeId: "long-take-2", from: 0, to: 200 },
        ],
      }),
    );

    const reelV2: Film = {
      ...reelV1,
      title: "Coffee Short V2",
      shots: [{ id: "r1", ch: "Coffee", dur: 9, stage: "frame", look: "n1", move: "cut", drift: false, zoom: 1, scriptText: "Updated short.", blocks: [{ c: "TextReveal", text: "New Hook", size: "headline" }] }],
    };
    writeReelFilm(slug, reelV2);
    fs.writeFileSync(path.join(pkgDir, "reel", "voiceover.wav"), makeFakeWav(96 * 1024, 0x44));

    // Read-only preview of v1 must NOT modify live files
    const preview = buildVersionPreview(slug, v1.id, deps);
    assert.equal(preview.film.title, "How Coffee Wakes You Up");
    assert.ok(preview.film.voiceover?.src.includes(`/versions/`));
    assert.equal(preview.reelFilm?.title, "Coffee Short V1");
    assert.equal(readStoredFilm(slug)!.film.title, "How Coffee Wakes You Up (New Ending)");

    // Go back to v1 -> auto-saves current state as safety checkpoint so Undo works
    const receipt = await restoreFilmVersion(slug, v1.id, deps);
    assert.equal(receipt.film.title, "How Coffee Wakes You Up");
    assert.equal(readStoredFilm(slug)!.film.title, "How Coffee Wakes You Up");
    assert.equal(readStoredReel(slug)!.film.title, "Coffee Short V1");
    assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='v1'/>");
    assert.equal(fs.readFileSync(path.join(pkgDir, "voiceover.wav"))[20], 0x11);
    assert.equal(fs.readFileSync(path.join(pkgDir, "reel", "voiceover.wav"))[20], 0x22);
    assert.equal(receipt.safetyVersion.kind, "auto");
    assert.ok(receipt.undoVersionId === receipt.safetyVersion.id);

    // Newer recorded line in own-voice.json was preserved (merged, not wiped!)
    const ownVoiceAfter = JSON.parse(fs.readFileSync(path.join(pkgDir, "voice-booth", "own-voice.json"), "utf8")) as { lines: Array<{ text: string }> };
    assert.ok(ownVoiceAfter.lines.some((l) => l.text === "Brew smart and sleep deep."));

    // Raw recordings and renders are byte-for-byte untouched
    assert.deepEqual(fs.readFileSync(path.join(pkgDir, "voice-booth", "takes", "long-take-1", "raw.wav")), rawBefore);
    assert.deepEqual(fs.readFileSync(path.join(pkgDir, "renders", "long.mp4")), renderBefore);

    // Undo the restore by restoring the safety checkpoint -> brings back V2 (Full + Short)
    const undone = await restoreFilmVersion(slug, receipt.undoVersionId, { ...deps, baseRev: receipt.rev });
    assert.equal(undone.film.title, "How Coffee Wakes You Up (New Ending)");
    assert.equal(readStoredReel(slug)!.film.title, "Coffee Short V2");
    assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='v2'/>");
  });

  it("saves and restores a Short-only film cleanly", async () => {
    const slug = "short-only-coffee";
    const shortFilm = makeFixtureFilm(slug, {
      title: "Short Only V1",
      production: { tempo: "free", formats: ["reel"] },
    });
    const reelV1 = makeFixtureFilm(slug, {
      title: "Short Only Reel V1",
      voiceover: { src: `videos/${slug}/reel/voiceover.wav`, durationSec: 9, volume: 1, speed: 1, voice: "Maya" },
      shots: [{ id: "r1", ch: "Coffee", dur: 9, stage: "frame", look: "n1", move: "cut", drift: false, zoom: 1, scriptText: "Short only line.", blocks: [{ c: "TextReveal", text: "Short V1", size: "headline" }] }],
    });
    const pkgDir = writePackageFixture(tmpRoot, slug, { film: shortFilm, reelFilm: reelV1, reelWavByte: 0x2a });
    const deps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };

    const v1 = await saveFilmVersion(slug, { ...deps, name: "Short cut 1", kind: "named" });
    assert.equal(v1.hasShort, true);

    const reelV2: Film = { ...reelV1, title: "Short Only Reel V2" };
    writeReelFilm(slug, reelV2);
    fs.writeFileSync(path.join(pkgDir, "reel", "voiceover.wav"), makeFakeWav(96 * 1024, 0x7b));

    const restored = await restoreFilmVersion(slug, v1.id, deps);
    assert.equal(restored.reelFilm?.title, "Short Only Reel V1");
    assert.equal(readStoredReel(slug)!.film.title, "Short Only Reel V1");
    assert.equal(fs.readFileSync(path.join(pkgDir, "reel", "voiceover.wav"))[20], 0x2a);
  });

  it("recovers cleanly after a restore is interrupted halfway and survives restart", async () => {
    const slug = "crash-recovery-film";
    const reelV1 = makeFixtureFilm(slug, {
      title: "Short V1",
      voiceover: { src: `videos/${slug}/reel/voiceover.wav`, durationSec: 9, volume: 1, speed: 1 },
      shots: [{ id: "r1", ch: "Coffee", dur: 9, stage: "frame", look: "n1", move: "cut", drift: false, zoom: 1, scriptText: "Short v1", blocks: [{ c: "TextReveal", text: "Short v1", size: "headline" }] }],
    });
    const pkgDir = writePackageFixture(tmpRoot, slug, { reelFilm: reelV1, wavByte: 0x10, svgText: "<svg id='old'/>" });
    const deps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };

    const v1 = await saveFilmVersion(slug, { ...deps, name: "Old cut", kind: "named" });

    // Move film to V2
    const cur = readStoredFilm(slug)!;
    writeFilm(slug, { ...cur.film, title: "Current Healthy Film" }, { owner: true, baseRev: cur.rev });
    fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), makeFakeWav(120 * 1024, 0x77));
    fs.writeFileSync(path.join(pkgDir, "visuals", "mug.svg"), "<svg id='healthy'/>");

    // Simulate a hard crash (SIGKILL) halfway through restoring v1 (after companion files were overwritten, before film.json swap)
    await assert.rejects(
      () =>
        restoreFilmVersion(slug, v1.id, {
          ...deps,
          simulateCrashWithoutRollback: true,
          onHalfwayBeforeSwap: () => {
            throw new Error("Simulated SIGKILL halfway through restore");
          },
        }),
      /Simulated SIGKILL/,
    );

    // Confirm files were indeed halfway mutated and journal exists on disk
    assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='old'/>");
    assert.equal(readStoredFilm(slug)!.film.title, "Current Healthy Film");
    assert.ok(fs.existsSync(path.join(pkgDir, "versions", ".restore-journal.json")));

    // Simulate Studio restart: listFilmVersions triggers automatic recovery back to the pre-restore safety checkpoint
    const afterRestart = listFilmVersions(slug, deps);
    assert.ok(afterRestart.recoveredNotice && afterRestart.recoveredNotice.includes("interrupted"));
    assert.ok(!fs.existsSync(path.join(pkgDir, "versions", ".restore-journal.json")));

    // Every file is back to 100% consistent pre-restore state!
    assert.equal(readStoredFilm(slug)!.film.title, "Current Healthy Film");
    assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='healthy'/>");
    assert.equal(fs.readFileSync(path.join(pkgDir, "voiceover.wav"))[20], 0x77);
    assert.equal(recoverInterruptedRestore(slug, deps), null);
  });

  it("handles older-format films (legacy blocks, no reel, no unedited-film, no thumb) cleanly", async () => {
    const slug = "older-format-film";
    const pkgDir = path.join(tmpRoot, slug);
    fs.mkdirSync(pkgDir, { recursive: true });
    // Legacy film with old block fields & no reel/ or design/ folders
    const legacyFilm = {
      id: slug,
      title: "Older Format Film",
      fps: 30,
      accent: "#a63d2f",
      shots: [
        { id: "s1", dur: 5, title: "Old scene", legacyUnusedBlock: { obsolete: true } },
      ],
    };
    fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify(legacyFilm, null, 2));

    const deps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };
    const saved = await saveFilmVersion(slug, { ...deps, name: "Legacy save", kind: "named" });
    assert.equal(saved.hasShort, false);
    assert.equal(saved.hasThumb, false);

    // Edit title, then preview & restore older format
    fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify({ ...legacyFilm, title: "Changed Title" }, null, 2));
    const preview = buildVersionPreview(slug, saved.id, deps);
    assert.equal(preview.film.title, "Older Format Film");

    const restored = await restoreFilmVersion(slug, saved.id, deps);
    assert.equal(restored.film.title, "Older Format Film");
    assert.equal(readStoredFilm(slug)!.film.title, "Older Format Film");
  });

  it("keeps the newest 15 automatic versions and keeps all named versions forever", async () => {
    const slug = "retention-film";
    const pkgDir = writePackageFixture(tmpRoot, slug);
    const deps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };

    // Create 2 named versions first
    const named1 = await saveFilmVersion(slug, { ...deps, name: "Named 1", kind: "named" });
    fs.writeFileSync(path.join(pkgDir, "script.md"), "Line 2\n");
    const named2 = await saveFilmVersion(slug, { ...deps, name: "Named 2", kind: "named" });

    // Create 18 distinct automatic checkpoints
    for (let i = 1; i <= 18; i++) {
      fs.writeFileSync(path.join(pkgDir, "script.md"), `Auto change ${i}\n`);
      await saveFilmVersion(slug, { ...deps, name: `Auto ${i}`, kind: "auto", reason: `Step ${i}` });
    }

    const listed = listFilmVersions(slug, deps);
    const autos = listed.versions.filter((v) => v.kind === "auto");
    const named = listed.versions.filter((v) => v.kind === "named");

    assert.equal(autos.length, MAX_AUTO_VERSIONS);
    assert.equal(named.length, 2);
    assert.ok(named.some((v) => v.id === named1.id));
    assert.ok(named.some((v) => v.id === named2.id));

    // Renaming an auto version promotes it to named (kept forever)
    const promoted = renameFilmVersion(slug, autos[0].id, "Keep this one", deps);
    assert.equal(promoted.kind, "named");
    assert.equal(promoted.name, "Keep this one");
  });

  it("uses CoW clones when supported and deduplicates into blobs/ on Linux ext4 (ENOTSUP) with accurate real space and GC", async () => {
    const slug = "linux-dedup-film";
    const pkgDir = writePackageFixture(tmpRoot, slug, { wavByte: 0x55 });

    const enotsupClone = () => {
      const err = new Error("Operation not supported") as NodeJS.ErrnoException;
      err.code = "ENOTSUP";
      throw err;
    };
    const linuxDeps: VersionStoreDeps = {
      rebuildSvgSources: noopRebuildSvg,
      storage: { cloneFileForce: enotsupClone, headroomBytes: 0 },
    };

    const v1 = await saveFilmVersion(slug, { ...linuxDeps, name: "First", kind: "named" });
    // Change only script.md; 120 KB voiceover.wav stays identical
    fs.writeFileSync(path.join(pkgDir, "script.md"), "Updated script only.\n");
    const v2 = await saveFilmVersion(slug, { ...linuxDeps, name: "Second", kind: "named" });

    const blobsDir = path.join(pkgDir, "versions", "blobs");
    assert.ok(fs.existsSync(blobsDir));
    const blobs = fs.readdirSync(blobsDir);
    assert.equal(blobs.length, 1, "Unchanged 120 KB WAV should be stored only once in blobs/");

    const listed = listFilmVersions(slug, linuxDeps);
    assert.equal(listed.disk.storageMode, "blobs");
    assert.ok(listed.disk.totalRealBytes < listed.disk.totalLogicalBytes, "Real bytes must be smaller than logical sum");
    assert.ok(listed.disk.totalRealBytes < 160 * 1024, `Expected ~125 KB real bytes, got ${listed.disk.totalRealBytes}`);

    // Deleting v1 keeps the shared blob because v2 still references it
    deleteFilmVersion(slug, v1.id, linuxDeps);
    assert.equal(fs.readdirSync(blobsDir).length, 1);

    // Deleting v2 garbage-collects the now-unreferenced blob
    deleteFilmVersion(slug, v2.id, linuxDeps);
    assert.equal(fs.readdirSync(blobsDir).length, 0);
  });

  it("refuses cleanly when the disk is nearly full without touching the live film or leaving temp folders", async () => {
    const slug = "disk-full-film";
    const pkgDir = writePackageFixture(tmpRoot, slug);
    const lowDiskDeps: VersionStoreDeps = {
      rebuildSvgSources: noopRebuildSvg,
      storage: { freeBytesOf: () => 50 * 1024 * 1024, headroomBytes: 256 * 1024 * 1024 },
    };

    await assert.rejects(
      () => saveFilmVersion(slug, { ...lowDiskDeps, name: "Too full", kind: "named" }),
      (err: unknown) => err instanceof FilmVersionError && err.code === "disk_full" && err.status === 507,
    );

    // Save one version while space is available, then try to restore when disk is full
    const okDeps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };
    const v1 = await saveFilmVersion(slug, { ...okDeps, name: "Safe cut", kind: "named" });
    const cur = readStoredFilm(slug)!;
    writeFilm(slug, { ...cur.film, title: "Live Must Stay" }, { owner: true, baseRev: cur.rev });

    await assert.rejects(
      () => restoreFilmVersion(slug, v1.id, lowDiskDeps),
      (err: unknown) => err instanceof FilmVersionError && err.code === "disk_full" && err.status === 507,
    );
    assert.equal(readStoredFilm(slug)!.film.title, "Live Must Stay");
    const leftovers = fs.readdirSync(path.join(pkgDir, "versions")).filter((name) => name.startsWith(".tmp-"));
    assert.equal(leftovers.length, 0);
  });

  it("blocks restoring while busy (export, recording, team), preserves generated picture takes on restore, and broadcasts SSE events", async () => {
    const slug = "busy-and-sse-film";
    const pkgDir = writePackageFixture(tmpRoot, slug);

    // Add a generated picture take in v1, then replace it in v2
    const genDir = path.join(pkgDir, "visuals", "generated");
    fs.mkdirSync(genDir, { recursive: true });
    const fp = "a".repeat(32);
    const pngV1 = Buffer.from("fake-png-v1");
    const pngV2 = Buffer.from("fake-png-v2-newer");
    fs.writeFileSync(path.join(genDir, `${fp}.png`), pngV1);
    fs.writeFileSync(path.join(genDir, `${fp}.json`), JSON.stringify({ schema: "aideos.picture/1", fingerprint: fp, sha256: sha256Hex(pngV1) }));

    const events: VersionsChangeEvent[] = [];
    const unsub = traceBus.onVersionsChange((ev) => {
      if (ev.filmId === slug) events.push(ev);
    });

    try {
      const deps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };
      const v1 = await saveFilmVersion(slug, { ...deps, name: "With picture v1", kind: "named" });

      // Auto-checkpoint deduplicates unchanged state
      const autoSame = autoCheckpointFilm(slug, "Before rebuild", { headroomBytes: 0 });
      assert.equal(autoSame?.id, v1.id);

      // Replace generated picture with newer image
      fs.writeFileSync(path.join(genDir, `${fp}.png`), pngV2);
      fs.writeFileSync(path.join(genDir, `${fp}.json`), JSON.stringify({ schema: "aideos.picture/1", fingerprint: fp, sha256: sha256Hex(pngV2) }));

      // Busy guard blocks restore with plain sentence
      await assert.rejects(
        () =>
          restoreFilmVersion(slug, v1.id, {
            ...deps,
            busyReason: (_s, action) => (action === "restore" ? "This film is being exported right now." : null),
          }),
        (err: unknown) => err instanceof FilmVersionError && err.code === "busy" && err.status === 409,
      );

      // Restore when idle -> picture v1 comes back AND newer pngV2 is archived (never deleted!)
      await restoreFilmVersion(slug, v1.id, deps);
      assert.deepEqual(fs.readFileSync(path.join(genDir, `${fp}.png`)), pngV1);
      const archivedNewer = path.join(genDir, `${fp}.${sha256Hex(pngV2)}.png`);
      assert.ok(fs.existsSync(archivedNewer), "Newer generated picture take must be archived, never deleted");

      assert.ok(events.some((e) => e.action === "saved"));
      assert.ok(events.some((e) => e.action === "restored"));
    } finally {
      unsub();
    }
  });

  it("rolls back immediately in the same call when restore fails mid-way (ENOSPC, unreadable file, concurrent film.json change)", async () => {
    const slug = "immediate-rollback-film";
    const pkgDir = writePackageFixture(tmpRoot, slug, { wavByte: 0x11, svgText: "<svg id='v1'/>" });
    const baseDeps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };
    const v1 = await saveFilmVersion(slug, { ...baseDeps, name: "V1", kind: "named" });

    // Advance live film to V2
    const cur = readStoredFilm(slug)!;
    writeFilm(slug, { ...cur.film, title: "Live V2" }, { owner: true, baseRev: cur.rev });
    fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), makeFakeWav(120 * 1024, 0x22));
    fs.writeFileSync(path.join(pkgDir, "visuals", "mug.svg"), "<svg id='v2'/>");

    // 1a. Disk full (ENOSPC) halfway through copying files -> rolls back immediately & removes journal
    await assert.rejects(
      () =>
        restoreFilmVersion(slug, v1.id, {
          ...baseDeps,
          storage: {
            headroomBytes: 0,
            copyOutFile: (src, tmp, rel) => {
              if (rel === "visuals/mug.svg") {
                const err = new Error("No space left on device") as NodeJS.ErrnoException;
                err.code = "ENOSPC";
                throw err;
              }
              fs.copyFileSync(src, tmp);
            },
          },
        }),
      (err: unknown) => err instanceof FilmVersionError && err.code === "disk_full" && err.status === 507,
    );
    assert.equal(fs.readFileSync(path.join(pkgDir, "voiceover.wav"))[20], 0x22, "voiceover.wav rolled back immediately");
    assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='v2'/>");
    assert.equal(readStoredFilm(slug)!.film.title, "Live V2");
    assert.ok(!fs.existsSync(path.join(pkgDir, "versions", ".restore-journal.json")), "journal removed after clean rollback");

    // 1b. Unreadable file (EACCES) halfway through restore -> rolls back immediately & removes journal
    await assert.rejects(
      () =>
        restoreFilmVersion(slug, v1.id, {
          ...baseDeps,
          storage: {
            headroomBytes: 0,
            copyOutFile: (src, tmp, rel) => {
              if (rel === "visuals/mug.svg") {
                const err = new Error("Permission denied") as NodeJS.ErrnoException;
                err.code = "EACCES";
                throw err;
              }
              fs.copyFileSync(src, tmp);
            },
          },
        }),
      (err: unknown) => err instanceof FilmVersionError && err.code === "corrupt" && err.status === 409,
    );
    assert.equal(fs.readFileSync(path.join(pkgDir, "voiceover.wav"))[20], 0x22, "voiceover.wav rolled back after EACCES");
    assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='v2'/>");
    assert.ok(!fs.existsSync(path.join(pkgDir, "versions", ".restore-journal.json")));

    // 1c. Concurrent edit changes film.json after companion files were replaced -> restoreFilmFile throws StaleFilmError -> companion files rolled back & concurrent film.json preserved
    await assert.rejects(
      () =>
        restoreFilmVersion(slug, v1.id, {
          ...baseDeps,
          onHalfwayBeforeSwap: () => {
            const latest = readStoredFilm(slug)!;
            writeFilm(slug, { ...latest.film, title: "Concurrent Edit Kept" }, { owner: true, baseRev: latest.rev });
          },
        }),
      (err: unknown) => err instanceof FilmVersionError && err.code === "conflict" && err.status === 409,
    );
    assert.equal(fs.readFileSync(path.join(pkgDir, "voiceover.wav"))[20], 0x22, "companion WAV rolled back to match live film");
    assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='v2'/>");
    assert.equal(readStoredFilm(slug)!.film.title, "Concurrent Edit Kept", "concurrent film.json edit was never overwritten");
    assert.ok(!fs.existsSync(path.join(pkgDir, "versions", ".restore-journal.json")));
  });

  it("preserves edits made between a crash and recovery as a protected automatic version", async () => {
    const slug = "recovery-keeps-edits";
    const pkgDir = writePackageFixture(tmpRoot, slug, { wavByte: 0x10, svgText: "<svg id='v1'/>" });
    const deps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };
    const v1 = await saveFilmVersion(slug, { ...deps, name: "Old V1", kind: "named" });

    // Create 15 automatic versions so the retention cap is full before recovery
    for (let i = 1; i <= MAX_AUTO_VERSIONS; i++) {
      fs.writeFileSync(path.join(pkgDir, "script.md"), `Auto line ${i}\n`);
      await saveFilmVersion(slug, { ...deps, name: `Auto ${i}`, kind: "auto" });
    }

    const cur = readStoredFilm(slug)!;
    writeFilm(slug, { ...cur.film, title: "Before Crash" }, { owner: true, baseRev: cur.rev });
    fs.writeFileSync(path.join(pkgDir, "visuals", "mug.svg"), "<svg id='before-crash'/>");

    // Simulate hard crash halfway through restore
    await assert.rejects(
      () =>
        restoreFilmVersion(slug, v1.id, {
          ...deps,
          simulateCrashWithoutRollback: true,
          onHalfwayBeforeSwap: () => {
            throw new Error("Simulated power loss");
          },
        }),
      /Simulated power loss/,
    );

    // While Studio is closed, somebody edits the film by hand (differs from both safety and target!)
    const crashedLive = readStoredFilm(slug)!;
    writeFilm(slug, { ...crashedLive.film, title: "Hand Edit While Closed" }, { owner: true, baseRev: crashedLive.rev });

    // On restart, recovery saves the hand edit as a protected auto version AND rolls live back cleanly
    const listed = listFilmVersions(slug, deps);
    assert.ok(listed.recoveredNotice && listed.recoveredNotice.includes("saved the changes made while closed"));
    const savedRecovery = listed.versions.find((v) => v.name.includes("edited while closed"));
    assert.ok(savedRecovery, "Hand edit made between crash and recovery was kept as a saved version");

    // And the owner can still preview or go back to their hand edit!
    const previewOfHandEdit = buildVersionPreview(slug, savedRecovery!.id, deps);
    assert.equal(previewOfHandEdit.film.title, "Hand Edit While Closed");
    assert.equal(readStoredFilm(slug)!.film.title, "Before Crash");
    assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='before-crash'/>");
  });

  it("refuses a damaged saved version with one flipped byte before touching the live film (both clone and shared blob storage)", async () => {
    const cases: Array<{ label: string; forceBlob: boolean }> = [
      { label: "native", forceBlob: false },
      { label: "shared-blob", forceBlob: true },
    ];

    for (const c of cases) {
      const slug = `damaged-version-${c.label}`;
      const pkgDir = writePackageFixture(tmpRoot, slug, { wavByte: 0x11, svgText: "<svg id='v1'/>" });
      const deps: VersionStoreDeps = {
        rebuildSvgSources: noopRebuildSvg,
        storage: {
          headroomBytes: 0,
          ...(c.forceBlob
            ? {
                cloneFileForce: () => {
                  const err = new Error("Operation not supported") as NodeJS.ErrnoException;
                  err.code = "ENOTSUP";
                  throw err;
                },
              }
            : {}),
        },
      };
      const v1 = await saveFilmVersion(slug, { ...deps, name: "Clean V1", kind: "named" });

      // Move live film to V2 (with different WAV so the blob/clone belongs only to v1)
      const cur = readStoredFilm(slug)!;
      writeFilm(slug, { ...cur.film, title: "Untouched Live V2" }, { owner: true, baseRev: cur.rev });
      fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), makeFakeWav(120 * 1024, 0x99));
      fs.writeFileSync(path.join(pkgDir, "visuals", "mug.svg"), "<svg id='live-v2'/>");
      const countBefore = listFilmVersions(slug, deps).versions.length;

      // Resolve stored voiceover.wav path via meta.json (works for both files/ clones and versions/blobs/ dedup blobs)
      const versionDir = path.join(pkgDir, "versions", v1.id);
      const blobsDir = path.join(pkgDir, "versions", BLOBS_DIR_NAME);
      const meta = JSON.parse(fs.readFileSync(path.join(versionDir, "meta.json"), "utf8")) as { files: StoredVersionFile[] };
      const wavEntry = meta.files.find((f) => f.rel === "voiceover.wav");
      assert.ok(wavEntry, `[${c.label}] voiceover.wav entry must exist in meta.json`);
      if (c.forceBlob) assert.equal(wavEntry!.storage, "blob", "forced ENOTSUP case must store voiceover.wav as a shared blob");

      const storedWav = resolveStoredVersionFilePath(versionDir, blobsDir, wavEntry!);
      try {
        fs.chmodSync(storedWav, 0o644);
      } catch {
        // Ignore on filesystems without POSIX chmod.
      }
      const bytes = fs.readFileSync(storedWav);
      bytes[500] ^= 0x01;
      fs.writeFileSync(storedWav, bytes);

      await assert.rejects(
        () => restoreFilmVersion(slug, v1.id, deps),
        (err: unknown) =>
          err instanceof FilmVersionError &&
          err.code === "corrupt" &&
          err.status === 409 &&
          err.message.includes("damaged") &&
          err.message.includes("voiceover.wav"),
      );

      // Zero bytes of the live film changed and no spurious safety checkpoint or journal was written
      assert.equal(readStoredFilm(slug)!.film.title, "Untouched Live V2");
      assert.equal(fs.readFileSync(path.join(pkgDir, "voiceover.wav"))[20], 0x99);
      assert.equal(fs.readFileSync(path.join(pkgDir, "visuals", "mug.svg"), "utf8"), "<svg id='live-v2'/>");
      assert.equal(listFilmVersions(slug, deps).versions.length, countBefore);
      assert.ok(!fs.existsSync(path.join(pkgDir, "versions", ".restore-journal.json")));
    }
  });

  it("gives automatic safety versions flat names without nesting across repeated restores and undo", async () => {
    const slug = "flat-auto-names";
    writePackageFixture(tmpRoot, slug, { wavByte: 0x10, svgText: "<svg id='v1'/>" });
    const deps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };
    const v1 = await saveFilmVersion(slug, { ...deps, name: "First cut", kind: "named" });

    const r1 = await restoreFilmVersion(slug, v1.id, deps);
    assert.match(r1.safetyVersion.name, /^Before going back, \d{2}:\d{2}$/);

    const r2 = await restoreFilmVersion(slug, r1.safetyVersion.id, { ...deps, isUndo: true });
    assert.match(r2.safetyVersion.name, /^Before undo, \d{2}:\d{2}$/);

    const r3 = await restoreFilmVersion(slug, r2.safetyVersion.id, deps);
    assert.match(r3.safetyVersion.name, /^Before going back, \d{2}:\d{2}$/);
    assert.ok(!r3.safetyVersion.name.includes('"'), "automatic safety version names must never nest quotes");
  });

  it("reports a plain warning naming a good version and keeps listing without deleting anything when recovery safety copy is missing or damaged", async () => {
    const modes: Array<"missing" | "damaged"> = ["missing", "damaged"];
    for (const mode of modes) {
      const slug = `broken-safety-${mode}`;
      const pkgDir = writePackageFixture(tmpRoot, slug, { wavByte: 0x11, svgText: "<svg id='v1'/>" });
      const deps: VersionStoreDeps = { rebuildSvgSources: noopRebuildSvg, storage: { headroomBytes: 0 } };
      const goodV1 = await saveFilmVersion(slug, { ...deps, name: "Good V1", kind: "named" });

      // Advance live film to V2 and simulate a crash halfway through restoring Good V1
      const cur = readStoredFilm(slug)!;
      writeFilm(slug, { ...cur.film, title: "Live V2" }, { owner: true, baseRev: cur.rev });
      fs.writeFileSync(path.join(pkgDir, "visuals", "mug.svg"), "<svg id='v2'/>");

      await assert.rejects(
        () =>
          restoreFilmVersion(slug, goodV1.id, {
            ...deps,
            simulateCrashWithoutRollback: true,
            onHalfwayBeforeSwap: () => {
              throw new Error("Simulated crash");
            },
          }),
        /Simulated crash/,
      );

      const journalPath = path.join(pkgDir, "versions", ".restore-journal.json");
      const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as { safetyVersionId: string };
      const safetyDir = path.join(pkgDir, "versions", journal.safetyVersionId);

      if (mode === "missing") {
        fs.rmSync(safetyDir, { recursive: true, force: true });
      } else {
        // Flip one byte in the safety copy's manifest so verifyVersionIntegrity fails
        const manifestPath = path.join(safetyDir, "full-manifest.json");
        const text = fs.readFileSync(manifestPath, "utf8");
        fs.writeFileSync(manifestPath, text + " ");
      }

      // listFilmVersions MUST NOT throw, MUST NOT delete the journal or any version, and MUST name the good version
      const listed = listFilmVersions(slug, deps);
      assert.ok(listed.recoveredNotice, `[${mode}] must return a plain recovery notice`);
      assert.ok(listed.recoveredNotice!.includes("half changed"), `[${mode}] notice must say the film may be half changed`);
      assert.ok(listed.recoveredNotice!.includes("Good V1"), `[${mode}] notice must name a working saved version`);
      assert.ok(fs.existsSync(journalPath), `[${mode}] journal must not be dropped silently`);
      assert.ok(listed.versions.some((v) => v.id === goodV1.id), `[${mode}] Good V1 must still be in the list`);
      if (mode === "damaged") {
        assert.ok(fs.existsSync(safetyDir), "damaged safety copy must not be deleted");
      }

      // Calling listFilmVersions a second time keeps working and keeps telling the owner until resolved
      const listedAgain = listFilmVersions(slug, deps);
      assert.ok(listedAgain.recoveredNotice && listedAgain.recoveredNotice.includes("Good V1"));

      // Owner picks the working saved version -> succeeds and clears the journal cleanly
      await restoreFilmVersion(slug, goodV1.id, deps);
      assert.ok(!fs.existsSync(journalPath), `[${mode}] journal cleared once a working version is restored`);
      assert.equal(readStoredFilm(slug)!.film.title, "How Coffee Wakes You Up");
    }
  });
});
