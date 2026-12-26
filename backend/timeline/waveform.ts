/**
 * File Description: PCM waveform peak extraction for Aideos audio clips.
 * Shells out to ffprobe and ffmpeg to reduce an audio file to normalised amplitude peaks for
 * the Studio server (/api/audio/peaks, asynchronously so the server event loop never stalls, with at
 * most PEAKS_DECODE_SLOTS decodes at once) and offline tooling/tests. It lives apart from
 * voiceover_engine.ts because it depends on Node built-ins, and voiceover_engine.ts has to stay
 * importable from the browser bundle. The editor decodes waveforms in the browser as fallback (see
 * editor/src/components/timeline/useAudioPeaks.ts).
 * Inputs and outputs: audio file path and target peak count -> normalized peak amplitude array.
 * Used by: backend/server/routes/media.ts, backend/timeline/voiceover_editing.test.ts, backend/preview/previewParallel.test.ts.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import { createConcurrencyLimit } from "../concurrencyLimit";
import { defaultTimeoutMs, execFileSyncBounded } from "../proc";

const execFileAsync = promisify(execFile);

/** Maximum decoded 8 kHz mono u8 PCM buffer size (50 MiB, >1.8 hours of audio). */
const MAX_PCM_BYTES = 50 * 1024 * 1024;
/** Reported sample rate field kept identical for every waveform response. */
const WAVEFORM_SAMPLE_RATE = 44100;
/** Most async peak decodes (each one ffprobe plus one ffmpeg of up to MAX_PCM_BYTES) that run at once; the rest wait in order. */
const PEAKS_DECODE_SLOTS = 2;
const peaksDecodeLimit = createConcurrencyLimit(PEAKS_DECODE_SLOTS);

export interface WaveformData {
  /** Normalised amplitude peaks in the range 0 to 1. */
  peaks: number[];
  durationSec: number;
  sampleRate: number;
}

/** Deterministic stand-in peaks used when the file is missing or ffmpeg is unavailable. */
function syntheticPeaks(numPeaks: number): WaveformData {
  return {
    peaks: Array.from({ length: numPeaks }).map((_, i) => Math.abs(Math.sin(i * 0.15) * 0.8 + 0.2)),
    durationSec: 10.0,
    sampleRate: WAVEFORM_SAMPLE_RATE,
  };
}

/** Reduces an 8-bit unsigned mono PCM stream to `numPeaks` normalized amplitude buckets (0..1). */
function computePeaksFromU8Pcm(rawPcm: Buffer, numPeaks: number): number[] {
  const step = Math.floor(rawPcm.length / numPeaks);
  const peaks: number[] = [];

  for (let i = 0; i < numPeaks; i++) {
    let maxVal = 0;
    const startIdx = i * step;
    const endIdx = Math.min(rawPcm.length, startIdx + step);
    for (let j = startIdx; j < endIdx; j++) {
      const sample = Math.abs(rawPcm[j] - 128) / 128;
      if (sample > maxVal) maxVal = sample;
    }
    peaks.push(Number(maxVal.toFixed(3)));
  }

  return peaks;
}

/** Decodes an audio file to raw 8 kHz mono u8 PCM asynchronously without blocking the event loop. */
function decodeU8PcmAsync(audioFilePath: string): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      ["-i", audioFilePath, "-ac", "1", "-ar", "8000", "-f", "u8", "-"],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        reject(err);
      } else {
        resolve(Buffer.concat(chunks, totalBytes));
      }
    };

    const timeoutMs = defaultTimeoutMs("ffmpeg");
    const timer = setTimeout(() => {
      finish(new Error(`ffmpeg timed out after ${timeoutMs} ms`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_PCM_BYTES) {
        finish(new Error(`decoded PCM exceeded ${MAX_PCM_BYTES} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", (err) => finish(err));
    child.on("close", (code, signal) => {
      if (code === 0) finish();
      else finish(new Error(`ffmpeg exited with ${signal ?? `code ${code}`}`));
    });
  });
}

/**
 * Extracts normalized peak amplitude buckets from an audio file synchronously using ffprobe and ffmpeg.
 * Produces exactly `numPeaks` float values in the range 0..1 for rendering a waveform canvas.
 */
export function extractAudioPeaks(audioFilePath: string, numPeaks = 100): WaveformData {
  if (!fs.existsSync(audioFilePath)) {
    return syntheticPeaks(numPeaks);
  }

  try {
    // Measure duration via ffprobe without shell interpolation
    const durOutput = execFileSyncBounded(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", audioFilePath],
      { encoding: "utf8" },
    ).trim();
    const durationSec = parseFloat(durOutput) || 10.0;

    // Extract raw 8-bit mono PCM stream without truncated head limit
    const rawPcm = execFileSyncBounded(
      "ffmpeg",
      ["-i", audioFilePath, "-ac", "1", "-ar", "8000", "-f", "u8", "-"],
      { maxBuffer: MAX_PCM_BYTES, stdio: ["ignore", "pipe", "ignore"] },
    );

    return {
      peaks: computePeaksFromU8Pcm(rawPcm, numPeaks),
      durationSec,
      sampleRate: WAVEFORM_SAMPLE_RATE,
    };
  } catch {
    return syntheticPeaks(numPeaks);
  }
}

/**
 * Non-blocking twin of `extractAudioPeaks` for HTTP handlers so decoding long audio never stalls the server event loop.
 * At most PEAKS_DECODE_SLOTS decodes run at once, so a timeline asking for many clips cannot start many ffmpeg processes together.
 * Produces byte-for-byte identical peaks, durationSec and sampleRate as `extractAudioPeaks`.
 */
export async function extractAudioPeaksAsync(audioFilePath: string, numPeaks = 100): Promise<WaveformData> {
  try {
    await fs.promises.access(audioFilePath);
  } catch {
    return syntheticPeaks(numPeaks);
  }

  try {
    // allSettled keeps the slot until both processes have exited, even when one of them fails early.
    const [probe, decode] = await peaksDecodeLimit(() =>
      Promise.allSettled([
        execFileAsync(
          "ffprobe",
          ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", audioFilePath],
          { encoding: "utf8", timeout: defaultTimeoutMs("ffprobe"), killSignal: "SIGKILL" },
        ),
        decodeU8PcmAsync(audioFilePath),
      ]),
    );
    if (probe.status === "rejected") throw probe.reason;
    if (decode.status === "rejected") throw decode.reason;
    const rawPcm = decode.value;
    const durationSec = parseFloat(probe.value.stdout.trim()) || 10.0;

    return {
      peaks: computePeaksFromU8Pcm(rawPcm, numPeaks),
      durationSec,
      sampleRate: WAVEFORM_SAMPLE_RATE,
    };
  } catch {
    return syntheticPeaks(numPeaks);
  }
}
