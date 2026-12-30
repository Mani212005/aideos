/**
 * File Description: Verify the raw-clip Paper Cut pipeline end to end: streamed video upload with rights + consent + 5 GiB disk guard, acoustic pause-only cuts, schema-valid Film with videoClips + voiceover + captions, immutable original bytes, reversible cut toggling, no-speech fallback, and Studio route guards.
 * Inputs and outputs: Synthesized test MP4 videos with known speech timings and fake free-disk stubs -> package, cutlist, film, toggle and route assertions.
 * Used by: bun scripts/bunTest.ts and CI.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { filmSchema, parseFilm } from "../../src/dl/schema";
import { ASSET_LIMITS, AssetRefusal } from "../assets/limits";
import { assetFiles } from "../assets/schema";
import { readRightsLog } from "../assets/rights";
import { encodeWav } from "../pcm";
import { execFileSyncBounded } from "../proc";
import { sha256File } from "../sha256";
import { handleRawClipRoute } from "../server/routes/rawClip";
import { RATE } from "../audio/voiceBooth/trimPlan";
import { readRawClipCutlist, startFilmFromRawClip, toggleRawClipCut } from "./rawClip";

// Creates a tiny synthetic talking MP4 (320x180 color bars + 48 kHz mono voiced phrases separated by pauses) using FFmpeg.
function makeSyntheticTalkingMp4(dir: string, name: string, options: { silent?: boolean } = {}): string {
  const wav = path.join(dir, `${name}.wav`);
  const mp4 = path.join(dir, `${name}.mp4`);
  const dur = 6;
  const samples = new Float32Array(dur * RATE);
  if (!options.silent) {
    const tone = (from: number, to: number, hz: number) => {
      for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) {
        samples[i] = 0.22 * Math.sin(2 * Math.PI * hz * i / RATE);
      }
    };
    // Phrase 1 (retake): 0.2..1.4s, pause 1.4..2.0s, Phrase 2 (kept): 2.0..4.2s, long pause 4.2..5.2s, Phrase 3: 5.2..5.8s
    tone(0.2, 1.4, 190);
    tone(2.0, 4.2, 210);
    tone(5.2, 5.8, 200);
  }
  fs.writeFileSync(wav, encodeWav(samples, RATE));
  execFileSyncBounded("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", `color=c=#3b5b7a:s=320x180:d=${dur}:r=24`,
    "-i", wav,
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "96k",
    "-shortest", mp4,
  ]);
  return mp4;
}

test("startFilmFromRawClip ingests video with own rights, creates reversible cutlist and valid Film, preserves original bytes, and toggles cuts without re-transcribing", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "raw-clip-e2e-"));
  const videosDir = path.join(tmp, "videos");
  const prevVideos = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  t.after(() => {
    if (prevVideos === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideos;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const mp4 = makeSyntheticTalkingMp4(tmp, "talking");
  const bytes = fs.readFileSync(mp4);
  const transcript = [
    { word: "We", start: 0.2, end: 0.6 },
    { word: "can", start: 0.6, end: 1.0 },
    { word: "start", start: 1.0, end: 1.4 },
    { word: "We", start: 2.0, end: 2.4 },
    { word: "can", start: 2.4, end: 2.8 },
    { word: "start", start: 2.8, end: 3.3 },
    { word: "cleanly.", start: 3.3, end: 4.2 },
    { word: "Done.", start: 5.2, end: 5.8 },
  ];

  const started = await startFilmFromRawClip(Readable.from([bytes]), {
    filename: "talking.mp4",
    title: "Talking Clip Demo",
    consentNote: "My own test recording.",
    declaredBytes: bytes.length,
    transcript,
    whisper: false,
    polish: false,
    freeBytes: () => 20 * 1024 * 1024 * 1024,
  });

  assert.equal(started.cutlist.noSpeech, false);
  assert.ok(started.cutlist.cuts.length >= 1, `expected at least 1 cut, got ${JSON.stringify(started.cutlist.cuts)}`);
  assert.ok(started.cutlist.cleanedDurationSec < started.cutlist.rawDurationSec);
  // Film validates strictly against filmSchema with videoClips, voiceover, and captions on.
  const parsedFilm = filmSchema.parse(started.film);
  assert.ok((parsedFilm.videoClips?.length ?? 0) >= 1);
  assert.equal(parsedFilm.captions, "bottom");
  assert.ok(parsedFilm.voiceover?.src.endsWith("/voiceover.wav"));

  // Original asset bytes and rights log are intact and own-declared.
  const pkgDir = path.join(videosDir, started.film.id);
  const files = assetFiles(started.cutlist.assetId, "mp4", "video");
  const originalPath = path.join(pkgDir, files.original);
  const hashBefore = sha256File(originalPath);
  const rights = readRightsLog(pkgDir);
  assert.equal(rights.broken, undefined);
  assert.equal(rights.entries.length, 1);
  assert.equal(rights.entries[0].class, "own");
  assert.ok(fs.existsSync(path.join(pkgDir, "captions.vtt")));
  assert.ok(fs.existsSync(path.join(pkgDir, "voiceover_words.json")));

  // Toggle the first cut ("Keep it") -> duration grows back, cut status flips to "kept", merged film passes strict parseFilm, original file untouched.
  const firstCut = started.cutlist.cuts.find((c) => c.status === "cut");
  assert.ok(firstCut, "expected an active cut to restore");
  const restored = await toggleRawClipCut(started.film.id, firstCut.id);
  assert.doesNotThrow(() => parseFilm(restored.film));
  assert.equal(restored.cutlist.cuts.find((c) => c.id === firstCut.id)?.status, "kept");
  assert.ok(restored.cutlist.cleanedDurationSec > started.cutlist.cleanedDurationSec);
  assert.equal(sha256File(originalPath), hashBefore);
  assert.equal(readRawClipCutlist(started.film.id)?.cuts.find((c) => c.id === firstCut.id)?.status, "kept");

  // Toggle it back ("Cut it") -> status returns to "cut" and still passes strict parseFilm.
  const recut = await toggleRawClipCut(started.film.id, firstCut.id);
  assert.doesNotThrow(() => parseFilm(recut.film));
  assert.equal(recut.cutlist.cuts.find((c) => c.id === firstCut.id)?.status, "cut");
});

test("startFilmFromRawClip handles silent/no-speech clips cleanly and refuses disk-full before creating a package", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "raw-clip-edges-"));
  const videosDir = path.join(tmp, "videos");
  const prevVideos = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  t.after(() => {
    if (prevVideos === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideos;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const silentMp4 = makeSyntheticTalkingMp4(tmp, "silent", { silent: true });
  const silentBytes = fs.readFileSync(silentMp4);

  // 1. Disk-full refusal before creating any film folder.
  await assert.rejects(
    () => startFilmFromRawClip(Readable.from([silentBytes]), {
      filename: "silent.mp4",
      declaredBytes: silentBytes.length,
      freeBytes: () => ASSET_LIMITS.diskReserveBytes - 1024,
    }),
    (err: unknown) => err instanceof AssetRefusal && err.code === "disk-full",
  );
  assert.deepEqual(fs.readdirSync(videosDir), []);

  // 2. No-speech silent clip creates valid film with noSpeech = true, captions = "off", 0 cuts.
  const noSpeechRes = await startFilmFromRawClip(Readable.from([silentBytes]), {
    filename: "broll.mp4",
    title: "Silent B-Roll",
    declaredBytes: silentBytes.length,
    whisper: false,
    polish: false,
    freeBytes: () => 20 * 1024 * 1024 * 1024,
  });
  assert.equal(noSpeechRes.cutlist.noSpeech, true);
  assert.equal(noSpeechRes.cutlist.cuts.length, 0);
  assert.equal(noSpeechRes.film.captions, "off");
  assert.equal(noSpeechRes.film.voiceover, undefined);
});

test("Studio /api/raw-clip routes refuse non-local GET and non-owner-click POST with 403", async () => {
  const call = (
    method: "GET" | "POST",
    url: string,
    headers: Record<string, string> = {},
    remoteAddress = "127.0.0.1",
  ) => new Promise<{ status: number; json: Record<string, unknown> }>((resolve) => {
    const req = Object.assign(Readable.from([]), {
      method,
      url,
      headers,
      socket: { remoteAddress },
    }) as unknown as IncomingMessage;
    const res = {} as ServerResponse;
    const handled = handleRawClipRoute(req, res, url, {
      sendJson: (_r, status, body) => resolve({ status, json: body as Record<string, unknown> }),
      serveFile: () => {},
    });
    assert.equal(handled, true);
  });

  const remoteGet = await call("GET", "/api/raw-clip/demo", { host: "studio.example.com", "x-forwarded-host": "studio.example.com" }, "203.0.113.10");
  assert.equal(remoteGet.status, 403);

  const agentStart = await call("POST", "/api/raw-clip/start?filename=clip.mp4", { host: "127.0.0.1:4179" });
  assert.equal(agentStart.status, 403);

  const agentToggle = await call("POST", "/api/raw-clip/demo/toggle", { host: "127.0.0.1:4179" });
  assert.equal(agentToggle.status, 403);
});
