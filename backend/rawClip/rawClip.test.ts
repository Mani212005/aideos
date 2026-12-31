/**
 * File Description: Verify the raw-clip Paper Cut pipeline end to end: streamed video upload with rights + consent + clip-sized disk guard, acoustic pause-only cuts, schema-valid Film with videoClips + voiceover + captions, immutable original bytes, reversible cut toggling, no-speech fallback, and Studio route guards.
 * Inputs and outputs: Synthesized test MP4 videos with known speech timings and fake free-disk stubs -> package, cutlist, film, toggle and route assertions.
 * Used by: bun scripts/bunTest.ts and CI.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { filmSchema, parseFilm } from "../../src/dl/schema";
import { ASSET_LIMITS, AssetRefusal } from "../assets/limits";
import { assetFiles } from "../assets/schema";
import { readRightsLog } from "../assets/rights";
import { listFilmVersions, restoreFilmVersion, saveFilmVersion } from "../filmVersions/store";
import { encodeWav } from "../pcm";
import { execFileSyncBounded } from "../proc";
import { sha256File } from "../sha256";
import { handleRawClipRoute } from "../server/routes/rawClip";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { jobPrompt } from "../team/jobPrompt";
import { shortCutReason } from "./cutlist";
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
  const prompt = jobPrompt(started.film.id, { id: "test", job: "pictures", seat: { agent: "codex" }, state: "working", what: "Add a diagram" });
  assert.match(prompt, /over or beside/);
  assert.match(prompt, /Never replace.*unless the owner asks/);
  const hashBefore = sha256File(originalPath);
  const rights = readRightsLog(pkgDir);
  assert.equal(rights.problem, null);
  assert.equal(rights.entries.length, 1);
  assert.equal(rights.entries[0].class, "own");
  assert.ok(fs.existsSync(path.join(pkgDir, "captions.vtt")));
  assert.ok(fs.existsSync(path.join(pkgDir, "voiceover_words.json")));

  // Toggle the first cut ("Keep it") -> duration grows back, cut status flips to "kept", merged film passes strict parseFilm, original file untouched.
  const firstCut = started.cutlist.cuts.find((c) => c.status === "cut");
  assert.ok(firstCut, "expected an active cut to restore");
  const stored = readStoredFilm(started.film.id)!;
  const designed = writeFilm(started.film.id, {
    ...stored.film,
    design: { source: "agent" },
    shots: stored.film.shots.map((shot, i) => ({ ...shot, id: `drawn-${i}`, zoom: 1.2 })),
    videoClips: [...stored.film.videoClips!, { ...stored.film.videoClips![0], id: "inset", src: "videos/test/inset.mp4" }],
  }, { baseRev: stored.rev, owner: true });
  const designedRev = readStoredFilm(started.film.id)!.rev;
  const toggle = (rev: string) => toggleRawClipCut(started.film.id, firstCut.id, rev, () => null);
  await assert.rejects(toggleRawClipCut(started.film.id, firstCut.id, designedRev, () => "Recording"), /Recording/);
  const race = await Promise.allSettled([toggle(designedRev), toggle(designedRev)]);
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  const winner = race.find(r => r.status === "fulfilled");
  if (!winner) throw new Error(String(race[0].status === "rejected" && race[0].reason));
  const restored = winner.value;
  assert.deepEqual(restored.film.shots.map(s => s.id), designed.shots.map(s => s.id));
  assert.ok(restored.film.videoClips?.some(c => c.id === "inset"));
  assert.equal(readStoredFilm(started.film.id)?.film.voiceover?.durationSec, restored.cutlist.cleanedDurationSec);
  assert.ok(parsedFilm.shots.reduce((n,s) => n+s.dur, 0) < 6);
  assert.doesNotThrow(() => parseFilm(restored.film));
  assert.equal(restored.cutlist.cuts.find((c) => c.id === firstCut.id)?.status, "kept");
  assert.ok(restored.cutlist.cleanedDurationSec > started.cutlist.cleanedDurationSec);
  assert.equal(sha256File(originalPath), hashBefore);
  assert.equal(readRawClipCutlist(started.film.id)?.cuts.find((c) => c.id === firstCut.id)?.status, "kept");

  const slug = started.film.id;
  const deps = { rebuildSvgSources: () => {}, storage: { headroomBytes: 0 } };
  const master = path.join(pkgDir, "raw-clip/master.wav");
  const keptHash = sha256File(master);
  const saved = await saveFilmVersion(slug, { ...deps, name: "Keep the pause", kind: "named" });
  const entries = JSON.parse(fs.readFileSync(path.join(pkgDir, "versions", saved.id, "meta.json"), "utf8")).files;
  assert.ok(!entries.some(({ rel }: { rel: string }) => rel === files.original || rel === "raw-clip/raw.wav"));

  // Toggle it back ("Cut it") -> status returns to "cut" and still passes strict parseFilm.
  const recut = await toggle(readStoredFilm(started.film.id)!.rev);
  assert.doesNotThrow(() => parseFilm(recut.film));
  assert.notEqual(sha256File(master), keptHash);
  assert.deepEqual(listFilmVersions(slug, deps).versions.map(v => v.id), [saved.id]);
  await restoreFilmVersion(slug, saved.id, deps);
  assert.equal(readStoredFilm(slug)?.film.voiceover?.durationSec, restored.cutlist.cleanedDurationSec);
  assert.deepEqual(readRawClipCutlist(slug), restored.cutlist);
  assert.equal(sha256File(master), keptHash);
  assert.equal(sha256File(originalPath), hashBefore);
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
      freeBytes: () => ASSET_LIMITS.diskReserveBytes + 2 * silentBytes.length,
    }),
    (err: unknown) => err instanceof AssetRefusal && err.code === "disk-full" && /Free at least/.test(err.message),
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


test("another Studio request answers during a running cleanup and Cancel leaves no film", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "raw-clip-http-"));
  const previous = process.env.AIDEOS_VIDEOS_DIR;
  const root = path.join(tmp, "films");
  process.env.AIDEOS_VIDEOS_DIR = root;
  const server = createServer((req, res) => {
    handleRawClipRoute(req, res, req.url!, {
      transcript: [{ word: "Ready.", start: 0.2, end: 1.4 }],
      sendJson: (response, status, body) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
      },
      serveFile: () => assert.fail("unexpected audio request"),
    });
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
    if (previous === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = previous;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const bytes = fs.readFileSync(makeSyntheticTalkingMp4(tmp, "running"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const headers = { origin, "sec-fetch-site": "same-origin" };
  const start = () => {
    const id = crypto.randomUUID();
    const tab = new AbortController();
    const status = `${origin}/api/raw-clip/jobs/${id}`;
    const upload = fetch(`${origin}/api/raw-clip/start?filename=running.mp4&job=${id}`, {
      method: "POST", headers, body: bytes, signal: tab.signal,
    });
    return { status, upload, tab };
  };
  const waitFor = async (url: string, wanted: "repeats" | "ready") => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const response = await fetch(url);
      const state = await response.json() as { step?: string; error?: string; film?: { id: string } };
      if (response.ok && state.error) throw new Error(state.error);
      if (state.film) {
        assert.equal(wanted, "ready", "Studio must answer while the worker is still finding repeats");
        return state.film.id;
      }
      if (state.step === wanted) return state.step;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("No response at step " + wanted);
  };
  const first = start();
  await waitFor(first.status, "repeats");
  const cancel = await fetch(first.status, { method: "DELETE", headers });
  assert.equal((await cancel.json() as { step: string }).step, "cancelled");
  assert.equal((await first.upload).ok, false);
  assert.deepEqual(fs.readdirSync(root), []);

  const second = start();
  await waitFor(second.status, "repeats");
  second.tab.abort();
  await assert.rejects(second.upload, { name: "AbortError" });
  const filmId = await waitFor(second.status, "ready");
  assert.equal(readRawClipCutlist(filmId)?.filmId, filmId);
});

test("Paper Cut names the measured pause without implying a short gap is long", () => {
  assert.equal(shortCutReason({ kind: "pause", flagged: false, start: 5.8, end: 6 }), "0.2 s pause");
});
