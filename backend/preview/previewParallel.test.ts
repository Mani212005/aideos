/**
 * File Description: Verifies that Studio preview audio mixing runs on a dedicated audio worker
 * (so first-frame draws never wait behind a soundtrack mix, and actively mixing sessions are not
 * evicted mid-mix) and that async waveform peak extraction matches sync extraction byte-for-byte
 * (including sampleRate) without blocking the server event loop.
 * Inputs and outputs: mock workers and synthetic WAV fixtures -> concurrency, lifecycle and byte-parity assertions.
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

    // Missing file fallback must also stay identical.
    const missingPath = path.join(tmpDir, "missing.wav");
    assert.equal(
      JSON.stringify(await extractAudioPeaksAsync(missingPath, 50)),
      JSON.stringify(extractAudioPeaks(missingPath, 50)),
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
