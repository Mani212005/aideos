/**
 * File Description: Verifies that Studio preview audio mixing runs on a dedicated audio worker
 * (so first-frame draws never wait behind a soundtrack mix, and actively mixing sessions are not
 * evicted mid-mix) and that waveform peak extraction does not block the server event loop and runs
 * at most 2 ffmpeg decodes at once.
 * Inputs and outputs: mock workers, synthetic WAV fixtures and a fake ffmpeg -> concurrency, lifecycle and waveform assertions.
 * Used by: npm test (found by glob under backend/).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Film } from "../../src/dl/schema";
import { encodeWav } from "../pcm";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import type { EmitResult } from "../renderIr/emit";
import { getRetimedAudioRelPath } from "../../src/dl/audio/retime";
import { REPO_ROOT } from "../paths";
import { sha256Hex } from "../sha256";
import { nativeSceneFilm, PROBE_SVG } from "../testSupport/nativeSceneFilm";
import { extractAudioPeaksAsync } from "../timeline/waveform";
import { createPreviewEngine } from "./previewEngine";
import { PreviewWorkerRefusal, type PreviewWorker, type WorkerReply } from "./previewWorker";
import { previewNotice } from "../../editor/src/preview/previewNotice";

// A small valid Film for preview engine tests: the fixture film under the given id.
const sampleFilm = (id: string): Film => ({ ...loadFixtureFilm("fixture-canvas-a"), id });

// Builds a minimal EmitResult referencing one audio file on disk.
function mockEmitResult(audioPath: string): EmitResult {
  return {
    ir: {
      schema: "aideos.render-ir/1",
      film: { id: "test-film", fps: 30, durationFrames: 120 },
      formats: { long: { width: 1920, height: 1080 } },
      assets: [{ id: "a1", kind: "audio", path: "audio/voiceover.wav" }],
      audio: [{ asset: "a1", startFrame: 0, durationFrames: 120, gain: 1 }],
      stage: [],
    } as unknown as EmitResult["ir"],
    files: [{ path: "audio/voiceover.wav", from: audioPath }],
  };
}

// Creates a temporary executable dummy script (for binary check or fake ffmpeg).
function makeExecutableScript(dir: string, name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

// Creates a tiny deterministic PCM WAV inside a project-allowed temp videos dir.
function writeSineWav(filePath: string, durationSec: number, sampleRate = 24000): void {
  const totalSamples = Math.floor(durationSec * sampleRate);
  const samples = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    samples[i] = 0.5 * Math.sin(2 * Math.PI * 440 * t) * (0.4 + 0.6 * Math.abs(Math.sin(2 * Math.PI * 0.5 * t)));
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, encodeWav(samples, sampleRate));
}

test("previewEngine: frame draws complete immediately while audioWorker is blocked mixing audio", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-parallel-"));
  const prevVideosDir = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = tmpDir;

  try {
    const wavPath = path.join(tmpDir, "parallel-film", "voiceover.wav");
    writeSineWav(wavPath, 1);
    const fakeBinary = makeExecutableScript(tmpDir, "fake-render", "exit 0");
    // Fake ffmpeg copies its -i input argument to the last argument (partial mp3 output).
    const fakeFfmpeg = makeExecutableScript(
      tmpDir,
      "fake-ffmpeg",
      'in=""; for arg in "$@"; do if [ "$prev" = "-i" ]; then in="$arg"; fi; prev="$arg"; done; cp "$in" "$prev"',
    );

    const frameOps: string[] = [];
    const audioOps: string[] = [];
    let frameClosed = false;
    let audioClosed = false;

    let releaseAudioMix!: () => void;
    const audioMixGate = new Promise<void>((resolve) => {
      releaseAudioMix = resolve;
    });
    let audioMixStarted!: () => void;
    const audioMixStartedPromise = new Promise<void>((resolve) => {
      audioMixStarted = resolve;
    });

    const frameWorker: PreviewWorker = {
      async request(message): Promise<WorkerReply> {
        frameOps.push(String(message.op));
        if (message.op === "load") {
          return {
            header: { ok: true, fps: 30, durationFrames: 120, formats: { long: [1920, 1080], reel: null } },
            body: Buffer.alloc(0),
          };
        }
        if (message.op === "frame") {
          return {
            header: { ok: true, frame: message.frame, width: 1920, height: 1080, captions: [] },
            body: Buffer.from("PNG-FRAME-BYTES"),
          };
        }
        return { header: { ok: true }, body: Buffer.alloc(0) };
      },
      close() {
        frameClosed = true;
      },
    };

    const audioWorker: PreviewWorker = {
      async request(message): Promise<WorkerReply> {
        audioOps.push(String(message.op));
        if (message.op === "load") {
          return { header: { ok: true, fps: 30, durationFrames: 120 }, body: Buffer.alloc(0) };
        }
        if (message.op === "audio") {
          audioMixStarted();
          await audioMixGate;
          fs.writeFileSync(String(message.out), Buffer.from("MIXED-WAV-BYTES"));
          return { header: { ok: true, clips: 1, seconds: 4 }, body: Buffer.alloc(0) };
        }
        return { header: { ok: true }, body: Buffer.alloc(0) };
      },
      close() {
        audioClosed = true;
      },
    };

    const engine = createPreviewEngine({
      binary: fakeBinary,
      worker: frameWorker,
      audioWorker,
      emit: () => mockEmitResult(wavPath),
      ffmpeg: fakeFfmpeg,
    });

    const session = await engine.openSession(sampleFilm("parallel-film"), "long");
    assert.equal(session.supported, true);
    assert.ok(session.audio, "expected non-null audio key");
    assert.deepEqual(audioOps, [], "audioWorker must not start or load until audio() is requested");

    let audioFinished = false;
    const audioPromise = engine.audio(session.audio).then((mp3Path) => {
      audioFinished = true;
      return mp3Path;
    });
    await audioMixStartedPromise;

    // Frame draw must complete while audioWorker is still blocked inside op: "audio".
    const frame = await engine.frame(session.session, 0, { encoding: "png" });
    assert.equal(audioFinished, false, "frame() must finish before the blocked audio mix finishes");
    assert.equal(frame.bytes.toString("utf8"), "PNG-FRAME-BYTES");
    assert.deepEqual(frameOps, ["load", "frame"]);
    assert.deepEqual(audioOps, ["load", "audio"]);

    releaseAudioMix();
    const mp3Path = await audioPromise;
    assert.equal(fs.readFileSync(mp3Path, "utf8"), "MIXED-WAV-BYTES");

    engine.close();
    assert.equal(frameClosed, true);
    assert.equal(audioClosed, true);
  } finally {
    if (prevVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideosDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("a file of the film that was missing is played as soon as it is back", async (t) => {
  const videos = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-back-"));
  const was = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = videos;
  const art = path.join(videos, "back-film", "prop.svg");
  const voice = path.join(videos, "back-film", "voiceover.wav");
  const worker: PreviewWorker = {
    request: async () => ({ header: { ok: true, fps: 30, durationFrames: 120, formats: { long: [1920, 1080], reel: null } }, body: Buffer.alloc(0) }),
    close: () => undefined,
  };
  // Like the real one, looks for the file in the videos folder and, when it is not there, in the project.
  const emit = (): EmitResult => {
    const base = mockEmitResult(fs.existsSync(voice) ? voice : path.resolve("videos/back-film/voiceover.wav"));
    return {
      ...base,
      files: [...base.files, { path: "stage/prop.svg", from: fs.existsSync(art) ? art : path.resolve("videos/back-film/prop.svg") }],
    };
  };
  const engine = createPreviewEngine({ binary: makeExecutableScript(videos, "fake-render", "exit 0"), worker, emit });
  t.after(() => {
    engine.close();
    if (was === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = was;
    fs.rmSync(videos, { recursive: true, force: true });
  });
  // Missing visual artwork refuses preview until the file is back.
  await assert.rejects(engine.openSession(sampleFilm("back-film"), "long"), /does not exist/);
  fs.mkdirSync(path.dirname(art), { recursive: true });
  fs.writeFileSync(art, PROBE_SVG);
  // Missing audio does not block the picture; when voiceover appears, audio starts automatically without restart.
  const pictureOnly = await engine.openSession(sampleFilm("back-film"), "long");
  assert.equal(pictureOnly.supported, true);
  assert.equal(pictureOnly.audio, null);
  writeSineWav(voice, 1);
  const withSound = await engine.openSession(sampleFilm("back-film"), "long");
  assert.equal(withSound.supported, true);
  assert.ok(withSound.audio);
});

test("extractAudioPeaksAsync reads a 12 s tone without blocking the event loop", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-peaks-parity-"));
  try {
    const wavPath = path.join(tmpDir, "tone-12s.wav");
    writeSineWav(wavPath, 12);

    let timerTicks = 0;
    const interval = setInterval(() => {
      timerTicks += 1;
    }, 5);
    let asyncData;
    try {
      asyncData = await extractAudioPeaksAsync(wavPath, 200);
    } finally {
      clearInterval(interval);
    }

    assert.equal(asyncData.peaks.length, 200);
    assert.ok(Math.abs(asyncData.durationSec - 12) < 0.05, `duration ${asyncData.durationSec}`);
    assert.ok(asyncData.peaks.some((peak) => peak > 0.3), "the tone reads loud, not silent");
    assert.ok(timerTicks >= 1, `expected event-loop timers to keep firing during extractAudioPeaksAsync, got ${timerTicks} ticks`);

  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Runs a body with fake ffmpeg and ffprobe scripts first on PATH, in a temporary folder that is removed afterwards. The ffmpeg body may name the folder (for a log it writes).
async function withFakeTools<T>(prefix: string, ffmpeg: string | ((tmpDir: string) => string), ffprobe: string, body: (tmpDir: string) => Promise<T>): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const prevPath = process.env.PATH;
  try {
    const binDir = path.join(tmpDir, "bin");
    fs.mkdirSync(binDir);
    makeExecutableScript(binDir, "ffmpeg", typeof ffmpeg === "string" ? ffmpeg : ffmpeg(tmpDir));
    makeExecutableScript(binDir, "ffprobe", ffprobe);
    process.env.PATH = `${binDir}${path.delimiter}${prevPath ?? ""}`;
    return await body(tmpDir);
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test("a waveform that cannot be read is an error, never an invented wave", async () => {
  await withFakeTools("aideos-peaks-fail-", "exit 1", "exit 1", async (tmpDir) => {
    const broken = path.join(tmpDir, "broken.wav");
    fs.writeFileSync(broken, "not audio");
    // ffmpeg and ffprobe fail on a file that exists: the route answers 500 so the editor decodes it in the browser.
    await assert.rejects(extractAudioPeaksAsync(broken, 20));
    // A file that is not there fails too, instead of answering a 10 s sine wave.
    await assert.rejects(extractAudioPeaksAsync(path.join(tmpDir, "missing.wav"), 20));
  });
});

test("when ffprobe prints no length the length is read from the decoded samples, never invented", async () => {
  // 16000 bytes of 8 kHz mono u8 PCM are exactly 2 seconds.
  await withFakeTools("aideos-peaks-na-", "head -c 16000 /dev/zero | LC_ALL=C tr '\\000' '\\200'", "echo N/A", async (tmpDir) => {
    const clip = path.join(tmpDir, "clip.wav");
    fs.writeFileSync(clip, "");
    assert.equal((await extractAudioPeaksAsync(clip, 10)).durationSec, 2);
  });
});

// Runs extractAudioPeaksAsync on 6 clips at once with a fake ffmpeg that logs its start and end, holds for a
// moment and prints 8000 bytes of silent u8 PCM, and the given fake ffprobe; returns the answers and the most
// fake ffmpeg processes that ran together.
async function decodeSixClipsWithFakeFfmpeg(ffprobeBody: string) {
  const ffmpeg = (tmpDir: string) => `echo start >> "${path.join(tmpDir, "decodes.log")}"; sleep 0.2; head -c 8000 /dev/zero | LC_ALL=C tr '\\000' '\\200'; echo end >> "${path.join(tmpDir, "decodes.log")}"`;
  return withFakeTools("aideos-peaks-cap-", ffmpeg, ffprobeBody, async (tmpDir) => {
    const log = path.join(tmpDir, "decodes.log");
    const clips = Array.from({ length: 6 }, (_, i) => {
      const clip = path.join(tmpDir, `clip-${i}.wav`);
      fs.writeFileSync(clip, "");
      return clip;
    });

    const answers = await Promise.allSettled(clips.map((clip) => extractAudioPeaksAsync(clip, 10)));

    // The last fake ffmpeg may still be writing its end line after its answer; wait until every decode has ended.
    const ended = () => fs.readFileSync(log, "utf8").split("\n").filter((e) => e === "end").length;
    for (let waited = 0; ended() < clips.length && waited < 10_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    const events = fs.readFileSync(log, "utf8").trim().split("\n");
    assert.equal(events.filter((e) => e === "start").length, clips.length, "every clip must be decoded");
    let running = 0;
    let maxRunning = 0;
    for (const event of events) {
      running += event === "start" ? 1 : -1;
      maxRunning = Math.max(maxRunning, running);
    }
    return { answers, maxRunning, events };
  });
}

test("extractAudioPeaksAsync runs at most 2 ffmpeg decodes at once and still answers every request", async () => {
  const { answers, maxRunning, events } = await decodeSixClipsWithFakeFfmpeg("echo 1.0");
  assert.equal(maxRunning, 2, `expected at most 2 ffmpeg decodes at once, log: ${events.join(",")}`);
  for (const answer of answers) {
    assert.deepEqual(answer, { status: "fulfilled", value: { peaks: Array(10).fill(0), durationSec: 1 } });
  }
});

test("extractAudioPeaksAsync keeps a slot until ffmpeg exits even when ffprobe fails first", async () => {
  const { answers, maxRunning, events } = await decodeSixClipsWithFakeFfmpeg("exit 1");
  assert.equal(maxRunning, 2, `expected at most 2 ffmpeg decodes at once, log: ${events.join(",")}`);
  for (const answer of answers) {
    assert.equal(answer.status, "rejected", "a failed probe is an error, not stand-in peaks");
  }
});

test("previewEngine: opens a film with voiceover speed 1.13 when .tmp_audio is empty and pins the retimed bytes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-retime-"));
  const prevVideosDir = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = tmpDir;
  const slug = "retime-preview-probe";
  const voiceSrc = `videos/${slug}/voiceover.wav`;
  const retimedFile = path.join(REPO_ROOT, getRetimedAudioRelPath(voiceSrc, 1.13));
  fs.rmSync(retimedFile, { force: true });

  const stubMeasureBin = path.join(tmpDir, "aideos-render");
  fs.writeFileSync(
    stubMeasureBin,
    `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
if (args[0] === "measure") {
  const req = JSON.parse(fs.readFileSync(args[1], "utf8"));
  process.stdout.write(JSON.stringify({
    widths: req.runs.map((r) => [...r.text].length * (0.5 * r.size + (r.letterSpacing || 0))),
    metrics: (req.metrics || []).map((m) => ({ baseline: m.size, height: 1.3 * m.size, ascent: m.size, descent: 0.3 * m.size })),
  }));
  process.exit(0);
}
process.exit(0);
`,
    { mode: 0o755 },
  );

  const loaded: { ir: { schema: string; assets: Array<{ kind: string; id: string; path: string; sha256?: string }> } | null; pkg: string } = {
    ir: null,
    pkg: "",
  };
  const worker: PreviewWorker = {
    async request(message): Promise<WorkerReply> {
      if (message.op === "load") {
        loaded.ir = JSON.parse(fs.readFileSync(String(message.ir), "utf8"));
        loaded.pkg = String(message.package);
        return {
          header: { ok: true, fps: 30, durationFrames: 60, formats: { long: [1920, 1080], reel: null } },
          body: Buffer.alloc(0),
        };
      }
      return { header: { ok: true }, body: Buffer.alloc(0) };
    },
    close() {},
  };

  const pkgDir = path.join(tmpDir, slug);
  fs.mkdirSync(path.join(pkgDir, "visuals"), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "visuals", "probe.svg"), PROBE_SVG);
  writeSineWav(path.join(pkgDir, "voiceover.wav"), 1);

  const film = nativeSceneFilm({
    id: slug,
    voiceover: { src: voiceSrc, volume: 1, speed: 1.13 },
  });
  // Point scene assets to this temp package slug.
  if (film.scene) {
    film.scene.background.svgSource = `videos/${slug}/visuals/probe.svg`;
    film.scene.props.forEach((p) => {
      if (p.svgSource) p.svgSource = `videos/${slug}/visuals/probe.svg`;
    });
  }

  const engine = createPreviewEngine({ binary: stubMeasureBin, worker });
  try {
    assert.equal(fs.existsSync(retimedFile), false, "starts with no cached retimed wav");
    const session = await engine.openSession(film, "long");
    assert.equal(session.supported, true, "preview must open when voice speed != 1 and .tmp_audio is empty");
    assert.equal(fs.existsSync(retimedFile), true, "retimed wav is generated before emit hashes it");
    assert.ok(loaded.ir, "staged IR was sent to the preview worker");
    assert.equal(loaded.ir.schema, "aideos.render/15");
    const voiceAsset = loaded.ir.assets.find((a) => a.kind === "audio" && a.id === "voiceover");
    assert.ok(voiceAsset?.sha256, "voiceover asset pins sha256");
    const stagedBytes = fs.readFileSync(path.join(loaded.pkg, voiceAsset.path));
    assert.equal(voiceAsset.sha256, sha256Hex(stagedBytes), "pinned sha256 matches the exact staged retimed WAV bytes");
  } finally {
    engine.close();
    fs.rmSync(retimedFile, { force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideosDir;
  }
});

test("previewEngine: an older engine binary refusing aideos.render/15 shows one plain sentence instead of a schema error", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-old-engine-"));
  const prevVideosDir = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = tmpDir;
  try {
    const wavPath = path.join(tmpDir, "old-engine-film", "voiceover.wav");
    writeSineWav(wavPath, 1);
    const fakeBinary = makeExecutableScript(tmpDir, "fake-render", "exit 0");
    const worker: PreviewWorker = {
      async request(message): Promise<WorkerReply> {
        if (message.op === "load") {
          throw new PreviewWorkerRefusal(
            'unsupported Render IR version "aideos.render/15", this build reads aideos.render/1, aideos.render/14',
          );
        }
        return { header: { ok: true }, body: Buffer.alloc(0) };
      },
      close() {},
    };
    const engine = createPreviewEngine({
      binary: fakeBinary,
      worker,
      emit: () => mockEmitResult(wavPath),
    });
    try {
      const session = await engine.openSession(sampleFilm("old-engine-film"), "long");
      assert.equal(session.supported, false);
      if (session.supported) throw new Error("expected unavailable session");
      assert.equal(session.kind, "unavailable");
      assert.equal(session.reasons.length, 1);
      assert.match(session.reasons[0], /older than this Studio/);
      assert.match(session.reasons[0], /cargo build --locked --release --manifest-path native\/Cargo\.toml -p aideos-render/);
      assert.doesNotMatch(session.reasons[0], /aideos\.render\/15/);
    } finally {
      engine.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideosDir;
  }
});

test("previewEngine: a change that cannot be drawn keeps the last picture and says why apart from it", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-held-"));
  const prevVideosDir = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = tmpDir;
  const wavPath = path.join(tmpDir, "held-film", "voiceover.wav");
  writeSineWav(wavPath, 1);
  let broken = false;
  const engine = createPreviewEngine({
    binary: makeExecutableScript(tmpDir, "fake-render", "exit 0"),
    worker: { request: async () => ({ header: { formats: { long: [1920, 1080] }, fps: 30, durationFrames: 120 }, body: Buffer.alloc(0) }), close() {} },
    emit: () => {
      if (broken) throw new Error("the emitted Render IR is invalid");
      return mockEmitResult(wavPath);
    },
  });
  try {
    const good = await engine.openSession(sampleFilm("held-film"), "long");
    assert.ok(good.supported && !good.held);
    broken = true;
    const after = await engine.openSession({ ...sampleFilm("held-film"), title: "Changed" }, "long");
    assert.ok(after.supported);
    assert.equal(after.session, good.session);
    assert.equal(after.held, "the emitted Render IR is invalid");
    // A film with no picture yet has nothing to hold.
    await assert.rejects(engine.openSession(sampleFilm("new-film"), "long"), /Render IR is invalid/);
  } finally {
    engine.close();
    if (prevVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideosDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("previewEngine: a missing sound file does not take the picture away, and plays once the sound file appears", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-missing-sfx-"));
  const prevVideosDir = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = tmpDir;
  const voicePath = path.join(tmpDir, "sfx-film", "voiceover.wav");
  const missingSfxPath = path.join(tmpDir, "sfx-film", "paper-slide.wav");
  writeSineWav(voicePath, 1);

  const loadedIrs: Array<{ assets: Array<{ id: string; kind: string; path: string }>; audio: Array<{ asset: string }> }> = [];
  const engine = createPreviewEngine({
    binary: makeExecutableScript(tmpDir, "fake-render", "exit 0"),
    worker: {
      request: async (message) => {
        if (message.op === "load" && typeof message.ir === "string") {
          loadedIrs.push(JSON.parse(fs.readFileSync(message.ir, "utf8")));
        }
        return { header: { formats: { long: [1920, 1080] }, fps: 30, durationFrames: 120 }, body: Buffer.alloc(0) };
      },
      close() {},
    },
    emit: () => ({
      ir: {
        schema: "aideos.render-ir/1",
        film: { id: "sfx-film", fps: 30, durationFrames: 120 },
        formats: { long: { width: 1920, height: 1080 } },
        assets: [
          { id: "voiceover", kind: "audio", path: "audio/voiceover.wav" },
          { id: "sfx-0", kind: "audio", path: "audio/sfx-0.wav" },
        ],
        audio: [
          { asset: "voiceover", startFrame: 0, durationFrames: 120, gain: 1 },
          { asset: "sfx-0", startFrame: 15, durationFrames: 30, gain: 0.7 },
        ],
        stage: [],
      } as unknown as EmitResult["ir"],
      files: [
        { path: "audio/voiceover.wav", from: voicePath },
        { path: "audio/sfx-0.wav", from: missingSfxPath },
      ],
    }),
  });
  try {
    // Missing paper-slide.wav must NOT throw or blank the picture; voiceover still stays in audio.
    const first = await engine.openSession(sampleFilm("sfx-film"), "long");
    assert.equal(first.supported, true);
    assert.equal(first.held, undefined);
    assert.ok(first.audio, "existing voiceover audio stays active");
    assert.equal(loadedIrs.length, 1);
    assert.deepEqual(loadedIrs[0].assets.map((a) => a.id), ["voiceover"]);
    assert.deepEqual(loadedIrs[0].audio.map((c) => c.asset), ["voiceover"]);

    // As soon as paper-slide.wav exists on disk, a reopen includes it with a new audio key.
    writeSineWav(missingSfxPath, 0.5);
    const second = await engine.openSession(sampleFilm("sfx-film"), "long");
    assert.equal(second.supported, true);
    assert.notEqual(second.audio, first.audio);
    assert.equal(loadedIrs.length, 2);
    assert.deepEqual(loadedIrs[1].assets.map((a) => a.id), ["voiceover", "sfx-0"]);
  } finally {
    engine.close();
    if (prevVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideosDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("previewNotice: hides raw file-name errors while a model is working and surfaces them honestly when idle", () => {
  const fileError = { message: "A file of the film does not exist: paper-slide.wav", details: "Opening the preview failed (HTTP 400)" };
  const whileWorking = previewNotice({ error: fileError, working: true });
  assert.deepEqual(whileWorking, { kind: "updating", message: "Updating the picture..." });
  assert.doesNotMatch(whileWorking!.message, /paper-slide\.wav|does not exist/i);

  const heldWhileWorking = previewNotice({ error: null, held: "A file of the film does not exist: scene-01.svg", working: true });
  assert.deepEqual(heldWhileWorking, { kind: "updating", message: "Updating the picture..." });

  const whenIdle = previewNotice({ error: fileError, working: false });
  assert.equal(whenIdle?.kind, "error");
  assert.equal(whenIdle?.message, fileError.message);

  const heldWhenIdle = previewNotice({ error: null, held: "bad svg", working: false });
  assert.equal(heldWhenIdle?.kind, "held");
  assert.equal(heldWhenIdle?.details, "bad svg");
});
