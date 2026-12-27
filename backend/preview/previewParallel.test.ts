/**
 * File Description: Verifies that Studio preview audio mixing runs on a dedicated audio worker
 * (so first-frame draws never wait behind a soundtrack mix, and actively mixing sessions are not
 * evicted mid-mix) and that async waveform peak extraction matches sync extraction byte-for-byte
 * (including sampleRate) without blocking the server event loop, with at most 2 ffmpeg decodes running at once.
 * Inputs and outputs: mock workers, synthetic WAV fixtures and a fake ffmpeg -> concurrency, lifecycle and byte-parity assertions.
 * Used by: npm test (found by glob under backend/).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Film } from "../../src/dl/schema";
import { encodeWav } from "../pcm";
import type { EmitResult } from "../renderIr/emit";
import { extractAudioPeaks, extractAudioPeaksAsync } from "../timeline/waveform";
import { createPreviewEngine } from "./previewEngine";
import type { PreviewWorker, WorkerReply } from "./previewWorker";

// Builds a minimal valid Film for preview engine tests.
function sampleFilm(id: string): Film {
  return {
    id,
    title: `Film ${id}`,
    fps: 30,
    accent: "#FF6B00",
    canvas: {
      nodes: [{ id: "n1", label: "Node 1", x: 0, y: 0, w: 200, h: 70 }],
      edges: [],
    },
    chapters: ["Opening"],
    shots: [
      {
        id: "shot-1",
        dur: 4,
        stage: "frame",
        look: "all",
        move: "cut",
        drift: false,
        zoom: 1,
        blocks: [{ c: "TextReveal", text: "Hello", size: "headline" }],
      },
    ],
  };
}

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
  const voice = path.join(videos, "back-film", "voiceover.wav");
  const worker: PreviewWorker = {
    request: async () => ({ header: { ok: true, fps: 30, durationFrames: 120, formats: { long: [1920, 1080], reel: null } }, body: Buffer.alloc(0) }),
    close: () => undefined,
  };
  // Like the real one, looks for the file in the videos folder and, when it is not there, in the project.
  const emit = () => mockEmitResult(fs.existsSync(voice) ? voice : path.resolve("videos/back-film/voiceover.wav"));
  const engine = createPreviewEngine({ binary: makeExecutableScript(videos, "fake-render", "exit 0"), worker, emit });
  t.after(() => {
    engine.close();
    if (was === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = was;
    fs.rmSync(videos, { recursive: true, force: true });
  });
  await assert.rejects(engine.openSession(sampleFilm("back-film"), "long"), /does not exist/);
  writeSineWav(voice, 1);
  assert.equal((await engine.openSession(sampleFilm("back-film"), "long")).supported, true);
});

test("extractAudioPeaksAsync produces byte-for-byte identical JSON (including sampleRate) without blocking the event loop", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-peaks-parity-"));
  try {
    const wavPath = path.join(tmpDir, "tone-12s.wav");
    writeSineWav(wavPath, 12);

    const syncData = extractAudioPeaks(wavPath, 200);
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

    assert.equal(asyncData.sampleRate, 44100);
    assert.equal(JSON.stringify(asyncData), JSON.stringify(syncData), "async waveform JSON must match sync waveform JSON byte-for-byte");
    assert.ok(timerTicks >= 1, `expected event-loop timers to keep firing during extractAudioPeaksAsync, got ${timerTicks} ticks`);

  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("a waveform that cannot be read is an error, never an invented wave", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-peaks-fail-"));
  const prevPath = process.env.PATH;
  try {
    const binDir = path.join(tmpDir, "bin");
    fs.mkdirSync(binDir);
    makeExecutableScript(binDir, "ffmpeg", "exit 1");
    makeExecutableScript(binDir, "ffprobe", "exit 1");
    const broken = path.join(tmpDir, "broken.wav");
    fs.writeFileSync(broken, "not audio");
    process.env.PATH = `${binDir}${path.delimiter}${prevPath ?? ""}`;

    // ffmpeg and ffprobe fail on a file that exists: the route answers 500 so the editor decodes it in the browser.
    await assert.rejects(extractAudioPeaksAsync(broken, 20));
    assert.throws(() => extractAudioPeaks(broken, 20));
    // A file that is not there fails too, instead of answering a 10 s sine wave.
    await assert.rejects(extractAudioPeaksAsync(path.join(tmpDir, "missing.wav"), 20));
    assert.throws(() => extractAudioPeaks(path.join(tmpDir, "missing.wav"), 20));
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("when ffprobe prints no length the length is read from the decoded samples, never invented", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-peaks-na-"));
  const prevPath = process.env.PATH;
  try {
    const binDir = path.join(tmpDir, "bin");
    fs.mkdirSync(binDir);
    // 16000 bytes of 8 kHz mono u8 PCM are exactly 2 seconds.
    makeExecutableScript(binDir, "ffmpeg", "head -c 16000 /dev/zero | LC_ALL=C tr '\\000' '\\200'");
    makeExecutableScript(binDir, "ffprobe", "echo N/A");
    const clip = path.join(tmpDir, "clip.wav");
    fs.writeFileSync(clip, "");
    process.env.PATH = `${binDir}${path.delimiter}${prevPath ?? ""}`;

    assert.equal((await extractAudioPeaksAsync(clip, 10)).durationSec, 2);
    assert.equal(extractAudioPeaks(clip, 10).durationSec, 2);
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Runs extractAudioPeaksAsync on 6 clips at once with a fake ffmpeg that logs its start and end, holds for a
// moment and prints 8000 bytes of silent u8 PCM, and the given fake ffprobe; returns the answers and the most
// fake ffmpeg processes that ran together.
async function decodeSixClipsWithFakeFfmpeg(ffprobeBody: string) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-peaks-cap-"));
  const prevPath = process.env.PATH;
  try {
    const binDir = path.join(tmpDir, "bin");
    fs.mkdirSync(binDir);
    const log = path.join(tmpDir, "decodes.log");
    makeExecutableScript(
      binDir,
      "ffmpeg",
      `echo start >> "${log}"; sleep 0.2; head -c 8000 /dev/zero | LC_ALL=C tr '\\000' '\\200'; echo end >> "${log}"`,
    );
    makeExecutableScript(binDir, "ffprobe", ffprobeBody);
    const clips = Array.from({ length: 6 }, (_, i) => {
      const clip = path.join(tmpDir, `clip-${i}.wav`);
      fs.writeFileSync(clip, "");
      return clip;
    });
    process.env.PATH = `${binDir}${path.delimiter}${prevPath ?? ""}`;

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
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test("extractAudioPeaksAsync runs at most 2 ffmpeg decodes at once and still answers every request", async () => {
  const { answers, maxRunning, events } = await decodeSixClipsWithFakeFfmpeg("echo 1.0");
  assert.equal(maxRunning, 2, `expected at most 2 ffmpeg decodes at once, log: ${events.join(",")}`);
  for (const answer of answers) {
    assert.deepEqual(answer, { status: "fulfilled", value: { peaks: Array(10).fill(0), durationSec: 1, sampleRate: 44100 } });
  }
});

test("extractAudioPeaksAsync keeps a slot until ffmpeg exits even when ffprobe fails first", async () => {
  const { answers, maxRunning, events } = await decodeSixClipsWithFakeFfmpeg("exit 1");
  assert.equal(maxRunning, 2, `expected at most 2 ffmpeg decodes at once, log: ${events.join(",")}`);
  for (const answer of answers) {
    assert.equal(answer.status, "rejected", "a failed probe is an error, not stand-in peaks");
  }
});
